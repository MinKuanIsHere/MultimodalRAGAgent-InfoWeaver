"""Turns text into units: decoding, splitting and packing. Nothing here drops text."""
import re
from collections.abc import Iterable
from dataclasses import dataclass, replace
from typing import Any

from ..core.models import Locator, Origin, UnitDraft, UnitKind

LIMIT = 4000  # Hard limit from docs/ARCHITECTURE.md.
TARGET = 1500  # Preferred size: one topic per unit, so search results stay precise.
MIN_SECTION = 300  # A heading starts a new unit only if the current one has at least this much.

# Best place to cut first: paragraph, line, sentence, word.
_CUTS = [re.compile(p) for p in (r"\n\s*\n", r"\n", r"(?<=[.!?;])\s+|(?<=[。！？；])", r"\s+")]


@dataclass(frozen=True)
class Block:
    """A paragraph, heading or table. `heading` is the section it belongs to."""
    text: str
    heading: str | None = None
    kind: UnitKind = "text"
    is_heading: bool = False


def decode(data: bytes) -> tuple[str, str | None]:
    """Text and, if some bytes could not be decoded, a reason."""
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        encoding = "utf-16"
    elif b"\0" in data:
        raise ValueError("The file contains binary data, not text.")
    else:
        encoding = "utf-8-sig"
    text = data.decode(encoding, errors="replace")
    lost = text.count("\ufffd") - data.decode(encoding, errors="ignore").count("\ufffd")
    return _newlines(text), f"{lost} characters are not valid {encoding} and were replaced." if lost else None


def _newlines(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n")


def split(text: str, limit: int = LIMIT) -> list[str]:
    """Pieces of at most `limit` characters, cut at the best boundary in the second half of each piece."""
    pieces = []
    text = text.strip()
    while len(text) > limit:
        cut = limit
        for pattern in _CUTS:
            ends = [m.end() for m in pattern.finditer(text, 0, limit) if m.end() >= limit // 2]
            if ends:
                cut = ends[-1]
                break
        pieces.append(text[:cut].strip())
        text = text[cut:].strip()
    return [piece for piece in [*pieces, text] if piece]


def split_table(rows: list[str], header: int, limit: int = LIMIT) -> list[str]:
    """Split Markdown table rows between rows, repeating the first `header` rows in every piece."""
    head, pieces, current = rows[:header], [], list(rows[:header])
    if sum(map(len, head)) > limit // 2:
        head = []
    for row in rows[header:]:
        if len(current) > len(head) and sum(map(len, current)) + len(current) + len(row) > limit:
            pieces.append("\n".join(current))
            current = list(head)
        current.append(row)
    return [part for piece in [*pieces, "\n".join(current)] for part in split(piece, limit)]


def pack(blocks: Iterable[Block], *, origin: Origin = "extracted", asset_id: str | None = None,
         **locator: Any) -> list[UnitDraft]:
    """Join neighbouring blocks into units. Tables stay on their own, and a heading stays with what follows it."""
    units: list[UnitDraft] = []
    current: list[Block] = []

    def flush() -> None:
        text = "\n\n".join(block.text for block in current)
        heading = next((block.heading for block in current if block.heading), None)
        for piece in split(text):
            units.append(UnitDraft(kind=current[0].kind, text=piece, origin=origin, asset_id=asset_id,
                                   locator=Locator(heading=heading, **locator)))
        current.clear()

    def is_label(block: Block) -> bool:
        """A short line without a sentence end introduces what follows, even if it is not marked as a heading."""
        return (len(block.text) <= 80 and block.text.rstrip()[-1:] not in tuple(".!?。！？;；")
                and not re.match(r"[-*+•‣◦]\s", block.text))

    def size() -> int:
        return sum(len(block.text) + 2 for block in current)

    for block in blocks:
        if not block.text.strip():
            continue
        only_headings = all(b.is_heading for b in current)
        if current and (
                block.kind != current[0].kind and not only_headings
                or block.is_heading and size() >= MIN_SECTION and not only_headings
                or size() + len(block.text) > TARGET and not only_headings
                or size() + len(block.text) > LIMIT):
            carried = []
            if not block.is_heading and len(current) > 1 and is_label(current[-1]) \
                    and len(current[-1].text) + len(block.text) < LIMIT - 2:
                carried.append(current.pop())
            flush()
            current += carried
        # What is left introduces this block and takes its kind.
        current[:] = [replace(b, kind=block.kind) for b in current]
        current.append(block)
        if block.kind == "table":
            flush()
    if current:
        flush()
    return units
