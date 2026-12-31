import re

import pypdfium2
import pytest
from docx import Document

from imagetotext import export_docx, export_pdf
from imagetotext.document import Block, Page, assemble, parse_blocks, runs
from imagetotext.offline import layout


def para(t):
    return Block("paragraph", t)


def test_paragraph_cut_by_page_turn_is_rejoined():
    pages = [Page("1", [para("It was a beau-"), Block("footnote", "Note.", marker="1")]),
             Page("2", [para("tiful day."), para("Next.")], continues=True)]
    assert [b.text for b in assemble(pages)] == ["It was a beautiful day.", "Note.", "Next."]
    assert pages[0].blocks[0].text == "It was a beau-"  # The source pages are untouched.


def test_page_breaks_keep_pages_apart():
    pages = [Page("1", [para("One")]), Page("2", []), Page("3", [para("two.")], continues=True)]
    assert [(b.text, b.page_break) for b in assemble(pages, True)] == [("One", False), ("two.", True)]


def test_failed_page_is_marked_and_not_joined():
    pages = [Page("1", [para("a")]), Page("2.jpg", error="x"), Page("3", [para("b")], continues=True)]
    assert [b.text for b in assemble(pages)] == ["a", "[This page could not be read: 2.jpg]", "b"]


def test_parse_tolerates_odd_replies():
    blocks = parse_blocks([{"type": "weird", "text": "a\nb\x00"}, "junk", {"type": "heading", "text": "H", "level": 9},
                           {"type": "table", "text": "", "rows": [["a"], ["b", "c"]]}, {"type": "paragraph"}])
    assert [(b.type, b.text) for b in blocks] == [("paragraph", "a b"), ("heading", "H"), ("table", "")]
    assert blocks[1].level == 3 and blocks[2].rows == [["a", ""], ["b", "c"]]


def test_runs():
    assert runs("a **b** *c* 2 * 3 * 4") == [
        ("a ", False, False), ("b", True, False), (" ", False, False), ("c", False, True), (" 2 * 3 * 4", False, False)]


def test_offline_layout():
    def line(y, text, x=100, h=20, w=800):
        return (x, y, x + w, y + h, text)
    blocks, continues = layout([
        line(0, "Title", h=45, w=200), line(80, "carried over from the last page and"), line(110, "ends here.", w=150),
        line(140, "New indented para", x=130), line(170, "goes on hy-"), line(200, "phenated"), line(260, "42", w=30)])
    assert [(b.type, b.text) for b in blocks] == [
        ("heading", "Title"), ("paragraph", "carried over from the last page and ends here."),
        ("paragraph", "New indented para goes on hyphenated")]
    assert continues is False


BLOCKS = [
    Block("heading", "Kabanata 1"), para("Si **Señor** Peñaflor ay may ₱500 & <b>."), para("字体 русский office first flow José"),
    Block("bullet", "bullet item"), Block("numbered", "numbered item", marker="7."), Block("quote", "quoted"),
    Block("verse", "line one\nline two"), Block("table", rows=[["Name", "Age"], ["Ana", "31"]]),
    Block("caption", "Fig. 1"), Block("footnote", "a note", marker="2"),
    Block("paragraph", "Last page", page_break=True)]


def test_docx(tmp_path):
    path = tmp_path / "a.docx"
    export_docx.export(BLOCKS, path)
    doc = Document(path)
    texts = [p.text for p in doc.paragraphs]
    assert texts[:3] == ["Kabanata 1", "Si Señor Peñaflor ay may ₱500 & <b>.", "字体 русский office first flow José"]
    assert "7.\tnumbered item" in texts and "line one\nline two" in texts
    assert doc.paragraphs[0].style.name == "Heading 1"
    assert doc.tables[0].cell(1, 0).text == "Ana"
    assert doc.paragraphs[-1].paragraph_format.page_break_before


@pytest.mark.parametrize("size,width", [("A4", 595), ("Letter", 612)])
def test_pdf(tmp_path, qapp, size, width):
    path = tmp_path / "a.pdf"
    export_pdf.export(BLOCKS + [para(f"Paragraph {i}. " + "Words to fill the page. " * 30) for i in range(20)], path, size)
    pdf = pypdfium2.PdfDocument(path)
    assert pdf[0].get_width() == pytest.approx(width, abs=1)
    pages = [re.sub(r"\s+", " ", p.get_textpage().get_text_range()) for p in pdf]
    assert "Peñaflor ay may ₱500 & <b>." in pages[0] and "Ana" in pages[0]
    assert "русский office first flow José" in pages[0]
    assert "Last page" in pages[1] and "Last page" not in pages[0]
    joined = " ".join(pages)
    assert all(joined.count(f"Paragraph {i}. ") == 1 for i in range(20))
