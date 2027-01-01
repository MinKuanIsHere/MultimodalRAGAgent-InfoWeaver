"""What the online package provides to the API: five tools, the built-in agent and the MCP app.

The field descriptions are shown to agents.
"""
from contextlib import AbstractAsyncContextManager
from typing import Annotated, Any, Literal, Protocol

from pydantic import BeforeValidator, Field, WithJsonSchema, model_serializer
from starlette.types import ASGIApp

from ..core.models import Agent, LinkType, Locator, Model, Run, Unit, UnitKind

REGION_HELP = ("[x, y, w, h] as whole pixels of the original image, with the origin at the top left. "
               "These are not normalized 0-1 or 0-1000 coordinates. "
               "Valid range: 0 <= x < width, 0 <= y < height, w > 0, h > 0, "
               "where width and height are returned by `view`.")


def _region(value: Any) -> Any:
    # A boolean equals 0 or 1, but is never a coordinate.
    whole = isinstance(value, list | tuple) and len(value) == 4 and all(
        isinstance(n, int | float) and not isinstance(n, bool) and n == n // 1 for n in value)
    if not whole or value[2] <= 0 or value[3] <= 0:
        raise ValueError(f"region must be {REGION_HELP}")
    return value


Region = Annotated[tuple[int, int, int, int], BeforeValidator(_region), WithJsonSchema(
    {"type": "array", "items": {"type": "integer"}, "minItems": 4, "maxItems": 4, "description": REGION_HELP})]
RunId = Annotated[str, Field(description="The id that `start` returned.")]


class ToolError(Exception):
    """A call the agent can correct. Becomes an HTTP error with this message."""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


class Noticed(Model):
    """A result that can carry a remark for the agent. It is left out of the JSON when there is none."""
    notice: str | None = None

    @model_serializer(mode="wrap")
    def _omit_empty_notice(self, handler) -> dict[str, Any]:
        values = handler(self)
        if values.get("notice") is None:
            values.pop("notice", None)
        return values


class StartArgs(Model):
    question: Annotated[str, Field(min_length=1, description="The user's question, word for word.")]
    agent: Annotated[Agent, Field(description="Which agent is calling.")] = "other"


class StartResult(Model):
    run_id: str
    limits: dict[str, int]


class SearchArgs(Model):
    run_id: RunId
    query: Annotated[str, Field(description="Words or a sentence describing what to find.")]
    limit: Annotated[int, Field(ge=1, le=50)] = 8
    kinds: Annotated[list[UnitKind] | None, Field(description="Only these kinds of unit.")] = None
    source_id: Annotated[str | None, Field(description="Only this source.")] = None


class SearchHit(Model):
    id: str
    kind: UnitKind
    source_id: str
    path: str
    locator: Locator
    summary: str
    asset_id: str | None  # Set when there is a picture to `view`.


class SearchResult(Noticed):
    hits: list[SearchHit]


class ReadArgs(Model):
    run_id: RunId
    unit_id: str
    before: Annotated[int, Field(ge=0, le=20, description="Also return this many units before it.")] = 0
    after: Annotated[int, Field(ge=0, le=20, description="Also return this many units after it.")] = 0


class RelatedFile(Model):
    """A link, seen from the file that is read."""
    path: str
    unit_id: str  # Where the evidence is in the related file.
    type: LinkType
    direction: Literal["to_related", "from_related"] | None = None  # Only for links that have one.
    reason: str

    @model_serializer(mode="wrap")
    def _omit_missing_direction(self, handler) -> dict[str, Any]:
        return {name: value for name, value in handler(self).items() if value is not None}


class ReadResult(Noticed):
    units: list[Unit]
    truncated: bool = False
    how_to_continue: str | None = None
    related: list[RelatedFile] = []  # Strongest first. Listed here, their units do not count as delivered.

    @model_serializer(mode="wrap")
    def _omit_empty(self, handler) -> dict[str, Any]:
        return {name: value for name, value in handler(self).items() if value or name not in ("notice", "related")}


class ViewArgs(Model):
    """Needs `asset_id` or `unit_id`."""
    run_id: RunId
    asset_id: Annotated[str | None, Field(description="The picture. Needed unless `unit_id` is given.")] = None
    unit_id: Annotated[str | None, Field(description="A unit that has a picture.")] = None
    region: Annotated[Region | None, Field(
        description=f"Leave out to see the whole picture. Otherwise the part to show: {REGION_HELP}")] = None


class ViewResult(Noticed):
    asset_id: str
    unit_ids: list[str]  # Units this picture belongs to; they count as delivered.
    media_type: str
    data: str  # Base64. The MCP server turns it into image content.
    width: int  # Size of the original image.
    height: int
    region: Region  # The part shown.
    scale: float = 1.0  # Pixels sent / pixels of the original image.


class SubmitArgs(Model):
    run_id: RunId
    answer: Annotated[str, Field(description="The final answer, with [unit id] after each statement it supports.")]
    citations: Annotated[list[str], Field(
        description="Ids of the units that support the answer. Each must have been read or viewed in this run.")] = []
    status: Annotated[Literal["answered", "insufficient"], Field(
        description="`insufficient` when the evidence does not answer the question.")] = "answered"


class RejectedCitation(Model):
    unit_id: str
    reason: str


class SubmitResult(Noticed):
    accepted: bool
    rejected: list[RejectedCitation] = []


class Online(Protocol):
    """Each tool checks `run_id` and emits `tool.called` and `tool.returned`.

    Runs begin with `core.store.start_run` and end with `core.store.finish_run`,
    which also emit `run.started` and `run.finished`.
    """
    mcp: ASGIApp  # Serves /mcp. The API's host check applies to it too.

    def lifespan(self) -> AbstractAsyncContextManager[None]:
        """Entered at startup and left at shutdown, for the MCP session manager."""
        ...

    async def start(self, args: StartArgs) -> StartResult: ...
    async def search(self, args: SearchArgs) -> SearchResult: ...
    async def read(self, args: ReadArgs) -> ReadResult: ...
    async def view(self, args: ViewArgs) -> ViewResult: ...
    async def submit(self, args: SubmitArgs) -> SubmitResult: ...

    async def run_agent(self, run: Run) -> None:
        """Answer an already started run. If it raises or does not finish the run, the run becomes failed."""
        ...
