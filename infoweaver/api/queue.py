"""The import queue: one job at a time, a few files of it in parallel, inside the API process."""
import asyncio
import hashlib
import logging
import mimetypes
import posixpath
import tempfile
from collections.abc import Callable
from pathlib import Path

from ..core import Core
from ..core.models import Job, Source
from ..core.paths import UPLOADS, inside, locate
from ..offline.interface import IngestContext, IngestResult, Ingestor

log = logging.getLogger(__name__)

OFFICE = "application/vnd.openxmlformats-officedocument."
for suffix, kind in {".docx": "wordprocessingml.document", ".xlsx": "spreadsheetml.sheet",
                     ".pptx": "presentationml.presentation"}.items():
    mimetypes.add_type(OFFICE + kind, suffix)


class ImportQueue:
    def __init__(self, core: Core, ingestor: Ingestor, when_empty: Callable[[], None] = lambda: None):
        """`when_empty` is called after a job if no other one is waiting."""
        self._core, self._ingestor, self._when_empty = core, ingestor, when_empty
        self._jobs: asyncio.Queue[str] = asyncio.Queue()
        self._slots = asyncio.Semaphore(core.settings.ingest_concurrency)

    async def submit(self, path: str) -> Job:
        """Queue a file or a directory of the data directory, or of the uploads if the path starts with `uploads`.

        Raises ValueError for paths outside of them and FileNotFoundError if there are no files.
        """
        job = await asyncio.to_thread(self._register, path)
        self._jobs.put_nowait(job.id)
        return job

    def _register(self, path: str) -> Job:
        settings = self._core.settings
        root, relative = locate(settings, posixpath.normpath(path))
        uploaded, root = root == settings.uploads_dir, root.resolve()
        files = {(f"{UPLOADS}/" if uploaded else "") + str(file.relative_to(root)): file
                 for file in _scan(root, inside(root, relative))}
        if not uploaded and (reserved := [name for name in files if name.split("/")[0] == UPLOADS]):
            log.warning("Skipped %d files: the name %r in the data directory is reserved.", len(reserved), UPLOADS)
            for name in reserved:
                del files[name]
        if not files:
            raise FileNotFoundError(f"No files at {path!r}.")
        with self._core.db.write():
            sources = [self._core.store.add_source(
                name, mimetypes.guess_type(file.name)[0] or "application/octet-stream",
                file.stat().st_size) for name, file in files.items()]
            return self._core.store.create_job([source.id for source in sources])

    async def run(self) -> None:
        while True:
            job_id = await self._jobs.get()
            try:
                sources = self._core.store.start_job(job_id)
                await asyncio.gather(*(self._import(job_id, source) for source in sources))
                self._core.store.finish_job(job_id, "finished")
            except Exception:
                log.exception("Job %s stopped", job_id)
                self._core.store.finish_job(job_id, "failed")
            if self._jobs.empty():
                self._when_empty()

    async def _import(self, job_id: str, source: Source) -> None:
        store = self._core.store
        async with self._slots:
            self._core.events.emit(f"job:{job_id}", "source.started", {"source_id": source.id, "path": source.path})
            ctx = None
            try:
                path = inside(*locate(self._core.settings, source.path))
                source = store.set_source(source.id, status="parsing", sha256=await asyncio.to_thread(_sha256, path))
                with tempfile.TemporaryDirectory(prefix="ingest-") as work_dir:
                    ctx = IngestContext(self._core, job_id, source, path, Path(work_dir))
                    result = await self._ingestor.ingest(ctx)
                await asyncio.to_thread(self._save, job_id, source, result, ctx.cached)
            except Exception as exc:
                log.exception("Import of source %s failed", source.id)
                store.finish_source(job_id, source.id, "failed", error=f"{type(exc).__name__}: {exc}",
                                    cached=ctx.cached if ctx else 0)

    def _save(self, job_id: str, source: Source, result: IngestResult, cached: int) -> None:
        status, error = result.status, result.error
        if status != "failed" and not result.units:
            status, error = "failed", error or "The parser found no content."
        with self._core.db.write():
            # A failed import keeps the units of the last good one.
            units = self._core.store.save_units(source.id, result.units) if status != "failed" else []
            assets = {unit.asset_id for unit in units if unit.asset_id}
            self._core.store.finish_source(job_id, source.id, status, units=len(units), assets=len(assets),
                                           error=error, parser=result.parser, cached=cached)


def _scan(root: Path, start: Path) -> list[Path]:
    """Regular files at `start`, without hidden ones and links that leave `root`."""
    files = [start] if start.is_file() else sorted(start.rglob("*"))
    return [file for file in files if file.is_file() and file.resolve().is_relative_to(root)
            and not any(part.startswith(".") for part in file.relative_to(root).parts)]


def _sha256(path: Path) -> str:
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()
