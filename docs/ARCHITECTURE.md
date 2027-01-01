# Architecture

This document is the interface between the parts of InfoWeaver: the data, the events, the tools and the API. Change it before you change the code.

## Principles

1. Evidence first, answers second. Everything can be traced to a page, a time or a region of the original file.
2. The tools exist once. The platform, the built-in agent and the MCP server share them.
3. No special cases. Code and prompts contain no rules for a question, a file name, a brand or a data set, and no keyword lists that guess the kind of question.
4. Failures are visible. Parsing errors, refused model calls and cut-off content are recorded and never count as success.
5. Keep it small. Nothing is added as a dependency if the standard library or SQLite can do it.

## Runtime

One container with one Python 3.12 service (FastAPI and uvicorn) and ffmpeg. Imports run in a queue inside the same process. All models are called through one OpenAI-compatible API that the user configures. The agent, vision, embedding and speech models share its address and key.

- The default address is `http://127.0.0.1:8080`. Only this computer can reach it.
- `make` sets `PORT`, `DATA_DIR` (original files, mounted read-only at `/data`) and `STATE_DIR` (SQLite and generated files, mounted at `/state`). The Compose project name contains the folder and the port, so several copies can run at the same time.
- `make` passes the settings file to the container with `--env-file`. `settings.example` lists the variables. Without `LLM_BASE_URL` the models are disabled. The key is never written to logs, events or API replies.

```
infoweaver/core/      settings, data model, SQLite, events, model client
infoweaver/api/       FastAPI routes, import queue
infoweaver/offline/   parsers, evidence units, index
infoweaver/online/    tools, built-in agent, MCP server
infoweaver/web/       static HTML, CSS and JavaScript, without a build step
```

`offline/interface.py` and `online/interface.py` define what the rest of the code may use. `provider.py` in the same folder connects the implementation.

## Data model

**source**, a file: `id`, `path` (relative to `/data`), `media_type`, `sha256`, `size`, `status` (`queued`, `parsing`, `indexed`, `partial`, `failed`), `error`, `parser`, `units` (how many can be used now)

**unit**, a piece of evidence: `id`, `source_id`, `seq`, `kind` (`text`, `table`, `image`, `page`, `frame`, `transcript`), `text`, `locator`, `asset_id` (may be empty), `origin` (`extracted`, `ocr`, `vlm`, `asr`)

**locator**, the place of a unit: `page`, `t_start` and `t_end` (seconds), `region` (`[x, y, w, h]` in pixels), `heading`. Fields without a value are left out.

**asset**, a picture that can be viewed: `id`, `source_id`, `kind` (`image`, `page`, `frame`), `path` (relative to `/state`), `width`, `height`, `locator`

**job**, one import: `id`, `created_at`, `status` (`queued`, `running`, `finished`, `failed`), `total`, `done`, `failed`. `done` counts only files that can be used, and `done + failed = total`.

**run**, one question: `id`, `question`, `agent` (`builtin`, `codex`, `hermes`, `other`), `status` (`running`, `answered`, `insufficient`, `failed`), `answer`, `citations` (unit ids), `started_at`, `finished_at`, `usage`

**event**: `seq`, `stream` (`job:<id>` or `run:<id>`), `ts`, `type`, `payload`

- Ids use lower-case letters and digits. A unit id is `<source_id>-<seq>`. When a file is imported again, unchanged content keeps its id.
- The `seq` of an event is an identifier, not an order. Show events in the order in which the API returns them.
- The `text` of a unit has at most 4,000 characters.
- Every PDF page has a `page` asset, and the units of the page point to it. So the agent can see the layout and the drawings.
- If a new import of a file fails, the units of the last good import stay, and the source shows `failed`.
- After a restart, jobs and runs that were still `running` are marked `failed`.

## Events

| Type | Payload |
|---|---|
| `job.started`, `job.finished` | the job |
| `source.started` | `source_id`, `path` |
| `source.stage` | `source_id`, `stage` (`parse`, `describe`, `index`), `ms`, `detail` |
| `source.finished` | `source_id`, `status`, `units`, `assets`, `error`, and optionally `cached` (results taken from the cache) |
| `run.started`, `run.finished` | the run |
| `tool.called` | `call_id`, `tool`, `args` |
| `tool.returned` | `call_id`, `tool`, `ms`, `summary`, `unit_ids`, `asset_ids`, `error` |
| `model.called` | `purpose`, `model`, `ms`, `input_tokens`, `output_tokens`, `error`. The built-in agent adds `thinking` and `thinking_truncated`. Imports add `source_id` |

`thinking` is the reasoning text that the model returned, or the text beside its tool calls if there is none, or `null`. It is recorded as it is, up to 20,000 characters. If it is longer, `thinking_truncated` is true. Recording it does not change what is sent to the model.

## Tools

Every call needs a `run_id` and is recorded as events.

| Tool | Arguments | Returns |
|---|---|---|
| `start` | `question`, `agent` | `run_id` and the limits |
| `search` | `query`, `limit` (8 by default), `kinds`, `source_id` | units with id, kind, source, locator, excerpt, and whether there is a picture |
| `read` | `unit_id`, optionally `before` and `after` | the full text and the units around it. If it is too long, `truncated` is set and the result says how to continue |
| `view` | `asset_id` or `unit_id`, optionally `region` | the picture, the size of the original and the coordinates of the region |
| `submit` | `answer`, `citations`, `status` (`answered`, `insufficient`) | accepted, or the citations that were rejected, so that the agent can correct them |

- `submit` accepts only units that `read` or `view` returned in this run. A unit that appeared only in a search result does not count.
- `view` returns the whole picture by default. A `region` is in pixels of the original picture. `scale` is the number of pixels sent divided by the original pixels.
- The tools show pictures. They do not measure or judge.
- A result can have a `notice`, for example when search is degraded or few calls are left.
- `search`, `read` and `view` share one limit. `submit` has its own, so an agent can still answer when its searches are used up.

## API

```
GET  /api/health
GET  /api/sources                 GET /api/sources/{id}
GET  /api/sources/{id}/units      GET /api/sources/{id}/markdown
GET  /api/sources/{id}/raw        GET /api/assets/{id}
POST /api/ingest  {"path": ""}
PUT  /api/uploads/{filename}      the body is the file. It is stored and queued for import
GET  /api/jobs                    GET /api/jobs/{id}
POST /api/runs    {"question"}    asks the built-in agent
GET  /api/runs                    GET /api/runs/{id}
GET  /api/runs/{id}/export        everything needed to replay a run
GET  /api/events?stream=run:<id>  server-sent events, supports Last-Event-ID
POST /api/tools/{start|search|read|view|submit}
     /mcp                         MCP over streamable HTTP, with the same tools
```

- Lists are plain JSON arrays. `/api/jobs` starts with the newest. `POST /api/ingest` and `POST /api/runs` return 202 and the new object.
- Server-sent events have no `event:` field. `data` is the complete event.
- An export is `{run, events, units, sources, assets}`. Its pictures are embedded as `data_url`.
- `raw` and `assets` return only files that are in the database. They do not accept paths.

### Uploads

- Files are stored in `/state/uploads/`, never in `/data`. The `path` of the source is `uploads/<file name>`.
- An existing file is never overwritten. A file with the same name and other content gets a new name. The same name and content import the existing file again.
- An unsupported format returns 415. A file over the limit returns 413. `MAX_UPLOAD_MB` sets the limit, 300 MB by default.
- `GET /api/health` has `upload`: `{"max_bytes", "suffixes"}`, or `null` when files cannot be imported.
- `POST /api/ingest` with an empty path imports `/data` only, not the uploaded files.

### Import record of a file

Each source has `import`, the last finished import, or `null`:
`{job_id, status, started_at, finished_at, ms, stages: {parse, describe, index}, model_calls, failed_calls, cached, input_tokens, output_tokens, unreported_calls}`

- Unknown numbers are `null`. 0 means really zero.
- `model_calls` includes repeated calls. `unreported_calls` are calls without a usage report. The token totals do not include them.
- Stages can overlap, so their sum can be larger than `ms`.

## Search

Keyword search uses SQLite FTS5 with trigrams, so Chinese text can be found too. Vector search compares the query with every vector in SQLite. Reciprocal rank fusion merges the two rankings.

## Agents

- **Built-in agent**: a plain loop of tool calls with `AGENT_MODEL`. It calls the tools directly.
- **Other agents**: connect over MCP to the same service. The web page shows their steps while they work.
- Every run has a limit for tool calls.

The text of the web page, the tool summaries and the error messages are in English. Answers use the language of the question.

## Demo page

`tools/demo/` puts recorded runs and the code of `infoweaver/web/` into one HTML file that works without a network.
