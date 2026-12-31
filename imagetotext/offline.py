"""Basic OCR that runs on this computer with no account or internet."""
from __future__ import annotations

import logging
import threading
from statistics import median

import numpy as np
from PIL import Image

from .document import Block, clean

_lock = threading.Lock()
_engine = None


def _get_engine():
    global _engine
    if _engine is None:
        from rapidocr import RapidOCR
        logging.getLogger("RapidOCR").setLevel(logging.WARNING)
        _engine = RapidOCR(params={"Global.log_level": "warning"})
    return _engine


def read(im: Image.Image) -> tuple[list[Block], bool]:
    bgr = np.asarray(im.convert("RGB"))[:, :, ::-1].copy()
    with _lock:
        result = _get_engine()(bgr)
    if result.txts is None:
        return [], False
    lines = []
    for text, box in zip(result.txts, result.boxes):
        text = clean(text).replace("*", "∗")  # Asterisks would read as bold/italic marks.
        if text:
            xs, ys = [p[0] for p in box], [p[1] for p in box]
            lines.append((min(xs), min(ys), max(xs), max(ys), text))
    return layout(lines)


def layout(boxes: list[tuple]) -> tuple[list[Block], bool]:
    """Group text boxes into lines, then lines into paragraphs and headings."""
    rows: list[list[tuple]] = []
    for box in sorted(boxes, key=lambda b: (b[1] + b[3]) / 2):
        middle = (box[1] + box[3]) / 2
        if rows:
            last = rows[-1]
            centre = sum((b[1] + b[3]) / 2 for b in last) / len(last)
            if abs(middle - centre) < 0.5 * median(b[3] - b[1] for b in last):
                last.append(box)
                continue
        rows.append([box])
    lines = []
    for row in rows:
        row.sort()
        lines.append((min(b[0] for b in row), min(b[1] for b in row), max(b[2] for b in row),
                      max(b[3] for b in row), " ".join(b[4] for b in row)))
    # A lone number at the very top or bottom is the page number.
    if len(lines) > 2:
        for i in (-1, 0):
            if lines[i][4].strip(" -–—.").isdigit():
                lines.pop(i)
    if not lines:
        return [], False

    height = median(l[3] - l[1] for l in lines)
    gaps = [b[1] - a[3] for a, b in zip(lines, lines[1:])]
    gap = median(gaps) if gaps else 0
    left, right = median(l[0] for l in lines), max(l[2] for l in lines)
    blocks: list[Block] = []
    previous = None
    for line in lines:
        x0, y0, x1, y1, text = line
        big = (y1 - y0) > height * 1.35 and len(text) < 90
        kind = "heading" if big else "paragraph"
        new = (
            previous is None
            or blocks[-1].type != kind
            or y0 - previous[3] > gap + height * 0.6
            or (kind == "paragraph" and x0 > left + height * 0.8 and previous[0] < left + height * 0.8)
            or (kind == "paragraph" and previous[2] < right - (right - left) * 0.25
                and previous[4][-1:] in ".!?:\"”")
        )
        if new:
            blocks.append(Block(kind, text, 1 if (y1 - y0) > height * 1.8 else 2))
        elif blocks[-1].text.endswith("-") and text[:1].islower():
            blocks[-1].text = blocks[-1].text[:-1] + text
        else:
            blocks[-1].text += " " + text
        previous = line
    first = blocks[0]
    return blocks, first.type == "paragraph" and first.text[:1].islower()
