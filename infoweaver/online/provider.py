"""Registration point: the API calls `create` once at startup."""
import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta

from ..core import Core
from ..core.models import Run
from .agent import Agent
from .interface import Online
from .mcp_server import create_server
from .tools import Tools

log = logging.getLogger(__name__)

IDLE_LIMIT = timedelta(minutes=30)
SWEEP_EVERY = 60  # seconds


class Provider(Tools):
    def __init__(self, core: Core):
        super().__init__(core)
        self.agent = Agent(core, self)
        server = create_server(self)
        # Stateless: a run lives in the database, so no MCP session is needed to continue it.
        app = server.streamable_http_app(stateless_http=True)
        self._app, self.mcp = app, server.session_manager.handle_request

    @asynccontextmanager
    async def lifespan(self) -> AsyncIterator[None]:
        async with self._app.router.lifespan_context(self._app):
            sweeper = asyncio.create_task(self._sweep())
            try:
                yield
            finally:
                sweeper.cancel()
                await asyncio.gather(sweeper, return_exceptions=True)

    async def _sweep(self) -> None:
        while True:
            try:
                self.end_abandoned_runs()
            except Exception:
                log.exception("Ending abandoned runs failed")
            await asyncio.sleep(SWEEP_EVERY)

    def end_abandoned_runs(self, now: datetime | None = None) -> None:
        """Fail runs whose agent went away without submitting.

        The built-in agent has a shorter limit of its own, so this only ever ends other agents' runs.
        """
        oldest = (now or datetime.now(UTC)) - IDLE_LIMIT
        for run in self._store.runs():
            if run.status != "running":
                continue
            # In one transaction, so a call arriving now is either counted or finds the run ended.
            with self._core.db.write():
                last = self._core.events.list(f"run:{run.id}")[-1]
                if self._store.run(run.id).status == "running" and datetime.fromisoformat(last.ts) < oldest:
                    self._store.finish_run(run.id, "failed", "The agent stopped without submitting an answer: "
                                           f"no tool was called for {IDLE_LIMIT.seconds // 60} minutes.")

    async def run_agent(self, run: Run) -> None:
        await self.agent.answer(run)


def create(core: Core) -> Online:
    return Provider(core)
