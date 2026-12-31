import numpy as np
import pytest
from PIL import Image, ImageDraw, ImageFilter

from imagetotext.images import SINGLE, SPREAD, Item, detect_split, load, split_pages


def draw_text(d, x0, x1, top=150, bottom=1250):
    """Rows of short dark strokes, which look like lines of print."""
    rng = np.random.default_rng(1)
    for y in range(top, bottom, 40):
        x = x0
        while x < x1 - 40:
            w = int(rng.integers(20, 90))
            for sx in range(x, min(x + w, x1), 9):
                d.rectangle((sx, y, sx + 4, y + 18), fill=(30, 30, 30))
            x += w + 14


def spread(gutter=0.5, shadow=False, angle=0.0, right=True):
    im = Image.new("RGB", (2000, 1400), (245, 240, 225))
    g = int(2000 * gutter)
    if shadow:
        a = np.asarray(im).astype(float)
        a *= (1 - 0.75 * np.exp(-((np.arange(2000) - g) / 35.0) ** 2))[None, :, None]
        im = Image.fromarray(a.astype("uint8"))
    d = ImageDraw.Draw(im)
    draw_text(d, 120, g - 90)
    if right:
        draw_text(d, g + 90, 1880)
    im = im.filter(ImageFilter.GaussianBlur(1))
    return im.rotate(angle, fillcolor=(245, 240, 225)) if angle else im


@pytest.mark.parametrize("options", [
    {}, {"gutter": 0.45}, {"gutter": 0.55, "shadow": True}, {"shadow": True, "angle": 2}, {"angle": -2}])
def test_finds_the_fold(options):
    cut = detect_split(spread(**options))
    assert cut == pytest.approx(options.get("gutter", 0.5), abs=0.02)


def test_blank_right_page_does_not_cut_the_text():
    cut = detect_split(spread(right=False))
    assert 0.46 < cut < 0.6


def test_one_page_is_not_split():
    portrait = Image.new("RGB", (1000, 1400), "white")
    draw_text(ImageDraw.Draw(portrait), 100, 900)
    assert detect_split(portrait) is None
    landscape = Image.new("RGB", (2000, 1400), "white")
    draw_text(ImageDraw.Draw(landscape), 100, 1900)
    assert detect_split(landscape) is None


def test_left_comes_before_right():
    im = Image.new("RGB", (200, 100), "red")
    im.paste("blue", (100, 0, 200, 100))
    left, right = split_pages(im, 0.5)
    assert left.getpixel((50, 50)) == (255, 0, 0) and right.getpixel((50, 50)) == (0, 0, 255)


def test_user_choice_overrides_detection(tmp_path):
    item = Item(tmp_path / "x.jpg", detected=0.48)
    assert item.cut() == 0.48
    item.layout = SINGLE
    assert item.cut() is None
    item.layout, item.split = SPREAD, 0.6
    assert item.cut() == 0.6


def test_phone_rotation_is_applied(tmp_path):
    im = Image.new("RGB", (300, 200), "white")
    exif = im.getexif()
    exif[274] = 6
    im.save(tmp_path / "a.jpg", exif=exif)
    item = Item(tmp_path / "a.jpg")
    assert load(item).size == (200, 300)
    item.rotation = 90
    assert load(item).size == (300, 200)


@pytest.mark.parametrize("mode,ext", [("P", "png"), ("1", "tif"), ("RGBA", "png"), ("L", "jpg"), ("RGB", "heic")])
def test_formats(tmp_path, mode, ext):
    path = tmp_path / f"a.{ext}"
    Image.new("RGB", (64, 48), "white").convert(mode).save(path)
    im = load(Item(path))
    assert im.mode == "RGB" and im.getpixel((5, 5)) == (255, 255, 255)
