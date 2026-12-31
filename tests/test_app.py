"""The real window and the real offline engine, end to end."""
import time

import pytest
from PIL import Image, ImageDraw
from docx import Document

from imagetotext import selftest, settings
from imagetotext.images import SINGLE


def test_self_test(qapp, tmp_path):
    assert selftest.run(str(tmp_path)) == 0, (tmp_path / "result.txt").read_text()


@pytest.fixture
def window(qapp, tmp_path, monkeypatch):
    from PySide6.QtCore import QSettings
    from imagetotext import ui
    monkeypatch.setattr(settings, "store", lambda: QSettings(str(tmp_path / "s.ini"), QSettings.Format.IniFormat))
    monkeypatch.setattr(settings, "cache_dir", lambda: tmp_path / "cache")
    monkeypatch.setattr(settings, "load_key", lambda: "")
    monkeypatch.setattr(ui.QMessageBox, "exec", lambda self: 0)
    w = ui.MainWindow()
    yield w
    w.close()


def wait(app, condition, seconds=60):
    end = time.time() + seconds
    while not condition():
        assert time.time() < end, "timed out"
        app.processEvents()
        time.sleep(0.01)


def test_convert_and_save(window, qapp, tmp_path):
    scans = tmp_path / "book"
    scans.mkdir()
    selftest.sample_spread(scans / "scan 10.png")
    selftest.sample_spread(scans / "scan 2.png")
    window.open_folder(scans)
    assert [i.path.name for i in window.items] == ["scan 2.png", "scan 10.png"]
    wait(qapp, lambda: all(i.analysed for i in window.items))
    assert window.tree.topLevelItem(0).text(1) == "2"

    window.engine.setCurrentIndex(1)
    window.start()
    wait(qapp, lambda: not window.running())
    assert window.tree.topLevelItem(1).text(2) == "Done"
    window.write("docx", tmp_path / "out.docx")
    text = " ".join(p.text for p in Document(tmp_path / "out.docx").paragraphs)
    assert text.count("first page") == 2 and text.index("first page") < text.index("second page")

    # Moving and changing an image keep the right results attached to it.
    first = window.items[0]
    window.move(1)
    assert window.items[1] is first and window.selected() == [first]
    window.layout_box.setCurrentIndex(window.layout_box.findData(SINGLE))
    window.set_layout()
    assert window.tree.topLevelItem(1).text(1) == "1" and id(first) not in window.results
    assert window.tree.topLevelItem(0).text(2) == "Done"
