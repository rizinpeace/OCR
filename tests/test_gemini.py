import json

import pytest
from PIL import Image

from imagetotext import gemini, offline, pipeline
from imagetotext.document import Block
from imagetotext.images import Item


class Reply:
    def __init__(self, status, body):
        self.status_code, self.body, self.ok = status, body, status < 400
        self.text = json.dumps(body)

    def json(self):
        return self.body


def good(text="Hello", reason="STOP", continues=False):
    inner = json.dumps({"continues_previous": continues, "blocks": [{"type": "paragraph", "text": text}]})
    return Reply(200, {"candidates": [{"finishReason": reason, "content": {"parts": [{"text": inner}]}}]})


def error(status, message="no", **extra):
    return Reply(status, {"error": {"code": status, "message": message, **extra}})


@pytest.fixture
def server(monkeypatch):
    """Scripted Gemini replies; records what was sent."""
    class Server:
        replies, calls = [], []

        def post(self, url, headers, json, timeout):
            self.calls.append((url, headers, json))
            r = self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]
            if isinstance(r, Exception):
                raise r
            return r
    s = Server()
    s.calls = []
    monkeypatch.setattr(gemini.requests, "post", s.post)
    monkeypatch.setattr(gemini.random, "random", lambda: 0)
    monkeypatch.setattr(gemini, "min", lambda *a: 0, raising=False)
    return s


IMAGE = Image.new("RGB", (40, 60), "white")


def test_request_and_reply(server):
    server.replies = [good(continues=True)]
    blocks, continues = gemini.Gemini(" KEY ").read(IMAGE)
    assert blocks == [Block("paragraph", "Hello")] and continues
    url, headers, body = server.calls[0]
    assert "KEY" not in url and headers["x-goog-api-key"] == "KEY"
    assert body["generationConfig"]["thinkingConfig"] == {"thinkingLevel": "LOW"}
    gemini.Gemini("K", "gemini-2.5-flash").read(IMAGE)
    assert "thinkingConfig" not in server.calls[1][2]["generationConfig"]


def test_retries_when_busy(server):
    server.replies = [error(503), error(429), gemini.requests.ConnectionError(), good()]
    assert gemini.Gemini("K").read(IMAGE)[0][0].text == "Hello"
    assert len(server.calls) == 4


def test_gives_up_on_a_page_eventually(server):
    server.replies = [error(503)]
    with pytest.raises(gemini.PageError):
        gemini.Gemini("K").read(IMAGE)
    assert len(server.calls) == gemini.ATTEMPTS


@pytest.mark.parametrize("reply", [
    error(400, "API key not valid", details=[{"reason": "API_KEY_INVALID"}]), error(403), error(404),
    error(429, details=[{"quotaId": "GenerateRequestsPerDayPerProjectPerModel-FreeTier"}])])
def test_account_problems_stop_everything(server, reply):
    server.replies = [reply]
    with pytest.raises(gemini.FatalError):
        gemini.Gemini("K").read(IMAGE)
    assert len(server.calls) == 1


def folder(tmp_path, count):
    items = []
    for i in range(count):
        path = tmp_path / f"{i}.png"
        Image.new("RGB", (40, 60 + i), "white").save(path)
        items.append(Item(path))
    return items


def test_refused_page_falls_back_to_offline(server, tmp_path, monkeypatch):
    server.replies = [good(reason="RECITATION")]
    monkeypatch.setattr(offline, "read", lambda im: ([Block("paragraph", "local")], False))
    page, = pipeline.Converter("gemini", tmp_path / "c", "K").convert_item(folder(tmp_path, 1)[0])
    assert page.blocks[0].text == "local" and page.note and not page.error


def test_saved_pages_are_not_sent_again(server, tmp_path):
    server.replies = [good()]
    item, = folder(tmp_path, 1)
    converter = pipeline.Converter("gemini", tmp_path / "c", "K")
    converter.convert_item(item)
    assert converter.convert_item(item)[0].blocks[0].text == "Hello"
    assert len(server.calls) == 1
    converter.convert_item(item, fresh=True)
    assert len(server.calls) == 2


def test_fatal_error_stops_the_run_and_keeps_finished_pages(server, tmp_path):
    server.replies = [good(), good(), error(403)]
    done = {}
    converter = pipeline.Converter("gemini", tmp_path / "c", "K", workers=1)
    with pytest.raises(gemini.FatalError):
        converter.run(folder(tmp_path, 6), done.__setitem__)
    assert sorted(done) == [0, 1] and len(server.calls) == 3


def test_broken_image_does_not_stop_the_rest(server, tmp_path):
    server.replies = [good()]
    items = folder(tmp_path, 3)
    items[1].path.write_bytes(b"not an image")
    done = {}
    pipeline.Converter("gemini", tmp_path / "c", "K").run(items, done.__setitem__)
    assert done[1][0].error and not done[0][0].error and not done[2][0].error
