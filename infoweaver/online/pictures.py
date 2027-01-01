"""Cutting and shrinking pictures for `view`. Nothing is drawn on them or measured."""
import io
from dataclasses import dataclass
from pathlib import Path

from PIL import Image

from .interface import REGION_HELP, ToolError

MAX_SIDE = 2000  # pixels
MAX_BYTES = 4_000_000
FORMATS = {"PNG": "image/png", "JPEG": "image/jpeg", "WEBP": "image/webp"}  # What the models accept.

Box = tuple[int, int, int, int]


@dataclass(frozen=True)
class Picture:
    data: bytes
    media_type: str
    width: int  # Size of the original image.
    height: int
    region: Box  # The part shown.
    scale: float


def valid_range(width: int, height: int) -> str:
    return f"This image is {width} x {height} pixels, so x is 0-{width - 1} and y is 0-{height - 1}."


def size(path: Path) -> tuple[int, int]:
    with Image.open(path) as image:
        return image.size


def clip(region: Box, width: int, height: int) -> Box:
    x, y, w, h = region
    left, top, right, bottom = max(x, 0), max(y, 0), min(x + w, width), min(y + h, height)
    if left >= right or top >= bottom:
        raise ToolError(f"The region {list(region)} is outside the image. {valid_range(width, height)} "
                        f"region is {REGION_HELP}")
    return left, top, right - left, bottom - top


def render(path: Path, region: Box | None = None) -> Picture:
    """The whole image, or a part of it. The original file is sent as it is whenever possible."""
    with Image.open(path) as image:
        width, height = image.size
        x, y, w, h = shown = clip(region, width, height) if region else (0, 0, width, height)
        fits = max(w, h) <= MAX_SIDE
        if shown == (0, 0, width, height) and fits and image.format in FORMATS and path.stat().st_size <= MAX_BYTES:
            return Picture(path.read_bytes(), FORMATS[image.format], width, height, shown, 1.0)
        scale = 1.0 if fits else MAX_SIDE / max(w, h)
        # Palette images cannot be resized smoothly, and transparency would turn black in a JPEG.
        rgba = image.convert("RGBA").crop((x, y, x + w, y + h))
        part = Image.new("RGB", rgba.size, "white")
        part.paste(rgba, mask=rgba.getchannel("A"))
    if scale < 1:
        part = part.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.Resampling.LANCZOS)
    for kind, options in (("PNG", {}), ("JPEG", {"quality": 90})):
        buffer = io.BytesIO()
        part.save(buffer, kind, **options)
        if buffer.tell() <= MAX_BYTES:
            break
    return Picture(buffer.getvalue(), FORMATS[kind], width, height, shown, round(scale, 4))
