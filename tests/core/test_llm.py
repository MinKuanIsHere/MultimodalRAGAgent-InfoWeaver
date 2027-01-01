import asyncio
import json
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

import httpx
import pytest

from infoweaver.core.llm import ModelClient, ModelEmpty, ModelError, ModelRefused


def reply(content="hello", finish="stop", **message):
    return {"choices": [{"message": {"content": content, **message}, "finish_reason": finish}],
            "usage": {"prompt_tokens": 7, "completion_tokens": 3}}


def client(core, handler, **changes):
    models = ModelClient(replace(core.settings, **changes), core.events, transport=httpx.MockTransport(handler))
    return models.bind("run:a")


def called(core):
    return [e.payload for e in core.events.list("run:a") if e.type == "model.called"]


def test_chat_returns_text_and_records_the_call(core):
    seen = {}

    def handler(request):
        seen.update(json.loads(request.content), auth=request.headers["authorization"])
        return httpx.Response(200, json=reply())

    result = asyncio.run(client(core, handler).chat([{"role": "user", "content": "hi"}], purpose="agent"))
    assert (result.text, result.truncated) == ("hello", False)
    assert seen["model"] == core.settings.agent_model and seen["auth"] == "Bearer test-key"
    [event] = called(core)
    assert event.pop("ms") >= 0
    assert event == {"purpose": "agent", "model": core.settings.agent_model,
                     "input_tokens": 7, "output_tokens": 3, "error": None}


def test_tool_calls_without_text_are_not_empty(core):
    calls = [{"id": "1", "type": "function", "function": {"name": "search", "arguments": "{}"}}]
    models = client(core, lambda r: httpx.Response(200, json=reply(None, tool_calls=calls)))
    result = asyncio.run(models.chat([], purpose="agent"))
    assert result.message["tool_calls"] == calls and result.text == ""


CALLS = [{"id": "1", "type": "function", "function": {"name": "search", "arguments": "{}"}}]


@pytest.mark.parametrize("message, thinking, truncated", [
    ({"content": "", "reasoning_content": " First\nsearch. ", "tool_calls": CALLS}, " First\nsearch. ", False),
    ({"content": "I will search.", "reasoning_content": "Search.", "tool_calls": CALLS}, "Search.", False),
    ({"content": "I will search.", "tool_calls": CALLS}, "I will search.", False),
    ({"content": "I will search.", "reasoning_content": " ", "tool_calls": CALLS}, "I will search.", False),
    ({"content": None, "reasoning_content": None, "tool_calls": CALLS}, None, False),
    ({"content": "An answer, not a note beside a tool call."}, None, False),
    ({"content": "", "reasoning_content": ["odd"], "tool_calls": CALLS}, None, False),
    ({"content": "", "reasoning_content": "想" * 20_000, "tool_calls": CALLS}, "想" * 20_000, False),
    ({"content": "", "reasoning_content": "想" * 20_001, "tool_calls": CALLS}, "想" * 20_000, True),
    ({"content": "", "reasoning_content": "key: test-key.", "tool_calls": CALLS}, "key: ***.", False),
    ({"content": "key: test-key.", "tool_calls": CALLS}, "key: ***.", False),
    # A key at the limit is hidden before the text is cut, so no part of it is left.
    ({"content": "", "reasoning_content": "x" * 19_996 + "test-key" + "yy", "tool_calls": CALLS},
     "x" * 19_996 + "***y", True),
    ({"content": "", "reasoning_content": "half \ud83d", "tool_calls": CALLS}, "half ?", False),
])
def test_thinking_is_recorded_and_changes_nothing_else(core, message, thinking, truncated):
    sent = []

    def handler(request):
        sent.append(request.content)
        return httpx.Response(200, text=json.dumps(reply(**message)))

    models = client(core, handler)
    with_thinking = asyncio.run(models.chat([], purpose="agent", record_thinking=True))
    without = asyncio.run(models.chat([], purpose="agent"))
    assert with_thinking == without and with_thinking.message == message
    assert sent[0] == sent[1]
    recorded, plain = called(core)
    assert (recorded.pop("thinking"), recorded.pop("thinking_truncated")) == (thinking, truncated)
    assert recorded.keys() == plain.keys()


def test_thinking_of_a_reply_that_fails_is_recorded_too(core):
    replies = [httpx.Response(503), httpx.Response(200, json=reply("", "length", reasoning_content="Too long"))]
    with pytest.raises(ModelEmpty):
        asyncio.run(client(core, lambda r: replies.pop(0)).chat([], purpose="agent", record_thinking=True))
    assert [(c["thinking"], c["thinking_truncated"]) for c in called(core)] == [(None, False), ("Too long", False)]


@pytest.mark.parametrize("body, error", [
    (reply(""), ModelEmpty),
    (reply("  \n"), ModelEmpty),
    (reply(None), ModelEmpty),
    (reply("", finish="length"), ModelEmpty),
    (reply(None, refusal="cannot help"), ModelRefused),
    (reply("partial", finish="content_filter"), ModelRefused),
])
def test_empty_and_refused_replies_raise_distinct_errors(core, body, error):
    with pytest.raises(error):
        asyncio.run(client(core, lambda r: httpx.Response(200, json=body)).chat([], purpose="p"))
    assert called(core)[0]["error"]


def test_cut_off_reply_is_marked(core):
    models = client(core, lambda r: httpx.Response(200, json=reply("part", finish="length")))
    assert asyncio.run(models.chat([], purpose="p")).truncated


def test_timeout_is_retried_a_limited_number_of_times(core):
    def handler(request):
        raise httpx.ReadTimeout("slow", request=request)

    with pytest.raises(ModelError, match="ReadTimeout"):
        asyncio.run(client(core, handler, max_retries=2).chat([], purpose="p"))
    assert len(called(core)) == 3
    assert all("ReadTimeout" in c["error"] for c in called(core))


def test_a_silent_server_times_out(core):
    async def main():
        async def silent(reader, writer):
            await reader.read()
            writer.close()

        server = await asyncio.start_server(silent, "127.0.0.1", 0)
        url = f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}/v1"
        models = ModelClient(replace(core.settings, base_url=url, timeout=0.1, max_retries=0), core.events)
        try:
            with pytest.raises(ModelError, match="Timeout"):
                await asyncio.wait_for(models.chat([], purpose="p"), 3)
        finally:
            await models.close()
            server.close()
    asyncio.run(main())


def test_server_error_recovers_on_retry(core):
    replies = [httpx.Response(503), httpx.Response(429), httpx.Response(200, json=reply())]
    assert asyncio.run(client(core, lambda r: replies.pop(0)).chat([], purpose="p")).text == "hello"


def test_client_error_is_not_retried_and_hides_the_key(core):
    models = client(core, lambda r: httpx.Response(401, text="bad key test-key"))
    with pytest.raises(ModelError) as error:
        asyncio.run(models.chat([], purpose="p"))
    assert len(called(core)) == 1
    assert "401" in str(error.value)
    assert "test-key" not in str(error.value) + json.dumps(called(core))


@pytest.mark.parametrize("response", [{"text": "<html>"}, {"json": {"choices": []}}, {"json": []}])
def test_malformed_reply_is_a_model_error(core, response):
    with pytest.raises(ModelError):
        asyncio.run(client(core, lambda r: httpx.Response(200, **response)).chat([], purpose="p"))
    assert called(core)[0]["error"]


@pytest.mark.parametrize("key, expected", [
    ("test-key", "LLM_BASE_URL is not set, so models are disabled."),
    ("", "LLM_BASE_URL is not set, so models are disabled. LLM_API_KEY is not set either; most services need it.")])
def test_a_missing_address_fails_without_a_request(core, key, expected):
    models = client(core, lambda r: pytest.fail("sent a request"), api_key=key, base_url="")
    with pytest.raises(ModelError) as error:
        asyncio.run(models.chat([], purpose="p"))
    assert str(error.value) == expected


@pytest.mark.parametrize("status", [401, 403])
def test_a_service_that_wants_a_key_names_the_missing_variable(core, status):
    def handler(request):
        return httpx.Response(status, text="who are you?")

    with pytest.raises(ModelError) as error:
        asyncio.run(client(core, handler, api_key="").chat([], purpose="p"))
    assert str(error.value) == f"HTTP {status}: who are you? (LLM_API_KEY is not set)"
    with pytest.raises(ModelError) as error:
        asyncio.run(client(core, handler).chat([], purpose="p"))
    assert "LLM_API_KEY" not in str(error.value)


def test_an_address_that_cannot_be_used_is_a_model_error(core):
    models = client(core, lambda r: pytest.fail("sent a request"), base_url="http://model.test:port/v1")
    with pytest.raises(ModelError, match="LLM_BASE_URL is not a valid address"):
        asyncio.run(models.chat([], purpose="p"))


def test_a_key_that_cannot_be_sent_is_not_shown(core, caplog):
    models = client(core, lambda r: pytest.fail("sent a request"), api_key="sécret-key")
    with pytest.raises(ModelError) as error:
        asyncio.run(models.chat([], purpose="p"))
    assert "cret-key" not in str(error.value) + json.dumps(called(core), ensure_ascii=False) + caplog.text


@pytest.mark.parametrize("key", ["test-key", ""])
def test_requests_as_a_real_server_receives_them(core, tmp_path, key):
    """Over a real connection: what httpx adds by itself is part of the request too."""
    requests = []
    vector, speech = {"data": [{"index": 0, "embedding": [1, 0]}]}, {"text": "hi", "segments": []}
    answers = {"/v1/chat/completions": reply(), "/v1/embeddings": vector, "/v1/audio/transcriptions": speech}

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            requests.append((self.path, self.headers, self.rfile.read(int(self.headers["Content-Length"]))))
            body = json.dumps(answers[self.path]).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    async def main(url):
        models = ModelClient(replace(core.settings, api_key=key, base_url=url), core.events)
        try:
            await models.chat([{"role": "user", "content": "hi"}], purpose="p", temperature=0)
            await models.embed(["hi"], purpose="p")
            await models.transcribe(audio, purpose="p")
        finally:
            await models.close()

    audio = tmp_path / "a.wav"
    audio.write_bytes(b"RIFF")
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        asyncio.run(main(f"http://127.0.0.1:{server.server_port}/v1/"))
        server.shutdown()

    chat, embed, speech = requests
    assert [path for path, *_ in requests] == list(answers)
    assert {headers["Authorization"] for _, headers, _ in requests} == {f"Bearer {key}" if key else None}
    assert json.loads(chat[2]) == {"model": core.settings.agent_model, "temperature": 0,
                                   "messages": [{"role": "user", "content": "hi"}]}
    assert json.loads(embed[2]) == {"model": core.settings.embed_model, "input": ["hi"]}
    assert speech[1]["Content-Type"].startswith("multipart/form-data")
    assert b"verbose_json" in speech[2] and b"RIFF" in speech[2]


def test_without_a_key_messages_stay_readable(core):
    models = client(core, lambda r: httpx.Response(400, text="bad input"), api_key="")
    with pytest.raises(ModelError) as error:
        asyncio.run(models.chat([], purpose="p"))
    assert str(error.value) == "HTTP 400: bad input"

    thought = reply("", reasoning_content="Search.", tool_calls=CALLS)
    models = client(core, lambda r: httpx.Response(200, json=thought), api_key="")
    asyncio.run(models.chat([], purpose="p", record_thinking=True))
    assert called(core)[-1]["thinking"] == "Search."


def test_vision_sends_images_and_uses_the_vision_model(core):
    seen = {}

    def handler(request):
        seen.update(json.loads(request.content))
        return httpx.Response(200, json=reply())

    models = client(core, handler, vision_model="eyes")
    asyncio.run(models.vision("look", [b"\x89PNG..", b"\xff\xd8.."], purpose="p"))
    text, png, jpeg = seen["messages"][0]["content"]
    assert seen["model"] == "eyes" and text["text"] == "look"
    assert png["image_url"]["url"].startswith("data:image/png;base64,")
    assert jpeg["image_url"]["url"].startswith("data:image/jpeg;base64,")


def test_embeddings_are_batched_and_keep_input_order(core):
    sizes = []

    def handler(request):
        texts = json.loads(request.content)["input"]
        sizes.append(len(texts))
        data = [{"index": i, "embedding": [float(t)]} for i, t in enumerate(texts)]
        return httpx.Response(200, json={"data": data[::-1], "usage": {"prompt_tokens": 1}})

    vectors = asyncio.run(client(core, handler).embed([str(i) for i in range(70)], purpose="p"))
    assert vectors == [[float(i)] for i in range(70)]
    assert sizes == [64, 6]


def test_missing_embedding_is_an_error(core):
    models = client(core, lambda r: httpx.Response(200, json={"data": [{"index": 0, "embedding": [1.0]}]}))
    with pytest.raises(ModelError, match="1 of 2"):
        asyncio.run(models.embed(["a", "b"], purpose="p"))


def test_transcription_returns_timed_segments(core, tmp_path):
    audio = tmp_path / "a.wav"
    audio.write_bytes(b"RIFF")
    body = {"text": "hi there", "segments": [{"start": 0.0, "end": 1.5, "text": " hi there"}]}
    models = client(core, lambda r: httpx.Response(200, json=body))
    result = asyncio.run(models.transcribe(audio, purpose="p"))
    assert result.text == "hi there" and result.segments == [(0.0, 1.5, "hi there")]
    silent = client(core, lambda r: httpx.Response(200, json={"text": ""}))
    with pytest.raises(ModelEmpty):
        asyncio.run(silent.transcribe(audio, purpose="p"))
