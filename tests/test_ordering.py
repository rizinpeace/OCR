from pathlib import Path

from imagetotext.ordering import find_images, missing_numbers, sort_images


def order(*names):
    return [p.name for p in sort_images([Path(n) for n in names])]


def test_numbers_beat_alphabet():
    assert order("page10.jpg", "page9.jpg", "page1.jpg") == ["page1.jpg", "page9.jpg", "page10.jpg"]


def test_number_wins_over_different_prefixes():
    assert order("scan 3.jpg", "1.png", "Page_02.jpg") == ["1.png", "Page_02.jpg", "scan 3.jpg"]


def test_no_number_goes_last():
    assert order("cover.jpg", "2.jpg", "1.jpg") == ["1.jpg", "2.jpg", "cover.jpg"]


def test_several_numbers_compare_in_turn():
    assert order("vol2_p1.jpg", "vol1_p10.jpg", "vol1_p2.jpg") == ["vol1_p2.jpg", "vol1_p10.jpg", "vol2_p1.jpg"]
    assert order("IMG_20240102_090000.jpg", "IMG_20240101_120000.jpg")[0] == "IMG_20240101_120000.jpg"


def test_missing_numbers():
    assert missing_numbers([Path("1.jpg"), Path("2.jpg"), Path("5.jpg")]) == [3, 4]
    assert missing_numbers([Path("1.jpg"), Path("9000.jpg")]) == []


def test_find_images_skips_other_files(tmp_path):
    for n in ("2.JPG", "1.png", "notes.txt", "._1.png"):
        (tmp_path / n).touch()
    assert [p.name for p in find_images(tmp_path)] == ["1.png", "2.JPG"]
