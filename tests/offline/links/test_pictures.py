"""Pictures are compared by their details, so size, brightness and cropping do not matter and a likeness is not enough."""
import numpy as np
import pytest
from PIL import Image, ImageDraw, ImageEnhance, ImageOps

from infoweaver.offline.links.pictures import compare, describe


def scene(seed: int, size=(900, 600)) -> Image.Image:
    """A picture full of irregular shapes."""
    random = np.random.default_rng(seed)
    image = Image.new("RGB", size, (200, 205, 210))
    draw = ImageDraw.Draw(image)
    for _ in range(220):
        x, y = random.integers(0, size[0]), random.integers(0, size[1])
        points = [(int(x + dx), int(y + dy)) for dx, dy in random.integers(-45, 45, (int(random.integers(3, 6)), 2))]
        draw.polygon(points, fill=tuple(int(c) for c in random.integers(0, 255, 3)))
    return image


def warped(image: Image.Image) -> Image.Image:
    """The same view from a place a little to the side."""
    width, height = image.size
    return image.transform(image.size, Image.Transform.QUAD, (
        0, 0, 30, height, width - 20, height - 60, width, 45), Image.Resampling.BICUBIC)


def test_a_resized_and_brightened_copy_is_the_same_picture():
    original = scene(1)
    copy = ImageEnhance.Brightness(original.resize((450, 300))).enhance(1.2)
    match = compare(describe(original), describe(copy))
    assert match is not None and match.same_picture


def test_a_crop_is_the_same_picture():
    original = scene(1)
    match = compare(describe(original), describe(original.crop((200, 100, 700, 500))))
    assert match is not None and match.same_picture


def test_another_view_matches_but_is_not_the_same_picture():
    original = scene(1)
    other = warped(original)
    ImageDraw.Draw(other).rectangle((0, 0, 900, 220), fill=(20, 30, 120))
    match = compare(describe(original), describe(other))
    assert match is not None and not match.same_picture
    assert match.points >= 20


def test_different_pictures_of_the_same_kind_do_not_match():
    assert compare(describe(scene(1)), describe(scene(2))) is None


def test_a_mirrored_picture_does_not_match():
    original = scene(3)
    assert compare(describe(original), describe(ImageOps.mirror(original))) is None


@pytest.mark.parametrize("image", [Image.new("RGB", (300, 200), "white"), Image.new("RGB", (4, 4), "black")])
def test_an_empty_picture_matches_nothing(image):
    assert compare(describe(image), describe(image)) is None


def test_the_result_does_not_depend_on_the_order():
    first, second = describe(scene(1)), describe(warped(scene(1)))
    assert compare(first, second).same_picture == compare(second, first).same_picture


def test_describing_twice_gives_the_same_details():
    first, second = describe(scene(4)), describe(scene(4))
    assert np.array_equal(first.details, second.details) and np.array_equal(first.places, second.places)
