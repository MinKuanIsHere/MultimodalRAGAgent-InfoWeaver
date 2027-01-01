import io

import docx
import pytest
from samples import picture

from infoweaver.offline.provider import create
from infoweaver.offline.text import LIMIT


def test_very_short_files_get_a_searchable_unit(core, ingest):
    ingest({"a.txt": b"Ok", "b.md": b"# Hi"})
    for source in core.store.sources():
        assert (source.status, source.units) == ("indexed", 1)
    assert core.store.search_vector([1.0, 2.0])[0][0].text


def test_markdown_sections_tables_and_code(core, ingest):
    text = ("# Harbour\n\nOpen daily.\n\n## Fees\n\n| boat | fee |\n| --- | --- |\n| small | 5 |\n\n"
            "```\n# not a heading\n```\n")
    source = ingest({"a.md": text.encode()})
    units = core.store.units(source.id)
    assert [u.kind for u in units] == ["text", "table", "text"]
    assert units[1].locator.heading == "Fees" and "| small | 5 |" in units[1].text
    assert units[2].locator.heading == "Fees" and "# not a heading" in units[2].text


def test_long_text_is_split_without_loss(core, ingest):
    words = [f"word{i}" for i in range(5000)]
    source = ingest({"a.txt": " ".join(words).encode()})
    units = core.store.units(source.id)
    assert max(len(u.text) for u in units) <= LIMIT
    assert " ".join(u.text for u in units).split() == words


def test_mail_with_attachment_lists_its_name(core, ingest):
    mail = (b"From: ada@example.com\nTo: bo@example.com\nSubject: =?utf-8?b?5ris6Kmm?=\n"
            b"Date: Mon, 06 Jan 2025 09:00:00 +0800\nMIME-Version: 1.0\nContent-Type: multipart/mixed; boundary=X\n\n"
            b"--X\nContent-Type: text/html; charset=utf-8\n\n<style>p{}</style><p>The <b>boat</b> sails.</p><p>Bye</p>\n"
            b"--X\nContent-Type: application/pdf\nContent-Disposition: attachment; filename=\"chart.pdf\"\n\nxxxx\n--X--\n")
    source = ingest({"a.eml": mail})
    text = "\n".join(u.text for u in core.store.units(source.id))
    assert source.status == "indexed"
    for part in ("From: ada@example.com", "Subject: 測試", "chart.pdf (application/pdf)", "The boat sails.", "Bye"):
        assert part in text
    assert "p{}" not in text and "xxxx" not in text


def test_calendar_fields(core, ingest):
    ics = ("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nSUMMARY:Regatta\\, day one\r\n"
           "DTSTART;TZID=\"Asia/Taipei\":20250301T090000\r\nDTEND:20250301T100000Z\r\nDESCRIPTION:Bring\r\n  water\\nand hats"
           "\r\nBEGIN:VALARM\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n")
    source = ingest({"a.ics": ics.encode()})
    text = "\n".join(u.text for u in core.store.units(source.id))
    for part in ("SUMMARY: Regatta, day one", "2025-03-01 09:00:00", "2025-03-01 10:00:00 UTC", "Bring water\nand hats",
                 "TRIGGER: -PT15M"):
        assert part in text
    assert text.index("VCALENDAR") < text.index("VEVENT") < text.index("VALARM")


def test_word_document(core, ingest):
    document = docx.Document()
    document.add_heading("Voyage", 1)
    document.add_paragraph("We left at noon.")
    document.add_paragraph("rope", style="List Bullet")
    table = document.add_table(2, 2)
    for i, text in enumerate(("port", "day", "Aldby", "3")):
        table.cell(i // 2, i % 2).text = text
    document.add_picture(io.BytesIO(picture()))
    document.sections[0].footer.paragraphs[0].text = "Ship's log"
    out = io.BytesIO()
    document.save(out)
    source = ingest({"a.docx": out.getvalue()})
    units = core.store.units(source.id)
    assert [u.kind for u in units] == ["text", "table", "image", "text"]
    assert units[0].text == "# Voyage\n\nWe left at noon.\n\n- rope" and units[0].locator.heading == "Voyage"
    assert "| Aldby | 3 |" in units[1].text
    assert units[2].asset_id and units[2].origin == "vlm"
    assert units[3].text == "Ship's log"


def test_supported_suffixes_are_public(core):
    suffixes = create(core).suffixes
    assert {".pdf", ".docx", ".md", ".jpg", ".mp4", ".mp3"} <= set(suffixes)
    assert list(suffixes) == sorted(suffixes) and ".exe" not in suffixes


@pytest.mark.parametrize("name, data, reason", [
    ("a.docx", b"not a zip", "cannot be opened"),
    ("a.eml", b"\n\njust text", "no e-mail headers"),
    ("a.ics", b"hello", "not an iCalendar"),
    ("a.txt", b"\0\1\2\3", "binary"),
    ("a.txt", b"", "empty"),
    ("a.txt", b" \n ", "no content"),
    ("a.xyz", b"data", "Files of type .xyz are not supported")])
def test_broken_and_unsupported_files_fail_with_a_reason(ingest, name, data, reason):
    source = ingest({name: data})
    assert source.status == "failed" and reason in source.error
