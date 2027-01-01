"""A fake model service that never leaves the process, and imports through the real queue."""
import asyncio
import json

import httpx
import pytest

from infoweaver.api.queue import ImportQueue
from infoweaver.core.llm import ModelClient
from infoweaver.offline.provider import create


class FakeModels:
    """Answers like the model service. Replace `reading`, `speech` or `reply` to change the answers."""

    def __init__(self):
        self.reading = {"text": "", "description": "A drawing of a paper boat.", "status": "described", "reason": ""}
        self.finish = "stop"
        self.speech = [(0.0, 2.0, "The harbour opens at nine."), (2.0, 4.0, "Bring a lantern.")]
        self.reply = None  # Called with the path and the request before anything else.
        self.requests: list[tuple[str, dict]] = []
        self.active = self.most_active = 0

    def count(self, path: str) -> int:
        return sum(name.endswith(path) for name, _ in self.requests)

    @property
    def prompts(self) -> list[str]:
        return [body["messages"][0]["content"][0]["text"] for name, body in self.requests if name.endswith("completions")]

    async def handle(self, request: httpx.Request) -> httpx.Response:
        path, is_json = request.url.path, "json" in request.headers["content-type"]
        body = json.loads(request.content) if is_json else {}
        self.requests.append((path, body))
        self.active += 1
        self.most_active = max(self.most_active, self.active)
        try:
            await asyncio.sleep(0.001)
            if self.reply and (response := self.reply(path, body)):
                return response
            if path.endswith("embeddings"):
                return httpx.Response(200, json={"data": [
                    {"index": i, "embedding": [1.0, float(len(text))]} for i, text in enumerate(body["input"])]})
            if path.endswith("transcriptions"):
                return httpx.Response(200, json={
                    "text": " ".join(text for _, _, text in self.speech),
                    "segments": [{"start": a, "end": b, "text": text} for a, b, text in self.speech]})
            return httpx.Response(200, json={"choices": [
                {"message": {"content": json.dumps(self.reading)}, "finish_reason": self.finish}]})
        finally:
            self.active -= 1


@pytest.fixture
def models(core):
    fake = FakeModels()
    core.models = ModelClient(core.settings, core.events, httpx.MockTransport(fake.handle))
    return fake


@pytest.fixture
def ingest(core, models):
    """Import files, given as {name: bytes}, through the real queue. Returns the source of the first one."""
    def run(files: dict[str, bytes]):
        for name, data in files.items():
            (core.settings.data_dir / name).write_bytes(data)

        async def work():
            queue = ImportQueue(core, create(core))
            job = await queue.submit("")
            worker = asyncio.create_task(queue.run())
            while core.store.job(job.id).status not in ("finished", "failed"):
                await asyncio.sleep(0.01)
            worker.cancel()

        asyncio.run(work())
        name = next(iter(files))
        return next(source for source in core.store.sources() if source.path == name)
    return run
