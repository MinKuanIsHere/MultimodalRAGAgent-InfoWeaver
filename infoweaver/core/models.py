"""The data model from docs/ARCHITECTURE.md. Change that document first."""
import hashlib
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, computed_field, model_serializer

SourceStatus = Literal["queued", "parsing", "indexed", "partial", "failed"]
UnitKind = Literal["text", "table", "image", "page", "frame", "transcript"]
Origin = Literal["extracted", "ocr", "vlm", "asr"]
AssetKind = Literal["image", "page", "frame"]
JobStatus = Literal["queued", "running", "finished", "failed"]
Agent = Literal["builtin", "codex", "hermes", "other"]
RunStatus = Literal["running", "answered", "insufficient", "failed"]
EventType = Literal[
    "job.started", "job.finished", "source.started", "source.stage", "source.finished",
    "run.started", "run.finished", "tool.called", "tool.returned", "model.called", "links.finished",
]
LinkType = Literal["mentions", "same_conversation", "same_picture", "same_view", "same_audio", "same_passage",
                   "same_identifier", "same_name", "same_series", "same_day", "same_place"]


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class Locator(Model):
    page: int | None = None
    t_start: float | None = None
    t_end: float | None = None
    region: tuple[int, int, int, int] | None = None
    heading: str | None = None

    @model_serializer
    def _omit_missing(self) -> dict[str, Any]:
        return {name: value for name, value in self if value is not None}


class Source(Model):
    id: str
    path: str
    media_type: str
    sha256: str | None = None  # Known once parsing starts.
    size: int
    status: SourceStatus
    error: str | None = None
    parser: str | None = None
    units: int = 0  # Current units only, without the ones a later import replaced.


class ImportStages(Model):
    """Milliseconds, or None for a stage that did not run. Stages can overlap, so they may add up to more than `ms`."""
    parse: int | None = None
    describe: int | None = None
    index: int | None = None


class ImportRecord(Model):
    """The last finished import of a source. A number is None when it is not known, and 0 only when it is zero."""
    job_id: str
    status: Literal["indexed", "partial", "failed"]
    started_at: str
    finished_at: str
    ms: int
    stages: ImportStages
    model_calls: int | None  # Every request, including retries and failed ones.
    failed_calls: int | None
    cached: int | None  # Results reused from an earlier import instead of calling a model.
    input_tokens: int | None
    output_tokens: int | None
    unreported_calls: int | None  # Calls without usage. Their tokens are missing from the sums.


class SourceDetail(Source):
    """A source as the API returns it."""
    last_import: ImportRecord | None = Field(default=None, serialization_alias="import")


class Unit(Model):
    id: str
    source_id: str
    seq: int
    kind: UnitKind
    text: str
    locator: Locator = Locator()
    asset_id: str | None = None
    origin: Origin


class UnitDraft(Model):
    """A unit as a parser produces it. The store assigns `id` and `seq`."""
    kind: UnitKind
    text: str
    origin: Origin
    locator: Locator = Locator()
    asset_id: str | None = None
    embedding: list[float] | None = Field(default=None, repr=False)


class Asset(Model):
    id: str
    source_id: str
    kind: AssetKind
    path: str
    width: int
    height: int
    locator: Locator = Locator()


class LinkEnd(Model):
    source_id: str
    unit_id: str  # Where the evidence is. The first unit when it is in the name or the properties of the file.
    evidence: str  # The words or values in this file, as they are there.


class Link(Model):
    """Why two files belong together. There is at most one for every two files."""
    type: LinkType
    ends: tuple[LinkEnd, LinkEnd]
    directed: bool = False  # Whether the first end points to the second, such as a text that names the other file.
    reason: str
    strength: float  # Orders the links of a file. Only comparable within one library.

    @computed_field
    @property
    def id(self) -> str:
        """Depends only on the type and the files, so it stays when the links are made again."""
        return hashlib.sha256(" ".join([self.type, *(end.source_id for end in self.ends)]).encode()).hexdigest()[:12]


class Job(Model):
    """`done` counts sources that became usable, `failed` the rest. Together they reach `total`."""
    id: str
    status: JobStatus
    total: int
    done: int
    failed: int
    created_at: str


class Run(Model):
    id: str
    question: str
    agent: Agent
    status: RunStatus
    answer: str | None = None
    citations: list[str] = []
    started_at: str
    finished_at: str | None = None
    usage: dict[str, int] = {}


class Event(Model):
    seq: int
    stream: str
    ts: str
    type: EventType
    payload: dict[str, Any]
