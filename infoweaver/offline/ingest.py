"""The ingestor: picks a parser by file type, asks models where needed, and adds embeddings."""
import asyncio
import io
import multiprocessing
from collections import defaultdict
from collections.abc import Awaitable, Callable, Sequence
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from dataclasses import dataclass, field
from pathlib import Path

from PIL import Image, ImageOps

from ..core import Core
from ..core.llm import EMBED_BATCH, ModelEmpty, ModelError
from ..core.models import Asset, Locator, UnitDraft
from . import audio, documents, frames, pdf
from .interface import IngestContext, IngestResult
from .text import LIMIT, Block, pack
from .vision import (IMAGE, PAGE_GRAPHICS, SCANNED_PAGE, VIDEO_FRAME, Cache, Gate, Reader, Reading, flat_rgb, jpeg,
                     model_copy)

PDF_WORKERS = 2  # Processes per file.
PDF_BATCH = 8  # Pages per task.
IMAGE_THREADS = 4  # Images decoded at the same time, for all files. Every thread keeps some memory for good.
FRAMES_AT_ONCE = 12  # Frames held in memory per file. More than the model reads at once, so it never waits.


@dataclass
class Draft:
    """What a parser found. `problems` holds a place in the file, or None, and what was lost there."""
    parser: str
    units: list[UnitDraft] = field(default_factory=list)
    problems: list[tuple[str | None, str]] = field(default_factory=list)


class FileIngestor:
    def __init__(self, core: Core):
        self._core = core
        self._gate = Gate(core.settings.retry_delay)
        self._cache = Cache(core.settings.state_dir / "model-cache")
        self._images = ThreadPoolExecutor(IMAGE_THREADS, "images")
        self._parsers: dict[str, Callable[[IngestContext], Awaitable[Draft]]] = {
            ".pdf": self._pdf,
            **dict.fromkeys((".jpg", ".jpeg", ".png"), self._image),
            **dict.fromkeys((".mp4", ".m4v", ".mov", ".mkv", ".webm", ".avi",
                             ".mp3", ".m4a", ".aac", ".wav", ".flac", ".ogg", ".opus"), self._media),
            ".docx": self._document("docx", documents.word), ".eml": self._document("email", documents.email),
            ".ics": self._document("icalendar", documents.calendar),
            ".md": self._document("markdown", documents.markdown), ".txt": self._document("text", documents.plain)}
        self.suffixes = tuple(sorted(self._parsers))

    async def ingest(self, ctx: IngestContext) -> IngestResult:
        suffix = ctx.path.suffix.lower()
        parse = self._parsers.get(suffix)
        if parse is None:
            return IngestResult([], "none", "failed", f"Files of type {suffix or '(no extension)'} are not supported. "
                                                      f"Supported: {' '.join(self.suffixes)}")
        if ctx.source.size == 0:
            raise ValueError("The file is empty.")
        draft = await parse(ctx)
        units = [unit for unit in draft.units if unit.text.strip()]
        if any(len(unit.text) > LIMIT for unit in units):
            raise AssertionError(f"A unit is longer than {LIMIT} characters.")
        error = _summary(draft.problems)
        if not units:
            return IngestResult([], draft.parser, "failed", error or "The file has no content that can be read.")
        with ctx.stage("index", f"{len(units)} units"):
            units = await self._embed(ctx, units)
        return IngestResult(units, draft.parser, "partial" if error else "indexed", error)

    async def _embed(self, ctx: IngestContext, units: list[UnitDraft]) -> list[UnitDraft]:
        # A later part of a section does not repeat its heading, but the search should still know it.
        texts = [f"{unit.locator.heading}\n{unit.text}" if unit.locator.heading
                 and unit.locator.heading not in unit.text else unit.text for unit in units]
        batches = await _all([lambda start=start: self._gate(lambda: ctx.models.embed(
            texts[start:start + EMBED_BATCH], purpose="embed")) for start in range(0, len(texts), EMBED_BATCH)])
        vectors = [vector for batch in batches for vector in batch]
        return [unit.model_copy(update={"embedding": vector}) for unit, vector in zip(units, vectors, strict=True)]

    def _reader(self, ctx: IngestContext) -> Reader:
        return Reader(ctx.models, self._core.settings.vision_model, self._gate, self._cache, ctx.count_cached)

    # --- documents

    def _document(self, name: str, parse: Callable[[Path], documents.Parsed]
                  ) -> Callable[[IngestContext], Awaitable[Draft]]:
        async def run(ctx: IngestContext) -> Draft:
            with ctx.stage("parse"):
                parsed = await asyncio.to_thread(parse, ctx.path)
            draft = Draft(name, problems=[(None, problem) for problem in parsed.problems])
            text: list[Block] = []
            pictures = 0
            for block in [*parsed.blocks, None]:
                if isinstance(block, Block):
                    text.append(block)
                    continue
                draft.units += pack(text)
                heading = text[-1].heading if text else None
                text = []
                if block is not None:
                    pictures += 1
                    try:
                        draft.units += await self._picture(ctx, block, Locator(heading=heading))
                    except (ModelError, ValueError) as exc:
                        draft.problems.append((f"picture {pictures}", str(exc)))
            return draft
        return run

    # --- images

    async def _image(self, ctx: IngestContext) -> Draft:
        data = await self._decode(ctx.path.read_bytes)
        draft = Draft("image")
        try:
            draft.units = await self._picture(ctx, data, Locator())
        except ModelError as exc:
            draft.problems.append((None, str(exc)))
        return draft

    async def _picture(self, ctx: IngestContext, data: bytes, locator: Locator) -> list[UnitDraft]:
        with ctx.stage("parse"):
            stored, suffix, size, copy = await self._decode(_open_image, data)
            asset = await self._save(ctx, "image", stored, suffix, size, locator)
        with ctx.stage("describe"):
            reading = await self._reader(ctx)(IMAGE, copy, purpose="describe_image")
        return _picture_units("image", reading, locator, asset.id)

    async def _decode[T](self, work: Callable[..., T], *args) -> T:
        return await asyncio.get_running_loop().run_in_executor(self._images, work, *args)

    async def _save(self, ctx: IngestContext, kind, data: bytes, suffix: str, size: tuple[int, int],
                    locator: Locator) -> Asset:
        return await asyncio.to_thread(ctx.core.store.save_asset, ctx.source.id, kind, data, suffix, *size, locator)

    # --- PDF

    async def _pdf(self, ctx: IngestContext) -> Draft:
        with ctx.stage("parse") as stage:
            pages, assets, problems = await self._read_pdf(ctx)
            wanted = [page for page in pages if page.model_image]
            stage.detail = f"{len(pages)} pages, {len(wanted)} for the model"
        draft = Draft("pdf", problems=problems)
        with ctx.stage("describe", f"{len(wanted)} pages"):
            answers = await _all([lambda page=page: self._read_page(ctx, page) for page in wanted])
        readings = {page.number: answer for page, answer in zip(wanted, answers)}
        await asyncio.to_thread(_page_units, draft, pages, assets, readings)
        return draft

    async def _read_pdf(self, ctx: IngestContext) -> tuple[list[pdf.Page], dict[int, Asset], list]:
        """Pages in order. Worker processes keep the event loop free, and a crash in pdfium costs only this file."""
        with ProcessPoolExecutor(PDF_WORKERS, multiprocessing.get_context("spawn")) as pool:
            loop = asyncio.get_running_loop()
            try:
                count = await loop.run_in_executor(pool, pdf.inspect, ctx.path)
                if not count:
                    raise ValueError("The PDF has no pages.")
                pages: list[pdf.Page] = []
                assets: dict[int, Asset] = {}

                async def batch(start: int) -> None:
                    numbers = range(start, min(start + PDF_BATCH, count + 1))
                    for page in await loop.run_in_executor(pool, pdf.read_pages, ctx.path, numbers, ctx.work_dir):
                        data = await asyncio.to_thread(page.image.read_bytes)
                        assets[page.number] = await self._save(ctx, "page", data, page.image.suffix,
                                                               (page.width, page.height), Locator(page=page.number))
                        page.image.unlink()
                        pages.append(page)

                results = await asyncio.gather(*(batch(n) for n in range(1, count + 1, PDF_BATCH)),
                                               return_exceptions=True)
            except BrokenProcessPool as exc:
                raise ValueError("The PDF crashed the parser.") from exc
            finally:
                pool.shutdown(wait=False, cancel_futures=True)
        problems = []
        for start, result in zip(range(1, count + 1, PDF_BATCH), results):
            if isinstance(result, BaseException):
                if not pages or not isinstance(result, Exception):
                    raise result
                last = min(start + PDF_BATCH - 1, count)
                problems.append((f"pages {start}-{last}", f"Could not be read ({type(result).__name__})."))
        return sorted(pages, key=lambda page: page.number), assets, problems

    async def _read_page(self, ctx: IngestContext, page: pdf.Page) -> Reading | ModelError:
        image = await asyncio.to_thread(page.model_image.read_bytes)
        prompt, purpose = (SCANNED_PAGE, "ocr_page") if page.needs_ocr else (PAGE_GRAPHICS, "describe_page")
        try:
            return await self._reader(ctx)(prompt, image, purpose=purpose, may_be_empty=not page.needs_ocr)
        except ModelError as exc:
            return exc

    # --- video and audio

    async def _media(self, ctx: IngestContext) -> Draft:
        media = await asyncio.to_thread(audio.probe, ctx.path)
        draft = Draft("video" if media.video else "audio")
        speech, shown = await asyncio.gather(self._speech(ctx, media, draft), self._frames(ctx, media, draft))
        draft.units = sorted([*speech, *shown], key=lambda unit: (unit.locator.t_start or 0, unit.kind))
        if not draft.units and not draft.problems and not media.video:
            draft.units = [UnitDraft(kind="transcript", origin="asr", text="No speech was recognised in this recording.",
                                     locator=Locator(t_start=0, t_end=round(media.duration, 2)))]
        return draft

    async def _speech(self, ctx: IngestContext, media: audio.Media, draft: Draft) -> list[UnitDraft]:
        if not media.audio:
            return []
        try:
            with ctx.stage("parse", "audio"):
                chunks = await asyncio.to_thread(audio.extract, ctx.path, ctx.work_dir)
        except ValueError as exc:
            draft.problems.append(("audio", str(exc)))
            return []
        model = self._core.settings.asr_model

        async def transcribe(start: float, end: float, path: Path) -> list[audio.Segment]:
            async def ask() -> list[audio.Segment]:
                try:
                    heard = await self._gate(lambda: ctx.models.transcribe(path, purpose="transcribe", temperature=0))
                except ModelEmpty:
                    return []
                return heard.segments or [(0.0, end - start, heard.text)]

            try:
                found = await self._cache((model, await asyncio.to_thread(path.read_bytes)), ask, ctx.count_cached)
            except ModelError as exc:
                draft.problems.append((f"{_clock(start)}-{_clock(end)}", f"No transcript: {exc}"))
                return []
            return [(start + a, min(start + b, end), text) for a, b, text in found]

        with ctx.stage("describe", f"speech, {len(chunks)} parts") as stage:
            parts = await _all([lambda chunk=chunk: transcribe(*chunk) for chunk in chunks])
            segments = [segment for part in parts for segment in part]
            kept = audio.speech(segments)
            stage.detail += f", {len(kept)} of {len(segments)} segments are speech"
        return audio.units(kept)

    async def _frames(self, ctx: IngestContext, media: audio.Media, draft: Draft) -> list[UnitDraft]:
        if not media.video:
            return []
        with ctx.stage("parse", "frames") as stage:
            chosen, seconds = await asyncio.to_thread(lambda: frames.choose(frames.samples(ctx.path)))
            stage.detail = f"{len(chosen)} frames of {round(seconds)} s"
        if not chosen:
            draft.problems.append(("video", "The picture cannot be decoded."))
        elif seconds < media.duration * 0.95 - 2:
            draft.problems.append(("video", f"The picture could only be decoded up to {_clock(seconds)}."))
        reader, slots = self._reader(ctx), asyncio.Semaphore(FRAMES_AT_ONCE)

        async def describe(frame: frames.Frame) -> list[UnitDraft]:
            try:
                async with slots:
                    stored, size, copy = await self._decode(_grab, ctx.path, frame)
                    locator = Locator(t_start=round(frame.time, 2),
                                      t_end=round(frame.until, 2) if frame.until else None)
                    asset = await self._save(ctx, "frame", stored, ".jpg", size, locator)
                    del stored
                    reading = await reader(VIDEO_FRAME, copy, purpose="describe_frame")
            except (ModelError, ValueError) as exc:
                draft.problems.append((f"frame at {_clock(frame.time)}", str(exc)))
                return []
            return _picture_units("frame", reading, locator, asset.id)

        with ctx.stage("describe", f"{len(chosen)} frames"):
            return [unit for units in await _all([lambda frame=frame: describe(frame) for frame in chosen])
                    for unit in units]


async def _all[T](calls: Sequence[Callable[[], Awaitable[T]]]) -> list[T]:
    """Run together and keep the order. If one fails, the others are cancelled instead of running on unseen."""
    try:
        async with asyncio.TaskGroup() as group:
            tasks = [group.create_task(call()) for call in calls]
    except* Exception as errors:
        raise errors.exceptions[0] from None
    return [task.result() for task in tasks]


def _page_units(draft: Draft, pages: list[pdf.Page], assets: dict[int, Asset],
                readings: dict[int, Reading | ModelError]) -> None:
    """Add the units of all pages to `draft`: their own text or the model's reading of it, then the graphics."""
    for page, blocks in pdf.blocks(pages):
        asset, reading = assets[page.number], readings.get(page.number)
        origin, heading = "extracted", blocks[-1].heading if blocks else page.outline
        if isinstance(reading, ModelError):
            draft.problems.append((f"page {page.number}", str(reading)))
            reading = None
        if page.needs_ocr and reading and reading.text:
            origin = "ocr"
            blocks = [Block(part, heading) for part in reading.text.split("\n\n")]
            reading = Reading("", reading.description)
        draft.units += pack(blocks, origin=origin, asset_id=asset.id, page=page.number)
        if reading and reading.combined:
            locator = Locator(page=page.number, region=page.graphics, heading=heading)
            draft.units += _picture_units("page", reading, locator, asset.id)


def _picture_units(kind, reading: Reading, locator: Locator, asset_id: str) -> list[UnitDraft]:
    units = pack([Block(reading.combined)], origin="vlm", asset_id=asset_id)
    return [unit.model_copy(update={"kind": kind, "locator": locator}) for unit in units]


def _open_image(data: bytes) -> tuple[bytes, str, tuple[int, int], bytes]:
    """The image to store with its suffix and size, and the copy for the model. Stored upright, never scaled."""
    try:
        with Image.open(io.BytesIO(data)) as image:
            image.load()
            unchanged = image.getexif().get(0x0112, 1) == 1 and image.format in ("JPEG", "PNG") \
                and image.mode in ("RGB", "RGBA", "L", "P", "1")
            upright = image if unchanged else ImageOps.exif_transpose(image)
            if unchanged:
                stored, suffix = data, ".jpg" if image.format == "JPEG" else ".png"
            else:
                stored, suffix = jpeg(flat_rgb(upright)), ".jpg"
            return stored, suffix, upright.size, model_copy(upright)
    except (OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise ValueError(f"The image cannot be read: {exc}") from exc


def _grab(video: Path, frame: frames.Frame) -> tuple[bytes, tuple[int, int], bytes]:
    image = frames.grab(video, frame)
    return jpeg(flat_rgb(image)), image.size, model_copy(image)


def _clock(seconds: float) -> str:
    return f"{int(seconds) // 60:02}:{seconds % 60:04.1f}"


def _summary(problems: list[tuple[str | None, str]]) -> str | None:
    """One sentence per reason, with all places it applies to."""
    places = defaultdict(list)
    for place, reason in problems:
        places[reason].append(place)
    return " ".join(f"{', '.join(filter(None, where))}: {reason}" if any(where) else reason
                    for reason, where in places.items()) or None
