"""Find the images in a folder and put them in page order using the number in the file name."""
from __future__ import annotations

import re
from pathlib import Path

IMAGE_EXTENSIONS = {
    ".jpg", ".jpeg", ".png", ".tif", ".tiff", ".bmp", ".webp", ".heic", ".heif",
}
_DIGITS = re.compile(r"[0-9]+")


def numbers_in(path: Path) -> list[int]:
    return [int(n) for n in _DIGITS.findall(path.stem)]


def natural_key(path: Path) -> list:
    """Sort key where 'page 10' comes after 'page 9'."""
    parts = re.split(r"([0-9]+)", path.stem.casefold())
    return [(1, int(p), "") if i % 2 else (0, 0, p) for i, p in enumerate(parts)]


def sort_images(paths: list[Path]) -> list[Path]:
    """Order images by their number.

    When every name has at most one number, that number alone decides the order, so
    '1.jpg, page2.jpg, scan 3.jpg' works; names with no number go last. Names with
    several numbers (dates, volume + page) are compared part by part instead.
    """
    if all(len(numbers_in(p)) <= 1 for p in paths):
        def key(p: Path):
            nums = numbers_in(p)
            return (not nums, nums[0] if nums else 0, natural_key(p), p.suffix.casefold())
    else:
        def key(p: Path):
            return (natural_key(p), p.suffix.casefold())
    return sorted(paths, key=key)


def find_images(folder: Path) -> list[Path]:
    return sort_images([
        p for p in Path(folder).iterdir()
        if p.is_file() and p.suffix.lower() in IMAGE_EXTENSIONS and not p.name.startswith(".")
    ])


def missing_numbers(paths: list[Path]) -> list[int]:
    """Numbers skipped in the sequence, when each file has exactly one number."""
    nums = [numbers_in(p) for p in paths]
    if len(nums) < 2 or any(len(n) != 1 for n in nums):
        return []
    present = {n[0] for n in nums}
    low, high = min(present), max(present)
    if high - low > 3 * len(present):  # Not a page sequence.
        return []
    return [n for n in range(low, high) if n not in present]
