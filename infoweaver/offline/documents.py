"""Text formats: Markdown, plain text, e-mail, calendars and Word. Each parser returns blocks in reading order."""
import re
from collections.abc import Iterator
from dataclasses import dataclass, field
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from html.parser import HTMLParser
from pathlib import Path

import docx
from docx.document import Document as WordDocument
from docx.oxml.ns import qn
from docx.table import Table, _Cell
from docx.text.paragraph import Paragraph
from docx.text.run import Run

from .text import Block, decode, split_table


@dataclass
class Parsed:
    blocks: list[Block | bytes]  # Bytes are an embedded picture, at its place in the text.
    problems: list[str] = field(default_factory=list)


def markdown(path: Path) -> Parsed:
    text, problem = decode(path.read_bytes())
    blocks: list[Block] = []
    heading: str | None = None
    lines: list[str] = []
    fence: str | None = None

    def flush() -> None:
        while lines and not lines[0].strip():
            lines.pop(0)
        if len(lines) > 1 and lines[0].lstrip().startswith("|") and re.fullmatch(r"[\s|:-]+", lines[1]):
            blocks.extend(Block(part, heading, "table") for part in split_table(list(lines), 2))
        elif lines:
            blocks.append(Block("\n".join(lines).rstrip(), heading))
        lines.clear()

    for line in text.split("\n"):
        marker = re.match(r"\s*(```+|~~~+)", line)
        if marker and (fence is None or line.strip().startswith(fence)):
            fence = marker[1] if fence is None else None
            lines.append(line)
        elif fence:
            lines.append(line)
        elif title := re.match(r"#{1,6}\s+(.+?)\s*#*$", line):
            flush()
            heading = title[1][:200]
            blocks.append(Block(line.strip(), heading, is_heading=True))
        elif not line.strip():
            flush()
        else:
            if lines and lines[-1].lstrip().startswith("|") != line.lstrip().startswith("|"):
                flush()
            lines.append(line)
    flush()
    return Parsed(blocks, [problem] if problem else [])


def plain(path: Path) -> Parsed:
    text, problem = decode(path.read_bytes())
    return Parsed([Block(part.strip("\n")) for part in re.split(r"\n\s*\n", text) if part.strip()],
                  [problem] if problem else [])


# --- e-mail


class _Text(HTMLParser):
    """Visible text of an HTML mail, one line per block element."""
    BREAKS = {"p", "div", "br", "tr", "li", "table", "ul", "ol", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6"}

    def __init__(self, html: str):
        super().__init__()
        self._parts: list[str] = []
        self._hidden = 0
        self.feed(html)
        self.close()
        lines = (" ".join(line.split()) for line in "".join(self._parts).split("\n"))
        self.text = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "head"):
            self._hidden += 1
        elif tag in self.BREAKS:
            self._parts.append("\n\n" if tag in ("p", "table") or tag[0] == "h" else "\n")
        elif tag in ("td", "th"):
            self._parts.append(" ")

    def handle_endtag(self, tag):
        if tag in ("script", "style", "head"):
            self._hidden = max(0, self._hidden - 1)
        elif tag in self.BREAKS:
            self._parts.append("\n")

    def handle_data(self, data):
        if not self._hidden:
            self._parts.append(re.sub(r"\s+", " ", data))


def email(path: Path) -> Parsed:
    with path.open("rb") as file:
        message: EmailMessage = BytesParser(policy=policy.default).parse(file)
    fields = [f"{name}: {message[name]}" for name in ("From", "To", "Cc", "Bcc", "Reply-To", "Date", "Subject")
              if message[name]]
    if not fields:
        raise ValueError("The file has no e-mail headers.")
    subject = str(message["Subject"] or "").strip()[:200] or None
    problems, body, attachments = [], "", []
    found = message.get_body(("plain", "html"))
    if found:
        try:
            body = found.get_content()
        except LookupError:
            body = (found.get_payload(decode=True) or b"").decode("utf-8", "replace")
        if "\ufffd" in body:
            problems.append(f"Some characters of the body are not valid {found.get_content_charset()}.")
        if found.get_content_type() == "text/html":
            body = _Text(body).text
    for part in message.walk():
        name = part.get_filename()
        if part is not found and (name or part.is_attachment()):
            attachments.append(f"- {name or 'unnamed'} ({part.get_content_type()})")
    if attachments:
        fields.append("Attachments (names only, contents are not indexed):\n" + "\n".join(attachments))
    paragraphs = re.split(r"\n\s*\n", body.replace("\r\n", "\n"))
    return Parsed([Block("\n".join(fields), subject), *(Block(p.strip("\n"), subject) for p in paragraphs if p.strip())],
                  problems)


# --- calendar


def calendar(path: Path) -> Parsed:
    text, problem = decode(path.read_bytes())
    lines = re.sub(r"\n[ \t]", "", text).split("\n")  # Long lines are folded.
    if not any(line.strip().upper() == "BEGIN:VCALENDAR" for line in lines):
        raise ValueError("The file is not an iCalendar file.")
    entries: list[list[str]] = [[]]  # One per component of the calendar, with everything nested in it.
    open_components: list[str] = []
    for line in filter(None, map(str.strip, lines)):
        name, _, value = line.partition(":")
        if name.upper() == "BEGIN":
            open_components.append(value.upper())
            if len(open_components) == 2:
                entries.append([])
            entries[-1].append(value.upper())
        elif name.upper() == "END":
            if open_components:
                open_components.pop()
        elif value:
            entries[-1].append(_property(line))
    if open_components:
        problem = problem or "The file ends in the middle of an entry."
    blocks = []
    for entry in entries:
        title = next((line.removeprefix("SUMMARY: ")[:200] for line in entry if line.startswith("SUMMARY: ")), None)
        if title:
            blocks.append(Block(f"# {title}", title, is_heading=True))
        blocks.append(Block("\n".join(entry), title))
    return Parsed(blocks, [problem] if problem else [])


def _property(line: str) -> str:
    # The value starts at the first colon outside quotes.
    name, value = re.match(r'((?:[^":]|"[^"]*")*):?(.*)', line, re.S).groups()
    value = re.sub(r"\\([nN,;\\])", lambda m: "\n" if m[1] in "nN" else m[1], value)
    name, _, parameters = name.partition(";")
    return f"{name.upper()}{f' ({parameters})' if parameters else ''}: {_when(value)}"


def _when(value: str) -> str:
    """Dates in readable ISO form."""
    match = re.fullmatch(r"(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z?))?", value)
    if not match:
        return value
    year, month, day, hour, minute, second, zone = match.groups()
    return f"{year}-{month}-{day}" + (f" {hour}:{minute}:{second}{' UTC' if zone else ''}" if hour else "")


# --- Word


def word(path: Path) -> Parsed:
    try:
        document = docx.Document(str(path))
    except Exception as exc:
        raise ValueError(f"The file cannot be opened as a Word document: {type(exc).__name__}.") from exc
    blocks: list[Block | bytes] = []
    problems: list[str] = []
    heading: str | None = None
    for item in document.iter_inner_content():
        if isinstance(item, Table):
            rows = _table(item)
            blocks += [Block(part, heading, "table") for part in split_table(rows, 2)]
            for paragraph in _cell_paragraphs(item):
                blocks += _pictures(paragraph, problems)
            continue
        text, level = _paragraph(item), _level(item)
        if text and level:
            heading = " ".join(text.split())[:200]
            blocks.append(Block(f"{'#' * level} {text}", heading, is_heading=True))
        elif text:
            blocks.append(Block(text, heading))
        blocks += [Block(box, heading) for box in _text_boxes(item)]
        blocks += _pictures(item, problems)
    blocks += [Block(text) for text in _margins(document)]
    blocks += [Block(text) for text in _notes(document)]
    return Parsed(blocks, problems)


def _level(paragraph: Paragraph) -> int:
    """Heading level from the outline level of the style, which does not depend on its name's language."""
    style = paragraph.style
    if style is not None and style.name in ("Title", "Subtitle"):
        return 1 if style.name == "Title" else 2
    while style is not None:
        outline = style.element.find(f"{qn('w:pPr')}/{qn('w:outlineLvl')}")
        if outline is not None:
            return min(int(outline.get(qn("w:val"))) + 1, 6) if int(outline.get(qn("w:val"))) < 9 else 0
        style = style.base_style
    return 0


def _paragraph(paragraph: Paragraph) -> str:
    text = paragraph.text.strip()
    properties = paragraph._p.pPr
    style = paragraph.style.name if paragraph.style is not None else ""
    listed = properties is not None and properties.numPr is not None or style.startswith("List")
    return f"- {text}" if text and listed else text


def _table(table: Table) -> list[str]:
    rows = []
    for row in table.rows:
        # A merged cell is returned once for every column it covers.
        cells = [cell for i, cell in enumerate(row.cells) if i == 0 or cell._tc is not row.cells[i - 1]._tc]
        rows.append("| " + " | ".join(_cell(cell) for cell in cells) + " |")
        if len(rows) == 1:
            rows.append("|" + " --- |" * len(cells))
    return rows


def _cell(cell: _Cell) -> str:
    parts = []
    for item in cell.iter_inner_content():
        parts += [_cell(c) for row in item.rows for c in row.cells] if isinstance(item, Table) else [item.text]
    return " ".join(" ".join(part.split()) for part in parts if part.strip()).replace("|", "\\|")


def _cell_paragraphs(table: Table) -> Iterator[Paragraph]:
    seen = set()
    for row in table.rows:
        for cell in row.cells:
            if id(cell._tc) not in seen:
                seen.add(id(cell._tc))
                yield from cell.paragraphs


def _text_boxes(paragraph: Paragraph) -> Iterator[str]:
    for box in paragraph._p.iter(qn("w:txbxContent")):
        # Word stores a second copy of each box for old versions.
        if any(parent.tag.endswith("}Fallback") for parent in box.iterancestors()):
            continue
        lines = ["".join(t.text or "" for t in p.iter(qn("w:t"))) for p in box.iter(qn("w:p"))]
        if text := "\n".join(line for line in lines if line.strip()):
            yield text


def _pictures(paragraph: Paragraph, problems: list[str]) -> Iterator[bytes]:
    for run in paragraph._p.iter(qn("w:r")):
        for blip in Run(run, paragraph)._r.iter(qn("a:blip")):
            part = paragraph.part.related_parts.get(blip.get(qn("r:embed")))
            if part is None:
                problems.append("A linked picture is not stored in the document.")
            else:
                yield part.blob


def _margins(document: WordDocument) -> list[str]:
    """Headers and footers, without repetitions."""
    texts = []
    for section in document.sections:
        for area in (section.header, section.footer, section.first_page_header, section.first_page_footer):
            if not area.is_linked_to_previous:
                texts.append("\n".join(p.text.strip() for p in area.paragraphs if p.text.strip()))
    return [text for text in dict.fromkeys(texts) if text]


def _notes(document: WordDocument) -> Iterator[str]:
    from lxml import etree
    for relation in document.part.rels.values():
        if relation.reltype.endswith(("/footnotes", "/endnotes")):
            root = etree.fromstring(relation.target_part.blob, etree.XMLParser(resolve_entities=False))
            for note in root:
                if text := "".join(t.text or "" for t in note.iter(qn("w:t"))).strip():
                    yield f"Note {note.get(qn('w:id'))}: {text}"
