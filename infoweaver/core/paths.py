"""Finds the file of a source and keeps every file access inside its directory."""
from pathlib import Path

from .config import Settings

UPLOADS = "uploads"  # Source paths that start with this directory are uploaded files.


def locate(settings: Settings, path: str) -> tuple[Path, str]:
    """The directory a source path belongs to, and the path in it. Pass both to `inside`."""
    first, _, rest = path.partition("/")
    return (settings.uploads_dir, rest) if first == UPLOADS else (settings.data_dir, path)


def inside(root: Path, relative: str) -> Path:
    """Resolve `relative` under `root`, following links. Raises ValueError if the result is outside."""
    root = root.resolve()
    path = (root / relative).resolve()
    if not path.is_relative_to(root):
        raise ValueError("The path is outside the allowed directory.")
    return path
