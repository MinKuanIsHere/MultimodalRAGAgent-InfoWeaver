"""Remembers comparisons, so that a new file is only compared with the others and not all files with each other."""
import json
from collections.abc import Callable, Iterable
from pathlib import Path
from typing import Any

import numpy as np

RULES = 1  # Raise it when the way pictures or sounds are described or compared changes.


class Compared:
    """The matches among a set of items. Everything known to this cache was compared with everything else in it.

    An item is named by something that changes with its content. Only matches are kept, because nearly all pairs
    have none. The order within a pair counts, and has to be the same every time.
    """

    def __init__(self, path: Path):
        self._path = path
        self._known: set[str] = set()
        self._matches: dict[tuple[str, str], Any] = {}
        try:
            stored = json.loads(path.read_text())
            if stored["rules"] == RULES:
                self._known = set(stored["known"])
                self._matches = {(a, b): match for a, b, match in stored["matches"]}
        except (OSError, ValueError, KeyError, TypeError):
            pass  # Missing or damaged: compare again.

    def new(self, names: Iterable[str]) -> set[str]:
        return set(names) - self._known

    def update(self, names: Iterable[str], matches: dict[tuple[str, str], Any]) -> dict[tuple[str, str], Any]:
        """Add what was found for the new items, forget items that are gone, and return all matches."""
        names = set(names)
        self._known = names
        self._matches = {pair: match for pair, match in (self._matches | matches).items() if names.issuperset(pair)}
        content = json.dumps({"rules": RULES, "known": sorted(names),
                              "matches": [[*pair, match] for pair, match in sorted(self._matches.items())]})
        _replace(self._path, lambda partial: partial.write_text(content))
        return self._matches


class Arrays:
    """One array per item, kept as long as the item is there."""

    def __init__(self, folder: Path):
        self._folder = folder / str(RULES)
        self._folder.mkdir(parents=True, exist_ok=True)

    def get(self, name: str) -> np.ndarray | None:
        try:
            return np.load(self._folder / f"{name}.npy")
        except (OSError, ValueError, EOFError):
            return None

    def put(self, name: str, array: np.ndarray) -> None:
        def write(partial: Path) -> None:
            with partial.open("wb") as file:
                np.save(file, array)
        _replace(self._folder / f"{name}.npy", write)

    def keep(self, names: Iterable[str]) -> None:
        """Delete all others."""
        names = {f"{name}.npy" for name in names}
        for path in self._folder.iterdir():
            if path.name not in names:
                path.unlink()


def _replace(path: Path, write: Callable[[Path], Any]) -> None:
    partial = path.with_suffix(".partial")
    write(partial)
    partial.replace(path)
