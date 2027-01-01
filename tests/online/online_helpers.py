"""Shared by the online tests: sample evidence and a stand-in for the model API."""
import asyncio
import io
import json

import httpx
from PIL import Image

from infoweaver.core.models import UnitDraft


def png(width=100, height=50, colour="navy"):
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), colour).save(buffer, "PNG")
    return buffer.getvalue()


def text(value, **options):
    return UnitDraft(kind="text", text=value, origin="extracted", **options)


def call(name, _id="c1", **arguments):
    """A model reply that calls one tool."""
    return {"content": None, "tool_calls": [{"id": _id, "type": "function", "function": {
        "name": name, "arguments": json.dumps(arguments)}}]}


class FakeModel:
    """Plays the model API. `script` has one step per chat call, and the last one repeats.

    A step is a message, a response, or a function of the request that returns either.
    """

    def __init__(self, script, vector):
        self.script, self.vector, self.requests, self.embeddings = list(script), vector, [], 0

    async def __call__(self, request):
        body = json.loads(request.content)
        if request.url.path.endswith("/embeddings"):
            self.embeddings += 1
            if self.vector == "slow":
                await asyncio.sleep(30)
            if not self.vector:
                return httpx.Response(400, text="no embeddings today")
            return httpx.Response(200, json={"data": [{"index": 0, "embedding": self.vector}]})
        self.requests.append(body)
        step = self.script.pop(0) if len(self.script) > 1 else self.script[0]
        if callable(step):
            step = step(body)
        if hasattr(step, "__await__"):
            step = await step
        if isinstance(step, httpx.Response):
            return step
        return httpx.Response(200, json={"choices": [{"message": {"role": "assistant", **step}}],
                                         "usage": {"prompt_tokens": 10, "completion_tokens": 5}})
