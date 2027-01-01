"""Reads PDF pages with pdfium: text with paragraphs and headings, a page image, and where the graphics are.

Only layout decides which pages need a model: how much text a page has, how much of its
ink lies outside the text, and for scans, how damaged the text layer is. Ink also works
for scans, where the whole page is one image and image size says nothing.

pdfium is not thread-safe, so `read_pages` is meant to run in a worker process.
"""
import ctypes
import itertools
import re
from collections import Counter
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import pypdfium2 as pdfium
import pypdfium2.raw as raw
from PIL import Image

from .text import Block
from .vision import jpeg, model_copy

DPI = 150
MIN_SIDE, MAX_SIDE = 1600, 2400  # Long side of a page image.

LITTLE_TEXT = 100  # Characters. A page with less, and with ink outside the text, is read by the model.
SCAN_COVER = 0.8  # One image over this share of the page means the page is a scan.
DAMAGED = 0.035  # Share of broken words in a scan's text layer above which the page is read again.

GRID = 1000  # Long side, in pixels, of the copy used to find graphics.
CELL = 8
CONTRAST = 60  # Difference between the darkest and lightest pixel of a cell that holds ink.
MIN_GRAPHIC = 0.006  # Share of the page's cells that graphics need, to ignore rules, bullets and specks.
LONG, THIN = 6, 2  # Cells in a run that make a rule.
MIN_PICTURE = 0.01  # Share of the page that an embedded image needs. Smaller ones are icons.
MIN_STROKES = 5  # Curved or slanted lines that make a drawing.
MAX_PATHS = 3000  # Looked at per page. Maps can have hundreds of thousands.

_HYPHENS = "\u0002\ufffe"  # pdfium's marks for a word divided at the end of a line.
_CONTROLS = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f\ufffe\uffff]")
_SYMBOLS = re.compile(r"[\ue000-\uf8ff]")  # Bullets and icons of symbol fonts, which have no standard character.

Box = tuple[float, float, float, float]  # left, top, right, bottom in pixels of the page image


@dataclass
class Line:
    text: str
    box: Box
    size: float
    bold: bool = False
    divided: bool = False  # The last word continues on the next line.
    row: bool = False  # A row of a form, which never continues on the next line.
    parts: list[Box] = field(default_factory=list)  # The areas covered, when a line jumps up or down.


@dataclass
class Page:
    number: int
    lines: list[Line]
    image: Path
    width: int
    height: int
    scan: bool
    blank: bool
    graphics: tuple[int, int, int, int] | None  # x, y, width, height around all graphics
    outline: str | None = None
    model_image: Path | None = None  # Only for pages that a model has to read.

    @property
    def needs_ocr(self) -> bool:
        if self.blank:
            return False
        chars = sum(len(re.sub(r"\s", "", line.text)) for line in self.lines)
        if chars < LITTLE_TEXT and (self.scan or self.graphics or not chars):
            return True
        return self.scan and damage(self.lines) > DAMAGED


def inspect(path: Path) -> int:
    """Number of pages. Raises ValueError if the file cannot be opened."""
    with _open(path) as pdf:
        return len(pdf)


def read_pages(path: Path, numbers: Sequence[int], out: Path) -> list[Page]:
    """Read some pages, writing their images to `out`."""
    with _open(path) as pdf:
        pdf.init_forms()  # Needed to see what was filled in.
        outline = _outline(pdf)
        return [_read(pdf, number, outline.get(number), out) for number in numbers]


def _open(path: Path) -> pdfium.PdfDocument:
    try:
        return pdfium.PdfDocument(path)
    except pdfium.PdfiumError as exc:
        raise ValueError(f"The file cannot be opened as a PDF: {exc}") from None


def _outline(pdf: pdfium.PdfDocument) -> dict[int, str]:
    """The first bookmark title of each page that has one."""
    titles: dict[int, str] = {}
    for mark in pdf.get_toc():
        target = mark.get_dest()
        index = target.get_index() if target else None
        if index is not None and (title := " ".join(mark.get_title().split())):
            titles.setdefault(index + 1, title[:200])
    return titles


def _read(pdf: pdfium.PdfDocument, number: int, outline: str | None, out: Path) -> Page:
    page = pdf[number - 1]
    try:
        width, height = page.get_size()
        side = min(max(max(width, height) * DPI / 72, MIN_SIDE), MAX_SIDE)
        image = page.render(scale=side / max(width, height)).to_pil().convert("RGB")
        fields = _fields(pdf, page, *image.size)
        lines = _lines(page, *image.size, words=bool(fields))
        if fields:
            lines = _rows(lines, fields)
        pictures = _pictures(page, *image.size)
        cover = max((share for share, _ in pictures), default=0.0)
        pictures += _drawing(page, *image.size)
    finally:
        page.close()
    ink = _ink(image)
    target = out / f"page-{number}{'.jpg' if cover > 0.1 else '.png'}"
    if target.suffix == ".jpg":
        target.write_bytes(jpeg(image, 92))
    else:
        # PNG keeps drawings and text exact. Photos and scans would be several times larger.
        image.save(target, compress_level=4)
    result = Page(number, lines, target, *image.size, scan=cover >= SCAN_COVER, blank=not lines and not ink.any(),
                  graphics=_graphics(ink, lines, pictures if cover < SCAN_COVER else [], image.size), outline=outline)
    if result.needs_ocr or result.graphics:
        result.model_image = out / f"model-{number}.jpg"
        result.model_image.write_bytes(model_copy(image))
    return result


def _pictures(page: pdfium.PdfPage, width: int, height: int) -> list[tuple[float, Box]]:
    """The embedded images of a page: the share of the page each covers, and where it is."""
    boxes = [_bounds(item, page, width, height) for item in page.get_objects([raw.FPDF_PAGEOBJ_IMAGE], max_depth=4)]
    return [(_share(box, width, height), box) for box in boxes if box]


def _drawing(page: pdfium.PdfPage, width: int, height: int) -> list[tuple[float, Box]]:
    """The area of a line drawing, in the form of `_pictures`. Tables and frames have only upright lines."""
    boxes = []
    for item in itertools.islice(page.get_objects([raw.FPDF_PAGEOBJ_PATH], max_depth=4), MAX_PATHS):
        box = _bounds(item, page, width, height)
        if box and max(box[2] - box[0], box[3] - box[1]) >= 0.02 * max(width, height) and _is_slanted(item):
            boxes.append(box)
    if len(boxes) < MIN_STROKES:
        return []
    area = _around(boxes)
    return [(_share(area, width, height), area)]


def _is_slanted(path: pdfium.PdfObject) -> bool:
    """Whether a path has a curve or a line that is neither horizontal nor vertical."""
    x, y, last = ctypes.c_float(), ctypes.c_float(), None
    for index in range(min(raw.FPDFPath_CountSegments(path), 20)):
        segment = raw.FPDFPath_GetPathSegment(path, index)
        kind = raw.FPDFPathSegment_GetType(segment)
        raw.FPDFPathSegment_GetPoint(segment, x, y)
        point = x.value, y.value
        if kind == raw.FPDF_SEGMENT_BEZIERTO:
            return True
        if kind == raw.FPDF_SEGMENT_LINETO and last and min(abs(point[0] - last[0]), abs(point[1] - last[1])) > 1:
            return True
        last = point
    return False


def _bounds(item: pdfium.PdfObject, page: pdfium.PdfPage, width: int, height: int) -> Box | None:
    """Where an object is on the page image, also inside nested groups. None if it is not visible."""
    try:
        bounds, group = item.get_bounds(), item.container
        while group is not None:
            bounds, group = group.get_matrix().on_rect(*bounds), group.container
    except pdfium.PdfiumError:
        return None
    left, top, right, bottom = _pixels(page, width, height, *bounds)
    box = max(left, 0), max(top, 0), min(right, width), min(bottom, height)
    return box if box[0] <= box[2] and box[1] <= box[3] else None


def _share(box: Box, width: int, height: int) -> float:
    return (box[2] - box[0]) * (box[3] - box[1]) / (width * height)


def _pixels(page: pdfium.PdfPage, width: int, height: int, left: float, bottom: float, right: float,
            top: float) -> Box:
    """A box in pixels of the page image. Page rotation and crop are taken into account."""
    x, y = ctypes.c_int(), ctypes.c_int()
    points = []
    for px, py in ((left, top), (right, bottom)):
        raw.FPDF_PageToDevice(page, 0, 0, width, height, 0, px, py, x, y)
        points.append((x.value, y.value))
    (x0, y0), (x1, y1) = points
    return min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1)


def _lines(page: pdfium.PdfPage, width: int, height: int, words: bool = False) -> list[Line]:
    """The text of a page line by line, or word by word."""
    text = page.get_textpage()
    try:
        count = text.count_chars()
        codes = [raw.FPDFText_GetUnicode(text, i) for i in range(count)]
        lines, start = [], 0
        for end in [i for i, code in enumerate(codes) if code == 10 or words and code == 32] + [count]:
            line = _line(text, page, width, height, codes, start, end)
            if line:
                lines.append(line)
            start = end + 1
        return lines
    finally:
        text.close()


def _line(text: pdfium.PdfTextPage, page: pdfium.PdfPage, width: int, height: int, codes: list[int],
          start: int, end: int) -> Line | None:
    content = "".join(map(chr, codes[start:end])).encode("utf-16", "surrogatepass").decode("utf-16", "replace")
    divided = content.rstrip()[-1:] in tuple(_HYPHENS)
    content = _SYMBOLS.sub("•", _CONTROLS.sub("", content)).strip()
    rect, boxes, bold = raw.FS_RECTF(), [], 0
    for i in range(start, end):
        if codes[i] > 32 and raw.FPDFText_GetLooseCharBox(text, i, rect):
            boxes.append((min(rect.left, rect.right), min(rect.bottom, rect.top),
                          max(rect.left, rect.right), max(rect.bottom, rect.top)))
            bold += raw.FPDFText_GetFontWeight(text, i) >= 600
    if not content or not boxes:
        return None
    size = float(np.median([box[3] - box[1] for box in boxes]))
    groups = [[boxes[0]]]
    for last, box in zip(boxes, boxes[1:]):
        if abs(box[1] - last[1]) > size:
            groups.append([])
        groups[-1].append(box)
    parts = [_pixels(page, width, height, *_around(group)) for group in groups]
    return Line(content, _around(parts), size, bold * 2 > len(boxes), divided, parts=parts)


def _around(boxes: Sequence[Box]) -> Box:
    lefts, tops, rights, bottoms = zip(*boxes)
    return min(lefts), min(tops), max(rights), max(bottoms)


def _fields(pdf: pdfium.PdfDocument, page: pdfium.PdfPage, width: int, height: int) -> list[Line]:
    """Form fields, also empty ones, and written notes. They are drawn on the page but are not part of its text.

    Nothing if no field was filled in: then the page reads better as ordinary text.
    """
    found, any_content = [], False
    for index in range(raw.FPDFPage_GetAnnotCount(page)):
        annot = raw.FPDFPage_GetAnnot(page, index)
        try:
            kind, rect = raw.FPDFAnnot_GetSubtype(annot), raw.FS_RECTF()
            if kind == raw.FPDF_ANNOT_WIDGET and pdf.formenv:
                field = raw.FPDFAnnot_GetFormFieldType(pdf.formenv, annot)
                if field in (raw.FPDF_FORMFIELD_CHECKBOX, raw.FPDF_FORMFIELD_RADIOBUTTON):
                    checked = raw.FPDFAnnot_IsChecked(pdf.formenv, annot)
                    value, filled = "[x]" if checked else "[ ]", checked
                elif field in (raw.FPDF_FORMFIELD_TEXTFIELD, raw.FPDF_FORMFIELD_COMBOBOX, raw.FPDF_FORMFIELD_LISTBOX):
                    value = filled = _string(raw.FPDFAnnot_GetFormFieldValue, pdf.formenv, annot)
                else:
                    continue
            elif kind not in (raw.FPDF_ANNOT_LINK, raw.FPDF_ANNOT_POPUP, raw.FPDF_ANNOT_WIDGET):
                value = filled = _string(raw.FPDFAnnot_GetStringValue, annot, b"Contents")
            else:
                continue
            if raw.FPDFAnnot_GetRect(annot, rect):
                any_content |= bool(filled)
                box = _pixels(page, width, height, rect.left, rect.bottom, rect.right, rect.top)
                found.append(Line(value, box, 0.0))
        finally:
            raw.FPDFPage_CloseAnnot(annot)
    return found if any_content else []


def _string(read, *args) -> str:
    """A UTF-16 string from a pdfium function that first reports the size it needs."""
    size = read(*args, None, 0)
    buffer = ctypes.create_string_buffer(size)
    read(*args, ctypes.cast(buffer, ctypes.POINTER(raw.FPDF_WCHAR)), size)
    return " ".join(buffer.raw.decode("utf-16-le", "replace").replace("\0", "").split())


def _rows(words: list[Line], fields: list[Line]) -> list[Line]:
    """Printed words and field values at the same height, from left to right, so that a value follows its label."""
    for word in words:
        x, y = (word.box[0] + word.box[2]) / 2, (word.box[1] + word.box[3]) / 2
        if any(box[0] <= x <= box[2] and box[1] <= y <= box[3] for box in (field.box for field in fields)):
            # The fill-in line under a field, which is a run of one character.
            word.text = re.sub(r"(\S)\1{3,}", "", word.text)
    rows: list[list[Line]] = []
    for line in sorted([item for item in (*words, *fields) if item.text],
                       key=lambda item: item.box[1] + item.box[3]):
        middle = (line.box[1] + line.box[3]) / 2
        if rows and any(item.box[1] < middle < item.box[3] and (item.box[1] + item.box[3]) / 2 > line.box[1]
                        for item in rows[-1]):
            rows[-1].append(line)
        else:
            rows.append([line])
    result = []
    for row in rows:
        row.sort(key=lambda item: item.box[0])
        printed = [item for item in row if item.size]
        boxes = [item.box for item in row]
        result.append(Line(" ".join(item.text for item in row), _around(boxes),
                           max((item.size for item in printed), default=1.0),
                           len(row) == len(printed) and all(item.bold for item in row), row=True, parts=boxes))
    return result


def damage(lines: list[Line]) -> float:
    """Share of broken words, a sign that an earlier OCR of a scan failed: symbols or changes of case inside a word,
    digits between letters, and stray single characters."""
    words = " ".join(line.text for line in lines).split()
    if len(words) < 20:
        return 0.0
    broken = 0
    for word in words:
        core = re.sub(r"^\W+|\W+$", "", word)
        inner = re.sub(r"[-–—'’.,/¬]", "", core)
        broken += (not core or not inner.isalnum() or len(core) == 1 and core.isascii() and core.isalpha()
                   and core not in "aAIO" or bool(re.search(r"[a-z][A-Z]|[A-Za-z]\d[A-Za-z]", inner)))
    return broken / len(words)


def _ink(image: Image.Image) -> np.ndarray:
    """Which cells of a coarse grid hold visible detail. Plain areas of any colour do not."""
    small = image.convert("L")
    small.thumbnail((GRID, GRID), Image.Resampling.BOX)
    pixels = np.asarray(small)
    rows, columns = pixels.shape[0] // CELL, pixels.shape[1] // CELL
    cells = pixels[:rows * CELL, :columns * CELL].reshape(rows, CELL, columns, CELL)
    ink = cells.max((1, 3)).astype(np.int16) - cells.min((1, 3)) > CONTRAST
    # Scans have dark borders and punch marks at the very edge.
    ink[[0, -1]] = ink[:, [0, -1]] = False
    return ink


def _graphics(ink: np.ndarray, lines: list[Line], pictures: list[tuple[float, Box]],
              size: tuple[int, int]) -> tuple[int, int, int, int] | None:
    """The area around all graphics: large embedded images, and ink that is neither text nor just thin rules."""
    rows, columns = ink.shape
    unit = max(size) / GRID * CELL  # Side of a cell in pixels of the page image.
    free = ink.copy()
    for part in (part for line in lines for part in line.parts):
        left, top, right, bottom = (value / unit for value in part)
        free[max(0, int(top) - 1):int(bottom) + 2, max(0, int(left) - 1):int(right) + 2] = False
    # Without rules, which are long and thin, most of the cells around a drawing hold ink and few around the rest.
    across, down = _runs(free), _runs(free.T).T
    free &= ~((across >= LONG) & (down <= THIN) | (down >= LONG) & (across <= THIN))
    padded = np.pad(free, 1).astype(np.int8)
    around = sum(padded[1 + dy:rows + 1 + dy, 1 + dx:columns + 1 + dx] for dy in (-1, 0, 1) for dx in (-1, 0, 1))
    solid = free & (around >= 5)
    large = solid.sum() >= MIN_GRAPHIC * ink.size
    for share, box in pictures:
        left, top, right, bottom = (int(value / unit) for value in box)
        area = np.s_[top:bottom + 1, left:right + 1]
        # Coloured panels are often images too, but they hold no detail of their own.
        if share >= MIN_PICTURE and free[area].sum() >= 5:
            solid[area] = True
            large = True
    if not large:
        return None
    ys, xs = np.nonzero(solid)
    left, top = int(max(xs.min() - 1, 0) * unit), int(max(ys.min() - 1, 0) * unit)
    right, bottom = min(int((xs.max() + 2) * unit), size[0]), min(int((ys.max() + 2) * unit), size[1])
    return left, top, right - left, bottom - top


def _runs(cells: np.ndarray) -> np.ndarray:
    """For every filled cell, the length of the horizontal run it belongs to."""
    lengths = np.zeros(cells.shape, np.int16)
    for row, out in zip(np.pad(cells, ((0, 0), (1, 1))).astype(np.int8), lengths):
        starts, ends = np.nonzero(np.diff(row) == 1)[0], np.nonzero(np.diff(row) == -1)[0]
        for start, end in zip(starts, ends):
            out[start:end] = end - start
    return lengths


# --- paragraphs and headings


def body_size(pages: Sequence[Page]) -> float:
    """The font size most characters of the document use."""
    sizes: Counter[float] = Counter()
    for page in pages:
        for line in page.lines:
            sizes[round(line.size * 2) / 2] += len(line.text)
    return max(sizes.most_common(1)[0][0], 1.0) if sizes else 1.0


def blocks(pages: Sequence[Page]) -> Iterator[tuple[Page, list[Block]]]:
    """The paragraphs of each page. A section continues over page breaks until the next heading."""
    body, heading = body_size(pages), None
    for page in pages:
        result = []
        if page.scan:
            heading = page.outline or heading
        for paragraph in _paragraphs(page.lines):
            text = _join(paragraph)
            level = 0 if page.scan else _heading_level(paragraph, text, page.lines, body)
            if level:
                heading = " ".join(text.split())
                text = f"{'#' * level} {heading}"
            result.append(Block(text, heading, is_heading=bool(level)))
        if page.outline and not any(block.is_heading for block in result):
            heading = page.outline  # Its place on the page is unknown, so it counts from the next page.
        yield page, result


def _paragraphs(lines: list[Line]) -> Iterator[list[Line]]:
    current: list[Line] = []
    for line in lines:
        if current:
            last = current[-1]
            height = max(line.box[3] - line.box[1], 1)
            space = line.box[1] - last.box[3] > 0.7 * height
            new_column = line.box[1] < last.box[1] - 0.5 * height
            other_font = abs(line.size - last.size) > 0.15 * last.size or line.bold != last.bold
            indent = min(item.box[0] for item in current) + 0.8 * height < line.box[0] < last.box[2]
            if space or new_column or other_font or indent:
                yield current
                current = []
        current.append(line)
    if current:
        yield current


def _join(lines: list[Line]) -> str:
    """Rejoin wrapped lines. A line that ends early, as in lists and tables, keeps its line break."""
    left, right = min(line.box[0] for line in lines), max(line.box[2] for line in lines)
    text = lines[0].text
    for last, line in zip(lines, lines[1:]):
        if last.divided:
            text += line.text
        elif last.row or last.box[2] < right - 0.15 * (right - left):
            text += "\n" + line.text
        else:
            text += ("" if _unspaced(text[-1]) and _unspaced(line.text[0]) else " ") + line.text
    return text


def _unspaced(char: str) -> bool:
    """Characters of scripts written without spaces between words."""
    return "\u3000" <= char <= "\u9fff" or "\uf900" <= char <= "\ufaff" or "\uff00" <= char <= "\uffef"


def _heading_level(lines: list[Line], text: str, others: list[Line], body: float) -> int:
    """1 to 3 for a heading, 0 for other text: short, set apart, and larger or bolder than the body."""
    if len(lines) > 3 or len(text) > 200 or not any(char.isalpha() for char in text):
        return 0
    ratio = lines[0].size / body
    if ratio >= 1.2:
        return 1 if ratio >= 1.7 else 2 if ratio >= 1.35 else 3
    top, bottom = lines[0].box[1], lines[-1].box[3]
    beside = any(min(other.box[3], bottom) - max(other.box[1], top) > 0.5 * (other.box[3] - other.box[1])
                 for other in others if not any(other is line for line in lines))
    near = 0.4 * (lines[0].box[3] - lines[0].box[1])
    inside = any(abs(top - other.box[3]) < near for other in others) \
        and any(abs(other.box[1] - bottom) < near for other in others)
    # Bold text beside other text is a table header or a label, and between close lines it is emphasis.
    return 3 if ratio >= 0.95 and lines[0].bold and not beside and not inside and len(text) <= 120 else 0
