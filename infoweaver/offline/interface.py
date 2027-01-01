"""What the offline package provides to the import queue."""
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from time import monotonic
from types import SimpleNamespace
from typing import Literal, Protocol

from ..core import Core
from ..core.llm import ModelClient
from ..core.models import Source, UnitDraft


@dataclass(frozen=True)
class IngestResult:
    """Outcome for one file.

    Use `partial` with an `error` when some content was lost, for example a page the
    model refused to describe. A result without units is recorded as failed.
    """
    units: list[UnitDraft]
    parser: str
    status: Literal["indexed", "partial", "failed"] = "indexed"
    error: str | None = None


@dataclass
class IngestContext:
    """`models` records its calls in this job, for this file only. Save images with `core.store.save_asset`."""
    core: Core
    job_id: str
    source: Source
    path: Path  # The original file, read-only.
    work_dir: Path  # Empty scratch directory, deleted afterwards.
    models: ModelClient = field(init=False)
    cached: int = field(default=0, init=False)  # Model results reused for this file.

    def __post_init__(self) -> None:
        self.models = self.core.models.bind(f"job:{self.job_id}", source_id=self.source.id)

    def count_cached(self) -> None:
        self.cached += 1

    @contextmanager
    def stage(self, name: Literal["parse", "describe", "index"], detail: str | None = None) -> Iterator[SimpleNamespace]:
        """Time a stage and emit `source.stage` when it ends. `detail` can be changed inside the block."""
        started, stage = monotonic(), SimpleNamespace(detail=detail)
        try:
            yield stage
        finally:
            self.core.events.emit(f"job:{self.job_id}", "source.stage", {
                "source_id": self.source.id, "stage": name, "ms": round((monotonic() - started) * 1000),
                "detail": stage.detail})


class Ingestor(Protocol):
    suffixes: Sequence[str]  # Supported file name endings, in lower case with the dot.

    async def ingest(self, ctx: IngestContext) -> IngestResult:
        """Turn one file into units, including embeddings.

        Any exception marks only this file as failed. Run blocking work with
        `asyncio.to_thread`: the API shares this event loop.
        """
        ...
