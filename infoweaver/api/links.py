"""Makes the links between files again after imports, in the background."""
import asyncio
import json
import logging
import os
import signal
import sys
import time
from collections.abc import Awaitable, Callable
from typing import Any

from ..core import Core, Settings

log = logging.getLogger(__name__)

TIMEOUT = 3600  # Seconds. Far more than a large library needs, so only a program that hangs reaches it.

Build = Callable[[Settings], Awaitable[dict[str, Any]]]  # Stores the links and returns how many `files` and `links`.


class LinkKeeper:
    """Runs one build at a time. Until it ends, and if it fails, the last links stay."""

    def __init__(self, core: Core, build: Build):
        self._core, self._build = core, build
        self._outdated = asyncio.Event()

    def refresh(self) -> None:
        """Ask for new links. During a build this asks for another one, which also sees what was imported meanwhile."""
        self._outdated.set()

    async def run(self) -> None:
        # The service may have stopped before the links of the last import were made.
        if self._core.store.job_to_link():
            self.refresh()
        while True:
            await self._outdated.wait()
            self._outdated.clear()
            try:
                await self._refresh()
            except Exception:  # The result could not be stored. Later imports still need this loop.
                log.exception("Recording the result of linking failed")

    async def _refresh(self) -> None:
        store = self._core.store
        if (job_id := store.last_finished_job()) is None:
            return
        started, result = time.monotonic(), {}
        try:
            report = await self._build(self._core.settings)
            result = {"files": report["files"], "links": report["links"]}
        except Exception as exc:
            log.exception("Linking the files failed")
            result = {"error": f"{type(exc).__name__}: {exc}"}
        store.record_links(job_id, ms=round((time.monotonic() - started) * 1000), **result)


async def build_in_process(settings: Settings) -> dict[str, Any]:
    """Run the program in a process of its own. Its memory is free afterwards, and a crash does not reach the service."""
    process = await asyncio.create_subprocess_exec(
        sys.executable, "-m", "infoweaver.offline.links", "--service",
        env={**os.environ, "DATA_DIR": str(settings.data_dir), "STATE_DIR": str(settings.state_dir)},
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, start_new_session=True)
    try:
        async with asyncio.timeout(TIMEOUT):
            output, problems = await process.communicate()
    except TimeoutError:
        raise RuntimeError(f"The links were not ready after {TIMEOUT} seconds.") from None
    finally:
        # Also ends its worker processes, which would otherwise outlive it.
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        await process.wait()
    if process.returncode:
        lines = problems.decode(errors="replace").strip().splitlines()
        log.error("The program that links files ended with %d:\n%s", process.returncode, "\n".join(lines))
        raise RuntimeError(lines[-1] if lines else f"The program ended with {process.returncode}.")
    return json.loads(output)
