from __future__ import annotations

from pathlib import Path

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Mm, Pt, RGBColor

from .document import Block, runs

PAGE_SIZES = {"A4": (210, 297), "Letter": (215.9, 279.4)}


def _add_text(paragraph, text: str) -> None:
    for piece, bold, italic in runs(text):
        lines = piece.split("\n")
        for i, line in enumerate(lines):
            run = paragraph.add_run(line)
            run.bold, run.italic = bold or None, italic or None
            if i < len(lines) - 1:
                run.add_break(WD_BREAK.LINE)


def _page_number(paragraph) -> None:
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    field = OxmlElement("w:fldSimple")
    field.set(qn("w:instr"), "PAGE")
    paragraph._p.append(field)


def export(blocks: list[Block], path: Path, page_size: str = "A4") -> None:
    doc = Document()
    section = doc.sections[0]
    section.page_width, section.page_height = (Mm(v) for v in PAGE_SIZES[page_size])
    section.left_margin = section.right_margin = section.top_margin = section.bottom_margin = Cm(2.54)
    _page_number(section.footer.paragraphs[0])

    normal = doc.styles["Normal"]
    normal.font.name, normal.font.size = "Cambria", Pt(11.5)
    normal.paragraph_format.space_after = Pt(8)
    normal.paragraph_format.line_spacing = 1.15
    for level, size in ((1, 20), (2, 15), (3, 12.5)):
        style = doc.styles[f"Heading {level}"]
        style.font.name, style.font.size = "Cambria", Pt(size)
        style.font.color.rgb = RGBColor(0, 0, 0)
        fonts = style.element.rPr.rFonts
        for attribute in [a for a in fonts.attrib if a.endswith("Theme")]:
            del fonts.attrib[attribute]
        style.paragraph_format.space_before, style.paragraph_format.space_after = Pt(16), Pt(8)

    doc.styles["Caption"].font.color.rgb = RGBColor(0, 0, 0)

    for b in blocks:
        if b.type == "table":
            if b.page_break:
                doc.add_paragraph().paragraph_format.page_break_before = True
            table = doc.add_table(len(b.rows), len(b.rows[0]), style="Table Grid")
            for row, cells in zip(table.rows, b.rows):
                for cell, text in zip(row.cells, cells):
                    cell.paragraphs[0].paragraph_format.space_after = Pt(2)
                    _add_text(cell.paragraphs[0], text)
            doc.add_paragraph().paragraph_format.space_after = Pt(4)
            continue
        if b.type == "heading":
            p = doc.add_heading(level=b.level)
        elif b.type == "bullet":
            p = doc.add_paragraph(style="List Bullet")
        elif b.type == "quote":
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = p.paragraph_format.right_indent = Cm(1)
        else:
            p = doc.add_paragraph(style="Caption" if b.type == "caption" else None)
        if b.type == "numbered":  # Keep the printed number rather than renumbering.
            p.paragraph_format.left_indent = Cm(1)
            p.paragraph_format.first_line_indent = Cm(-1)
            p.paragraph_format.tab_stops.add_tab_stop(Cm(1))
            p.add_run(f"{b.marker}\t")
        elif b.type == "footnote" and b.marker:
            p.add_run(b.marker).font.superscript = True
            p.add_run(" ")
        _add_text(p, b.text)
        if b.type == "footnote":
            for run in p.runs:
                run.font.size = Pt(9.5)
        if b.page_break:
            p.paragraph_format.page_break_before = True
    doc.save(str(path))
