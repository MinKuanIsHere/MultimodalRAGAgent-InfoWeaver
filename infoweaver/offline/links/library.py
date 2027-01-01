"""What the link finders work on: every usable file with its units and the properties stored inside it."""
import json
import math
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

from PIL import Image
from pypdfium2 import PdfDocument

from ...core.config import Settings
from ...core.models import LinkEnd, Source, Unit
from ...core.paths import inside, locate
from ...core.store import Store

# EXIF tags that say something about the content. Windows stores its own tags as UTF-16.
_TEXT_TAGS = {270: "ImageDescription", 315: "Artist", 40091: "Title", 40092: "Comment", 40093: "Author",
              40094: "Keywords", 40095: "Subject"}
_EXIF, _GPS = 0x8769, 0x8825


@dataclass(frozen=True)
class File:
    source: Source
    units: list[Unit]
    properties: dict[str, str] = field(default_factory=dict)  # Name and value, as stored in the file.
    place: tuple[float, float] | None = None  # Latitude and longitude.

    @property
    def name(self) -> str:
        return self.source.path.rpartition("/")[2]

    @property
    def stem(self) -> str:
        return self.name.rpartition(".")[0] or self.name

    def end(self, evidence: str, unit: Unit | None = None) -> LinkEnd:
        """One side of a link. Evidence outside the units is attached to the first one, so there is always one to read."""
        return LinkEnd(source_id=self.source.id, unit_id=(unit or self.units[0]).id, evidence=evidence)


def load(store: Store, settings: Settings) -> list[File]:
    files = []
    for source in store.sources():
        if units := store.units(source.id):
            properties, place = read_properties(inside(*locate(settings, source.path)), source.media_type)
            files.append(File(source, units, properties, place))
    return files


def read_properties(path: Path, media_type: str) -> tuple[dict[str, str], tuple[float, float] | None]:
    """Nothing if the file has none or cannot be read: properties are a bonus, and the units are already there."""
    try:
        if media_type.startswith("image/"):
            return _picture(path)
        if media_type.startswith(("video/", "audio/")):
            result = subprocess.run(["ffprobe", "-v", "error", "-protocol_whitelist", "file", "-of", "json",
                                     "-show_entries", "format_tags=title,artist,album,comment,creation_time", str(path)],
                                    capture_output=True, check=True)
            return json.loads(result.stdout).get("format", {}).get("tags", {}), None
        if path.suffix.lower() == ".pdf":
            with PdfDocument(path) as pdf:
                return {k: v for k, v in pdf.get_metadata_dict().items() if k in ("Title", "Author", "Subject") and v}, None
    except Exception:  # The libraries raise many kinds of errors for damaged files, and one file must not stop the others.
        pass
    return {}, None


def _picture(path: Path) -> tuple[dict[str, str], tuple[float, float] | None]:
    with Image.open(path) as image:
        exif = image.getexif()
    tags = {**exif, **exif.get_ifd(_EXIF)}
    found = {}
    for tag, name in _TEXT_TAGS.items():
        if value := tags.get(tag):
            value = value.decode("utf-16-le", "replace") if isinstance(value, bytes) else str(value)
            if value := value.replace("\0", "").strip():
                found[name] = value
    # When the picture was taken. The plain DateTime tag is only the last change of the file.
    for tag, name in ((36867, "DateTimeOriginal"), (306, "DateTime")):
        if tags.get(tag):
            found[name] = str(tags[tag])
            break
    return found, _position(exif.get_ifd(_GPS))


def _position(gps: dict) -> tuple[float, float] | None:
    try:
        values = [sum(float(part) / 60 ** i for i, part in enumerate(gps[tag])) * (-1 if gps[sign] in ("S", "W") else 1)
                  for tag, sign in ((2, 1), (4, 3))]
    except (KeyError, TypeError, ValueError, ZeroDivisionError):
        return None
    return (values[0], values[1]) if all(map(math.isfinite, values)) and values != [0, 0] else None


def metres(a: tuple[float, float], b: tuple[float, float]) -> float:
    """Distance between two places on the ground."""
    (lat1, lon1), (lat2, lon2) = (tuple(map(math.radians, place)) for place in (a, b))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * 6_371_000 * math.asin(math.sqrt(h))
