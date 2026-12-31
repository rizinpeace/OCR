"""Load images and cut side-by-side book scans into a left and a right page."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps
from pillow_heif import register_heif_opener

register_heif_opener()

AUTO, SINGLE, SPREAD = "auto", "single", "spread"
_BAND = (0.36, 0.64)  # Where the fold of a spread may be, as a fraction of the width.


@dataclass
class Item:
    """One image to convert, with the user's choices for it."""
    path: Path
    frame: int = 0       # Page within a multi-page TIFF.
    frames: int = 1
    layout: str = AUTO
    split: float | None = None        # Cut chosen by the user (0..1).
    rotation: int = 0                 # Clockwise degrees: 0, 90, 180, 270.
    include: bool = True
    detected: float | None = None     # Cut found by detect_split.
    analysed: bool = False

    @property
    def name(self) -> str:
        return self.path.name + (f" [{self.frame + 1}]" if self.frames > 1 else "")

    def cut(self) -> float | None:
        """Where to cut this image, or None when it is one page."""
        if self.layout == SINGLE:
            return None
        if self.layout == SPREAD:
            return self.split or self.detected or 0.5
        return self.detected


def frame_count(path: Path) -> int:
    if path.suffix.lower() not in {".tif", ".tiff"}:
        return 1
    try:
        with Image.open(path) as im:
            return getattr(im, "n_frames", 1)
    except Exception:
        return 1  # An unreadable file is reported when it is converted.


def load(item: Item, max_side: int | None = None) -> Image.Image:
    with Image.open(item.path) as im:
        if item.frame:
            im.seek(item.frame)
        if max_side and im.format == "JPEG":
            im.draft("RGB", (max_side, max_side))
        im = ImageOps.exif_transpose(im)
        if im.mode in ("RGBA", "LA", "PA") or "transparency" in im.info:
            rgba = im.convert("RGBA")
            im = Image.new("RGB", rgba.size, "white")
            im.paste(rgba, mask=rgba.getchannel("A"))
        elif im.mode.startswith("I;16"):
            im = Image.fromarray((np.asarray(im) >> 8).astype("uint8")).convert("RGB")
        else:
            im = im.convert("RGB")
    if item.rotation:
        im = im.rotate(-item.rotation, expand=True)
    if max_side and max(im.size) > max_side:
        im.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
    return im


def detect_split(im: Image.Image) -> float | None:
    """Return the x position (0..1) of the gap between two facing pages, or None.

    Text makes brightness change a lot going down a column of pixels. The gap between
    two pages doesn't, even when the fold leaves a dark shadow there.
    """
    if im.width < im.height * 1.1:
        return None
    small = im.convert("L")
    small.thumbnail((1200, 1200), Image.Resampling.LANCZOS)
    g = np.asarray(small, dtype=np.int16)
    h, w = g.shape
    g = g[int(h * 0.06):int(h * 0.94)]
    activity = (np.abs(np.diff(g, axis=0)) > 18).mean(axis=0)
    window = max(3, w // 200)
    activity = np.convolve(activity, np.ones(window) / window, mode="same")
    busy = np.percentile(activity, 75)
    if busy < 0.01:
        return None  # Nearly blank.
    quiet = activity < max(busy * 0.15, 0.004)

    lo, hi = int(w * _BAND[0]), int(w * _BAND[1])
    runs, start = [], None
    for x in range(lo, hi + 1):
        inside = x < hi and quiet[x]
        if inside and start is None:
            start = x
        elif not inside and start is not None:
            runs.append((start, x))
            start = None
    runs = [r for r in runs if r[1] - r[0] >= w * 0.012]
    if not runs:
        return None
    mid = w / 2
    a, b = min(runs, key=lambda r: max(r[0] - mid, mid - r[1], 0) - 0.25 * (r[1] - r[0]))
    if a == lo or b == hi:  # Runs into a blank page: stay near the centre, clear of the text.
        margin = min(w * 0.015, (b - a) / 2)
        cut = min(max(mid, a + margin), b - margin)
    else:
        cut = (a + b) / 2
    return cut / w


def analyse(item: Item) -> float | None:
    return detect_split(load(item, 1600))


def split_pages(im: Image.Image, cut: float | None) -> list[Image.Image]:
    """The pages of an image in reading order: left, then right."""
    if cut is None:
        return [im]
    x = min(max(round(im.width * cut), 1), im.width - 1)
    return [im.crop((0, 0, x, im.height)), im.crop((x, 0, im.width, im.height))]
