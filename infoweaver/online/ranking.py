"""Merging rankings and showing the part of a text that matches a query."""
import re
from collections.abc import Sequence

RRF_K = 60  # The usual constant: ranks far down a list hardly matter.
EXCERPT = 300  # characters


def merge(rankings: Sequence[Sequence[str]]) -> list[str]:
    """Reciprocal rank fusion. Ties keep the order of the first ranking that has them."""
    scores: dict[str, float] = {}
    for ranking in rankings:
        for rank, item in enumerate(ranking, 1):
            scores[item] = scores.get(item, 0) + 1 / (RRF_K + rank)
    return sorted(scores, key=lambda item: -scores[item])


def _pieces(query: str) -> set[str]:
    """Words, and every pair of characters where words are not separated by spaces."""
    pieces = set()
    for run in re.findall(r"[a-z0-9]+|[^\W\x00-\x7f]+", query.lower()):
        pieces |= {run} if run.isascii() or len(run) < 2 else {run[i:i + 2] for i in range(len(run) - 1)}
    return pieces


def excerpt(text: str, query: str, size: int = EXCERPT) -> str:
    """The window of `text` with the most different pieces of the query, saying how much is left out."""
    if len(text) <= size:
        return text
    pieces = _pieces(query)
    start = 0
    if pieces:
        # Longer pieces first, so a word is not matched as a shorter one inside it.
        pattern = "|".join(map(re.escape, sorted(pieces, key=len, reverse=True)))
        # The lookahead also finds pieces that overlap.
        found = [(m.start(), m.group(1).lower()) for m in re.finditer(f"(?=({pattern}))", text, re.IGNORECASE)]
        best, first, counts = 0, 0, {}
        for last, (at, piece) in enumerate(found):
            counts[piece] = counts.get(piece, 0) + 1
            while first < last and at + len(piece) - found[first][0] > size:
                counts[found[first][1]] -= 1
                first += 1
            different = sum(1 for n in counts.values() if n)
            if different > best:
                best, span = different, (found[first][0], at + len(piece))
        if best:
            # Centre the match, without leaving the text.
            start = max(0, min((span[0] + span[1] - size) // 2, len(text) - size))
    end = start + size
    before = f"[{start} earlier characters not shown] …" if start else ""
    after = f"… [{len(text) - end} more characters not shown; read the unit for the full text]" if end < len(text) else ""
    return before + text[start:end] + after
