"""Client for any OpenAI-compatible API.

A call either returns usable content or raises `ModelError`. Refused and empty
replies have their own subclasses, so they cannot be mistaken for content. A
refusal written as ordinary prose cannot be detected here: ask for structured
output (`response_format`) when that matters.
"""
import asyncio
import base64
import logging
import time
from collections.abc import Callable, Sequence
from copy import copy
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx

from .config import Settings
from .events import EventLog

log = logging.getLogger(__name__)
EMBED_BATCH = 64
MAX_THINKING = 20_000  # characters


class ModelError(Exception):
    """The call failed."""


class ModelRefused(ModelError):
    """The model or its content filter declined to answer."""


class ModelEmpty(ModelError):
    """The reply has no content."""


class _Retryable(ModelError):
    pass


def _hide(text: str, key: str) -> str:
    return text.replace(key, "***") if key else text


def _thinking(message: dict[str, Any], key: str) -> dict[str, Any]:
    """The reasoning in a reply, or else the text beside its tool calls. The message is not changed."""
    for text in (message.get("reasoning_content"), message.get("content") if message.get("tool_calls") else None):
        if isinstance(text, str) and text.strip():
            # Half a surrogate pair cannot be stored, and must not end the run.
            text = _hide(text, key).encode("utf-8", "replace").decode()
            return {"thinking": text[:MAX_THINKING], "thinking_truncated": len(text) > MAX_THINKING}
    return {"thinking": None, "thinking_truncated": False}


@dataclass(frozen=True)
class ChatResult:
    text: str
    message: dict[str, Any]  # Append to `messages` to continue the conversation; holds `tool_calls`.
    truncated: bool  # The reply hit the token limit and is incomplete.


@dataclass(frozen=True)
class Transcript:
    text: str
    segments: list[tuple[float, float, str]]  # start, end (seconds), text


class ModelClient:
    def __init__(self, settings: Settings, events: EventLog, transport: httpx.AsyncBaseTransport | None = None):
        self._settings, self._events = settings, events
        self._stream: str | None = None
        self._labels: dict[str, str] = {}
        self._http = httpx.AsyncClient(timeout=settings.timeout, transport=transport)

    def bind(self, stream: str, **labels: str) -> "ModelClient":
        """A client that records its calls in `stream`, sharing this one's connections.

        `labels` are added to every event, for example the source the calls are for.
        """
        bound = copy(self)
        bound._stream, bound._labels = stream, labels
        return bound

    async def close(self) -> None:
        await self._http.aclose()

    async def chat(self, messages: list[dict], *, purpose: str, model: str | None = None,
                   record_thinking: bool = False, **params: Any) -> ChatResult:
        """`params` go into the request body, for example `tools`, `temperature` or `max_tokens`.

        `record_thinking` only adds to the event. The request and the result stay the same.
        """
        model = model or self._settings.agent_model
        thinking = {"thinking": None, "thinking_truncated": False} if record_thinking else {}

        def parse(body: dict) -> ChatResult:
            choice = body["choices"][0]
            message, finish = choice["message"], choice.get("finish_reason")
            if record_thinking:
                thinking.update(_thinking(message, self._settings.api_key))
            text = message.get("content") or ""
            if message.get("refusal") or finish == "content_filter":
                raise ModelRefused(f"{model} refused: {message.get('refusal') or finish}")
            if not text.strip() and not message.get("tool_calls"):
                raise ModelEmpty(f"{model} returned no content (finish_reason: {finish})")
            return ChatResult(text, message, finish == "length")

        return await self._call("/chat/completions", purpose, model, parse, thinking,
                                json={"model": model, "messages": messages, **params})

    async def vision(self, prompt: str, images: Sequence[bytes], *, purpose: str, model: str | None = None,
                     **params: Any) -> ChatResult:
        """Ask about PNG, JPEG or WebP images."""
        content = [{"type": "text", "text": prompt}]
        for image in images:
            kind = "jpeg" if image[:2] == b"\xff\xd8" else "webp" if image[8:12] == b"WEBP" else "png"
            url = f"data:image/{kind};base64,{base64.b64encode(image).decode()}"
            content.append({"type": "image_url", "image_url": {"url": url}})
        return await self.chat([{"role": "user", "content": content}], purpose=purpose,
                               model=model or self._settings.vision_model, **params)

    async def embed(self, texts: Sequence[str], *, purpose: str, model: str | None = None) -> list[list[float]]:
        """One vector per text, in the same order."""
        model = model or self._settings.embed_model
        vectors: list[list[float]] = []
        for start in range(0, len(texts), EMBED_BATCH):
            batch = list(texts[start:start + EMBED_BATCH])

            def parse(body: dict) -> list[list[float]]:
                found = {item["index"]: item["embedding"] for item in body["data"]}
                if set(found) != set(range(len(batch))):
                    raise ModelEmpty(f"{model} returned {len(found)} of {len(batch)} embeddings")
                return [found[i] for i in range(len(batch))]

            vectors += await self._call("/embeddings", purpose, model, parse, json={"model": model, "input": batch})
        return vectors

    async def transcribe(self, audio: Path, *, purpose: str, model: str | None = None, **params: Any) -> Transcript:
        """Speech to text with timestamps. Silence raises `ModelEmpty`."""
        model = model or self._settings.asr_model

        def parse(body: dict) -> Transcript:
            text = body["text"].strip()
            if not text:
                raise ModelEmpty(f"{model} returned no speech")
            return Transcript(text, [(s["start"], s["end"], s["text"].strip()) for s in body.get("segments") or []])

        return await self._call("/audio/transcriptions", purpose, model, parse,
                                data={"model": model, "response_format": "verbose_json", **params},
                                files={"file": (audio.name, await asyncio.to_thread(audio.read_bytes))})

    async def _call(self, path: str, purpose: str, model: str, parse: Callable[[Any], Any],
                    details: dict[str, Any] | None = None, **request: Any) -> Any:
        """`parse` may fill in `details`, which become part of the event."""
        if not self._settings.models_ready:
            no_key = "" if self._settings.api_key else " LLM_API_KEY is not set either; most services need it."
            raise ModelError(f"LLM_BASE_URL is not set, so models are disabled.{no_key}")
        for attempt in range(self._settings.max_retries + 1):
            if attempt:
                await asyncio.sleep(self._settings.retry_delay * 2 ** (attempt - 1))
            started, usage, error = time.monotonic(), {}, None
            try:
                body = await self._send(path, request)
                usage = body.get("usage") or {}
                return parse(body)
            except _Retryable as exc:
                error = failure = exc
            except ModelError as exc:
                error = exc
                raise
            except (LookupError, TypeError, AttributeError, ValueError) as exc:
                error = ModelError(f"{model} sent a malformed reply: {exc!r}")
                raise error from exc
            except asyncio.CancelledError:
                error = "cancelled"
                raise
            finally:
                self._record({"purpose": purpose, "model": model, "ms": round((time.monotonic() - started) * 1000),
                              "input_tokens": usage.get("prompt_tokens"),
                              "output_tokens": usage.get("completion_tokens"),
                              "error": str(error) if error else None, **(details or {})})
        raise ModelError(f"{model} failed after {attempt + 1} attempts: {failure}")

    async def _send(self, path: str, request: dict) -> Any:
        key = self._settings.api_key
        if not key.isascii():
            raise ModelError("LLM_API_KEY has characters that cannot be sent.")
        try:
            # httpx limits each read; this limits the whole call.
            async with asyncio.timeout(self._settings.timeout):
                response = await self._http.post(self._settings.base_url.rstrip("/") + path,
                                                 headers={"Authorization": f"Bearer {key}"} if key else {}, **request)
        except httpx.InvalidURL as exc:
            raise ModelError(f"LLM_BASE_URL is not a valid address: {exc}") from exc
        except (httpx.TransportError, TimeoutError) as exc:
            raise _Retryable(_hide(f"{type(exc).__name__}: {exc}", key)) from exc
        if response.is_success:
            return response.json()
        message = _hide(f"HTTP {response.status_code}: {response.text[:300]}", key)
        if response.status_code in (401, 403) and not key:
            message += " (LLM_API_KEY is not set)"
        raise (_Retryable if response.status_code in (408, 429) or response.status_code >= 500 else ModelError)(message)

    def _record(self, payload: dict[str, Any]) -> None:
        if self._stream:
            self._events.emit(self._stream, "model.called", {**payload, **self._labels})
        else:
            log.info("model.called %s", payload)
