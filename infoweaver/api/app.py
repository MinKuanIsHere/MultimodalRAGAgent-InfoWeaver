"""The HTTP API from docs/ARCHITECTURE.md."""
import asyncio
import logging
import mimetypes
from collections.abc import AsyncIterator, Callable
from contextlib import AsyncExitStack, asynccontextmanager
from pathlib import Path
from typing import Annotated, Any

from fastapi import FastAPI, Header, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.routing import Route

from ..core import Core, Settings
from ..core.models import Job, Link, Run, Source, SourceDetail, Unit
from ..core.paths import inside, locate
from ..offline import provider as offline_provider
from ..offline.interface import Ingestor
from ..online import interface as tools
from ..online import provider as online_provider
from .export import export_run, source_markdown
from .links import Build, LinkKeeper, build_in_process
from .queue import ImportQueue
from .uploads import Uploads

log = logging.getLogger(__name__)


class IngestBody(BaseModel):
    path: str = ""


class RunBody(BaseModel):
    question: Annotated[str, Field(min_length=1)]


def _found[T](item: T | None) -> T:
    if item is None:
        raise HTTPException(404, "Not found.")
    return item


def _with_imports(core: Core, sources: list[Source]) -> list[SourceDetail]:
    imports = core.imports.latest()
    return [SourceDetail(**dict(source), last_import=imports.get(source.id)) for source in sources]


def _file(root: Path, relative: str, media_type: str) -> FileResponse:
    try:
        path = inside(root, relative)
    except ValueError:
        path = None
    if path is None or not path.is_file():
        raise HTTPException(404, "The file is not available.")
    # Imported files are untrusted: anything that could run scripts on this origin is shown as text.
    if media_type == "text/html" or media_type.endswith("xml"):
        media_type = "text/plain"
    return FileResponse(path, media_type=media_type, headers={"X-Content-Type-Options": "nosniff"})


def create_app(settings: Settings | None = None,
               ingestor: Callable[[Core], Ingestor | None] = offline_provider.create,
               online: Callable[[Core], tools.Online | None] = online_provider.create,
               build_links: Build = build_in_process) -> FastAPI:
    logging.basicConfig(level=logging.INFO)
    core = Core(settings or Settings.from_env())
    store = core.store
    importer, agent = ingestor(core), online(core)
    links = LinkKeeper(core, build_links) if importer and core.settings.links else None
    queue = ImportQueue(core, importer, links.refresh if links else lambda: None) if importer else None
    uploads = Uploads(core.settings.uploads_dir, importer.suffixes,
                      core.settings.max_upload_mb * 1024 ** 2) if importer else None
    tasks: set[asyncio.Task] = set()

    def background(coroutine) -> None:
        task = asyncio.create_task(coroutine)
        tasks.add(task)
        task.add_done_callback(tasks.discard)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        async with AsyncExitStack() as stack:
            stack.callback(core.close)
            stack.push_async_callback(core.models.close)
            if agent:
                await stack.enter_async_context(agent.lifespan())
            if queue:
                background(queue.run())
            if links:
                background(links.run())
            yield
            for task in tuple(tasks):
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    app = FastAPI(title="InfoWeaver", lifespan=lifespan)
    app.state.core = core
    # Blocks web pages that point their own domain at this port (DNS rebinding).
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])

    @app.get("/api/health")
    def health() -> dict[str, Any]:
        """`models` tells whether a model service is configured; it does not call the model API."""
        return {"status": "ok", "models": core.settings.models_ready, "offline": bool(importer),
                "online": bool(agent), "upload": uploads.limits if uploads else None, "links": core.settings.links}

    @app.get("/api/sources")
    def list_sources() -> list[SourceDetail]:
        return _with_imports(core, store.sources())

    @app.get("/api/sources/{source_id}")
    def get_source(source_id: str) -> SourceDetail:
        return _with_imports(core, [_found(store.source(source_id))])[0]

    @app.get("/api/sources/{source_id}/units")
    def get_units(source_id: str) -> list[Unit]:
        return store.units(_found(store.source(source_id)).id)

    @app.get("/api/sources/{source_id}/markdown")
    def get_markdown(source_id: str) -> PlainTextResponse:
        return PlainTextResponse(source_markdown(core, _found(store.source(source_id)).id), media_type="text/markdown")

    @app.get("/api/sources/{source_id}/raw")
    def get_raw(source_id: str) -> FileResponse:
        source = _found(store.source(source_id))
        return _file(*locate(core.settings, source.path), source.media_type)

    @app.get("/api/links")
    def list_links() -> list[Link]:
        return store.links() if core.settings.links else []

    @app.get("/api/sources/{source_id}/links")
    def get_links(source_id: str) -> list[Link]:
        source = _found(store.source(source_id))
        return store.links(source.id) if core.settings.links else []

    @app.get("/api/assets/{asset_id}")
    def get_asset(asset_id: str) -> FileResponse:
        asset = _found(store.asset(asset_id))
        return _file(core.settings.state_dir, asset.path,
                     mimetypes.guess_type(asset.path)[0] or "application/octet-stream")

    @app.post("/api/ingest", status_code=202)
    async def ingest(body: IngestBody) -> Job:
        if queue is None:
            raise HTTPException(501, "The offline package is not implemented yet.")
        try:
            return await queue.submit(body.path)
        except FileNotFoundError as exc:
            raise HTTPException(404, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc

    # Other websites cannot call this: browsers ask first before a cross-origin PUT, and that request is refused.
    # The path converter lets names with a slash reach the check, which explains the error.
    @app.put("/api/uploads/{filename:path}", status_code=202)
    async def upload(filename: str, request: Request) -> Job:
        """The body is the file itself. It is stored and then imported like any other file."""
        if uploads is None or queue is None:
            raise HTTPException(501, "The offline package is not implemented yet.")
        return await queue.submit(await uploads.receive(filename, request.stream()))

    @app.get("/api/jobs")
    def list_jobs() -> list[Job]:
        return store.jobs()

    @app.get("/api/jobs/{job_id}")
    def get_job(job_id: str) -> Job:
        return _found(store.job(job_id))

    def need_online() -> tools.Online:
        if agent is None:
            raise HTTPException(501, "The online package is not implemented yet.")
        return agent

    async def answer(run: Run) -> None:
        error = "The agent stopped without submitting an answer."
        try:
            await need_online().run_agent(run)
        except Exception as exc:
            log.exception("Run %s failed", run.id)
            error = f"{type(exc).__name__}: {exc}"
        if store.run(run.id).status == "running":
            store.finish_run(run.id, "failed", error)

    @app.post("/api/runs", status_code=202)
    async def create_run(body: RunBody) -> Run:
        need_online()
        run = store.start_run(body.question, "builtin")
        background(answer(run))
        return run

    @app.get("/api/runs")
    def list_runs() -> list[Run]:
        return store.runs()

    @app.get("/api/runs/{run_id}")
    def get_run(run_id: str) -> Run:
        return _found(store.run(run_id))

    @app.get("/api/runs/{run_id}/export")
    def get_export(run_id: str) -> dict[str, Any]:
        return export_run(core, _found(store.run(run_id)))

    @app.get("/api/events")
    async def stream_events(stream: Annotated[str, Query(pattern="^(job|run):[a-z0-9]+$")],
                            last_event_id: Annotated[int, Header(ge=0)] = 0) -> StreamingResponse:
        """All events of one stream, then live ones. Each message is a complete event as JSON."""
        kind, _, item_id = stream.partition(":")
        _found(store.job(item_id) if kind == "job" else store.run(item_id))

        async def messages() -> AsyncIterator[str]:
            async for event in core.events.subscribe(stream, last_event_id):
                yield f"id: {event.seq}\ndata: {event.model_dump_json()}\n\n" if event else ": keep-alive\n\n"

        return StreamingResponse(messages(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})

    @app.exception_handler(tools.ToolError)
    async def tool_error(request: Request, exc: tools.ToolError) -> JSONResponse:
        return JSONResponse({"detail": str(exc)}, exc.status)

    @app.post("/api/tools/start")
    async def start(args: tools.StartArgs) -> tools.StartResult:
        return await need_online().start(args)

    @app.post("/api/tools/search")
    async def search(args: tools.SearchArgs) -> tools.SearchResult:
        return await need_online().search(args)

    @app.post("/api/tools/read")
    async def read(args: tools.ReadArgs) -> tools.ReadResult:
        return await need_online().read(args)

    @app.post("/api/tools/view")
    async def view(args: tools.ViewArgs) -> tools.ViewResult:
        return await need_online().view(args)

    @app.post("/api/tools/submit")
    async def submit(args: tools.SubmitArgs) -> tools.SubmitResult:
        return await need_online().submit(args)

    # Both spellings are routed directly, because MCP clients may not follow a redirect on POST.
    mcp = _Mcp(agent)
    app.router.routes += [Route("/mcp", mcp), Route("/mcp/", mcp)]

    if core.settings.web_dir.is_dir():
        app.mount("/", StaticFiles(directory=core.settings.web_dir, html=True))
    return app


class _Mcp:
    """An ASGI app, so the route passes every method and the raw stream through."""

    def __init__(self, online: tools.Online | None):
        self._online = online

    async def __call__(self, scope, receive, send) -> None:
        app = self._online.mcp if self._online else JSONResponse(
            {"detail": "The online package is not implemented yet."}, 501)
        await app(scope, receive, send)
