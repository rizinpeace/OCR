from __future__ import annotations

from html import escape
from pathlib import Path

from PySide6.QtCore import QMarginsF, QRectF, QSizeF, Qt
from PySide6.QtGui import (QAbstractTextDocumentLayout, QColor, QFont, QPageLayout, QPageSize, QPainter,
                           QPalette, QPdfWriter, QTextCursor, QTextDocument, QTextFormat)

from .document import Block, runs

SIZES = {"A4": QPageSize.PageSizeId.A4, "Letter": QPageSize.PageSizeId.Letter}
MARGIN = 72  # points
CSS = """
p { margin: 0 0 8px 0; } h1 { font-size: 20pt; } h2 { font-size: 15pt; } h3 { font-size: 12.5pt; }
h1, h2, h3 { margin: 16px 0 8px 0; font-weight: bold; }
td, th { padding: 4px; font-weight: normal; text-align: left; }
"""


def _inline(text: str) -> str:
    out = []
    for piece, bold, italic in runs(text):
        piece = escape(piece).replace("\n", "<br>")
        out.append(f"<b>{piece}</b>" if bold else f"<i>{piece}</i>" if italic else piece)
    return "".join(out)


def to_html(blocks: list[Block]) -> str:
    out = []
    for b in blocks:
        brk = "page-break-before: always;" if b.page_break else ""
        style = f' style="{brk}"' if brk else ""
        text = _inline(b.text)
        if b.type == "table":
            rows = ["".join(f"<td>{_inline(c)}</td>" for c in row) for row in b.rows]
            out.append(f'<table border="1" cellspacing="0" width="100%" style="margin-top: 4px; margin-bottom: 12px; {brk}">'
                       + "".join(f"<tr>{r}</tr>" for r in rows) + "</table>")
        elif b.type == "heading":
            out.append(f"<h{b.level}{style}>{text}</h{b.level}>")
        elif b.type in ("bullet", "numbered"):
            marker = "•" if b.type == "bullet" else escape(b.marker)
            out.append(f'<p style="margin-left: 24px; text-indent: -16px; {brk}">{marker}&nbsp; {text}</p>')
        elif b.type == "quote":
            out.append(f'<p style="margin-left: 28px; margin-right: 28px; {brk}">{text}</p>')
        elif b.type == "caption":
            out.append(f'<p style="font-size: 10pt; font-style: italic; {brk}">{text}</p>')
        elif b.type == "footnote":
            marker = f"<sup>{escape(b.marker)}</sup> " if b.marker else ""
            out.append(f'<p style="font-size: 9.5pt; {brk}">{marker}{text}</p>')
        else:
            out.append(f"<p{style}>{text}</p>")
    return "".join(out)


def _split_at_page_turns(doc: QTextDocument, page_height: float) -> None:
    """Cut paragraphs that run onto another page into one paragraph per page.

    Otherwise Qt writes the last line of a page again on the next one. It is clipped, so nobody
    sees it, but it turns up when the text is copied or searched.
    """
    cuts = []
    layout = doc.documentLayout()
    block = doc.begin()
    while block.isValid():
        top, lines = layout.blockBoundingRect(block).top(), block.layout()
        page = None
        for i in range(lines.lineCount()):
            line = lines.lineAt(i)
            here = int((top + line.y() + line.height() / 2) // page_height)
            if page is not None and here != page:
                cuts.append(block.position() + line.textStart())
            page = here
        block = block.next()

    cursor = QTextCursor(doc)
    cursor.beginEditBlock()
    for position in reversed(cuts):
        cursor.setPosition(position)
        rest = cursor.blockFormat()
        cursor.insertBlock()
        rest.setTopMargin(0)
        rest.setTextIndent(0)
        rest.setPageBreakPolicy(QTextFormat.PageBreakFlag.PageBreak_Auto)
        cursor.setBlockFormat(rest)
        cursor.setPosition(position)
        first = cursor.blockFormat()
        first.setBottomMargin(0)
        cursor.setBlockFormat(first)
    cursor.endEditBlock()


def export(blocks: list[Block], path: Path, page_size: str = "A4") -> None:
    """Write the PDF. Qt picks a fallback font for any script the main font lacks."""
    writer = QPdfWriter(str(path))
    writer.setCreator("Image to Text")
    writer.setTitle(Path(path).stem)
    writer.setResolution(72)
    writer.setPageLayout(QPageLayout(QPageSize(SIZES[page_size]), QPageLayout.Orientation.Portrait,
                                     QMarginsF(0, 0, 0, 0)))
    paper = QSizeF(writer.width(), writer.height())
    body = QSizeF(paper.width() - 2 * MARGIN, paper.height() - 2 * MARGIN)

    font = QFont()
    # Cambria draws "fl" and "ñ" from parts, so they can't be searched or copied in the PDF.
    font.setFamilies(["Times New Roman", "DejaVu Serif"])
    font.setFeature(QFont.Tag("liga"), 0)
    font.setPointSizeF(12)
    font.setHintingPreference(QFont.HintingPreference.PreferNoHinting)
    doc = QTextDocument()
    doc.documentLayout().setPaintDevice(writer)
    doc.setUseDesignMetrics(True)  # Even word spacing at this low resolution.
    doc.setDocumentMargin(0)
    doc.setDefaultFont(font)
    doc.setDefaultStyleSheet(CSS)
    doc.setHtml(to_html(blocks))
    doc.setPageSize(body)
    _split_at_page_turns(doc, body.height())

    painter = QPainter()
    if not painter.begin(writer):
        raise OSError(f"Could not write {path}. Close the file if it is open and try again.")
    try:
        context = QAbstractTextDocumentLayout.PaintContext()
        # The default colour follows the Windows theme, which is white in dark mode.
        context.palette.setColor(QPalette.ColorRole.Text, QColor("black"))
        for n in range(doc.pageCount()):
            if n:
                writer.newPage()
            area = QRectF(0, n * body.height(), body.width(), body.height())
            painter.save()
            painter.translate(MARGIN, MARGIN - area.top())
            painter.setClipRect(area)
            # Slightly smaller, so a paragraph touching the edge isn't also written on the next page.
            context.clip = area.adjusted(0, 1, 0, -1)
            doc.documentLayout().draw(painter, context)
            painter.restore()
            painter.setFont(QFont(font.families(), 9))
            painter.setPen(QColor("black"))
            painter.drawText(QRectF(0, paper.height() - 50, paper.width(), 20),
                             Qt.AlignmentFlag.AlignCenter, str(n + 1))
    finally:
        painter.end()
