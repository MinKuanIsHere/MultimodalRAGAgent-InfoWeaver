import re

import pytest

from infoweaver.offline.text import LIMIT, Block, decode, pack, split, split_table


def squeeze(text):
    return re.sub(r"\s", "", text)


@pytest.mark.parametrize("text", [
    "One short note.",
    "Word " * 3000,
    "A sentence about tides. " * 900,
    "潮水每天漲落兩次。" * 1500,
    "x" * 9001,
    "\n\n".join(f"Paragraph {i} " + "with several words " * 30 for i in range(40))])
def test_split_keeps_every_character_within_the_limit(text):
    pieces = split(text)
    assert all(0 < len(piece) <= LIMIT for piece in pieces)
    assert squeeze("".join(pieces)) == squeeze(text)


def test_split_prefers_sentence_ends():
    assert all(piece.endswith(".") for piece in split("The boat leaves at dawn. " * 400))


def test_pack_groups_paragraphs_and_starts_units_at_headings():
    long = "The keeper counts the ships. " * 15
    units = pack([Block("# North", "North", is_heading=True), Block(long, "North"),
                  Block("# South", "South", is_heading=True), Block(long, "South")], page=3)
    assert [(u.locator.heading, u.locator.page) for u in units] == [("North", 3), ("South", 3)]
    assert units[0].text.startswith("# North\n\nThe keeper")


def test_a_label_moves_on_with_the_text_it_introduces():
    long = "The keeper counts the ships. " * 45
    units = pack([Block(long), Block("[Night watch]"), Block(long), Block("Crew list"), Block("| a |", kind="table")])
    assert [u.kind for u in units] == ["text", "text", "table"]
    assert units[1].text.startswith("[Night watch]\n\nThe keeper") and units[2].text == "Crew list\n\n| a |"


def test_pack_never_exceeds_the_limit_or_loses_text():
    blocks = [Block(f"# H{i}", f"H{i}", is_heading=True) if i % 3 == 0 else Block(f"p{i} " * (i * 60), "H")
              for i in range(30)]
    units = pack(blocks)
    assert max(len(u.text) for u in units) <= LIMIT
    assert squeeze("".join(u.text for u in units)) == squeeze("".join(b.text for b in blocks))


def test_split_table_repeats_the_header():
    rows = ["| ship | cargo |", "| --- | --- |", *(f"| ship {i} | {'salt ' * 20}|" for i in range(100))]
    parts = split_table(rows, 2)
    assert len(parts) > 1
    assert all(part.startswith("| ship | cargo |\n| --- |") and len(part) <= LIMIT for part in parts)
    assert sum(part.count("| ship ") for part in parts) == 100 + len(parts)


def test_decode_reports_bytes_it_cannot_read():
    assert decode("潮汐".encode("utf-16")) == ("潮汐", None)
    text, problem = decode(b"caf\xe9 open")
    assert "open" in text and "1 characters" in problem
    with pytest.raises(ValueError, match="binary"):
        decode(b"\0\1\2")
