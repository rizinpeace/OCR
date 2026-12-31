"""Checks that the packaged app has everything it needs: Image to Text.exe --self-test FOLDER"""
from __future__ import annotations

import sys
import traceback
from pathlib import Path

from PySide6.QtCore import QRect, Qt
from PySide6.QtGui import QColor, QFont, QImage, QPainter

LEFT = "The first page of the book is on the left side and it must be read before the other one."
RIGHT = "The second page is on the right side and it follows after the left page is complete."


def sample_spread(path: Path) -> None:
    image = QImage(2000, 1300, QImage.Format.Format_RGB888)
    image.fill(QColor("white"))
    p = QPainter(image)
    font = QFont(["Georgia", "DejaVu Serif"])
    font.setPixelSize(38)
    p.setFont(font)
    p.setPen(QColor("black"))
    for x, text in ((120, LEFT), (1120, RIGHT)):
        p.drawText(QRect(x, 150, 760, 1000), Qt.TextFlag.TextWordWrap, text)
    p.end()
    if not image.save(str(path)):
        raise OSError(f"could not write {path}")


def _check(out: Path) -> None:
    from . import export_docx, export_pdf, settings
    from .document import assemble, plain_text
    from .images import Item
    from .ordering import find_images
    from .pipeline import OFFLINE, Converter

    sample_spread(out / "page 1.png")
    pages = Converter(OFFLINE, out / "cache").convert_item(Item(find_images(out)[0]), fresh=True)
    text = " ".join(" ".join(plain_text(p).split()) for p in pages)
    if [p.error for p in pages] != ["", ""] or text != f"{LEFT} {RIGHT}":
        raise AssertionError(f"unexpected result: {pages}")
    blocks = assemble(pages)
    export_docx.export(blocks, out / "sample.docx")
    export_pdf.export(blocks, out / "sample.pdf")
    if sys.platform == "win32":
        service = "ImageToText-self-test"
        if not settings.save_key("abc", service) or settings.load_key(service) != "abc":
            raise AssertionError("Windows Credential Manager did not keep the key")
        settings.save_key("", service)


def run(folder: str) -> int:
    out = Path(folder)
    out.mkdir(parents=True, exist_ok=True)
    try:
        _check(out)
        report = "OK"
    except Exception:
        report = traceback.format_exc()
    (out / "result.txt").write_text(report, "utf-8")
    return 0 if report == "OK" else 1
