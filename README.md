# Multimodal RAG Agent (InfoWeaver)

**English** · [繁體中文](README.zh-TW.md) · [Live demo](https://minkuanishere.github.io/MultimodalRAGAgent-InfoWeaver/)

Agentic multimodal RAG with traceable citations. It turns PDFs, Word files, images, video, audio and email into evidence, and an agent answers questions from that evidence.

[![An answer in the demo, with its citations and the cited page of the brand manual](tools/demo/screenshot.png)](https://minkuanishere.github.io/MultimodalRAGAgent-InfoWeaver/)

The [live demo](https://minkuanishere.github.io/MultimodalRAGAgent-InfoWeaver/) replays real recordings with the fictional files in [`examples/`](examples/README.md). It runs in the browser, calls no model and cannot answer new questions.

What it does:
- **Keeps the place of everything.** Each piece of evidence knows its page, time or region in the original file.
- **Looks at pictures.** The agent can open a page, an image or a video frame, and zoom in on a part of it.
- **Checks citations.** An answer can only cite evidence that the agent opened while answering that question.
- **Says when the files are not enough.** A question can end with "insufficient evidence" instead of a guess.
- **Shows every step.** The web page shows each search, read and view, with times and token counts.
- **Works with other agents.** Use the built-in agent, or connect your own over MCP.

This is a personal project, not a service.

## How it works

```mermaid
flowchart LR
  subgraph Offline["Offline: once for each file, when it is imported"]
    Files --> Parse --> Describe --> Split --> Index
  end
  Index --> Store[("SQLite, pictures, original files")]
  subgraph Online["Online: for every question"]
    Question --> Search --> Read --> View --> Submit --> CitedAnswer["Cited answer"]
    View -. "again if the evidence is not enough" .-> Search
  end
  Store --> Search & Read & View
```

- **Keyword search**: SQLite FTS5 with the trigram tokenizer, ranked by BM25. Words that are too short for trigrams, such as two-character Chinese words, are found by scanning the text.
- **Search by meaning**: cosine similarity with every stored vector, in NumPy. There is no approximate index.
- **Merging**: Reciprocal Rank Fusion with k = 60, over the best 50 candidates of each ranking. It returns 8 units by default. If embedding fails, search continues with keywords only, and the agent is told.
- **Citation check**: `submit` only accepts units that `read` or `view` returned in this run. Otherwise it rejects the answer and gives the reason. This proves that the agent opened the source, not that the source supports the sentence.

The built-in agent calls the tools directly. Other agents reach the same tools over MCP. [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) describes the data, the tools and the API.

## Quick start

You need Docker with Docker Compose, `make`, and a model service with an OpenAI-compatible API.

**1. Get the code and make a settings file.** It stays outside the repository.

```bash
git clone https://github.com/MinKuanIsHere/MultimodalRAGAgent-InfoWeaver.git
cd MultimodalRAGAgent-InfoWeaver
mkdir -p ~/.config/infoweaver-demo
cp -n settings.example ~/.config/infoweaver-demo/.env   # -n keeps a file that is already there
chmod 600 ~/.config/infoweaver-demo/.env
```

Open `~/.config/infoweaver-demo/.env` and fill in the address, the key and the model names of your service. See [Model service](#model-service).

**2. Start the platform.**

```bash
make up
make health   # "models": true means that the address of a model service is set
```

**3. Import the example files.** Open <http://127.0.0.1:8080>, go to **Sources** and drop the 11 files from `examples/files/` on the page. Or send them from the command line:

```bash
for file in examples/files/*; do
  curl -fsS -T "$file" "http://127.0.0.1:8080/api/uploads/$(basename "$file")" && echo
done
```

Wait until every file is **Ready**. This makes about 30 model calls.

**4. Ask a question.** Select **New question** and try:

> For the Warm Walks launch: how many Ember Flasks should we bring, where does it take place, and at what time does setup start?

The plan, an email and a calendar entry do not agree, so the agent has to compare them. The right answer is 160 flasks, the Old Boathouse and 07:30. Select a citation to open its source. [`examples/README.md`](examples/README.md) has three more questions.

`make down` stops the platform and keeps the data in `state/`.

### Commands and settings

```bash
make up       # start, or apply changed settings
make restart  # the code is mounted, so this is enough after a code change
make seed     # switch to small made-up sample data; `make up` switches back
make test     # Python tests, without network; for example ARGS="-k search"
make logs
make down
```

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8080` | Platforms on different ports can run at the same time. Use the same `PORT` in every command |
| `DATA_DIR` | `~/.local/share/infoweaver-demo/data` | A folder with original files, mounted read-only |
| `STATE_DIR` | `state/<PORT>` | The database, generated files and uploads. Two platforms cannot share it |
| `MAX_UPLOAD_MB` | `300` | Largest file that can be uploaded |
| `ENV_FILE` | `~/.config/infoweaver-demo/.env` | The settings file. Without it you can start, browse and search by keyword, but not import files or ask questions |

To import a whole folder, start with `make up DATA_DIR=/path/to/folder`, then run `curl -X POST http://127.0.0.1:8080/api/ingest -H 'Content-Type: application/json' -d '{"path": ""}'`. A folder named `uploads` at the top of `DATA_DIR` is skipped, because that name is used for uploaded files.

### Model service

All four models use the same address and key. `make up` reads the settings again, `make restart` does not.

| Variable | Used for | API it needs |
|---|---|---|
| `LLM_BASE_URL` | Address of the service, up to `/v1`. Required, no default | |
| `LLM_API_KEY` | Key. Leave it empty if the service needs none | |
| `AGENT_MODEL` | Answers questions | Chat completions with tool calling and image input |
| `VISION_MODEL` | Reads pages, pictures and video frames during import | Chat completions with image input and a JSON schema |
| `EMBED_MODEL` | Search by meaning | Embeddings |
| `ASR_MODEL` | Turns speech into text | Audio transcriptions with `verbose_json` |
| `MODEL_TIMEOUT` | Seconds to wait for one reply, 180 by default. Raise it for a slow local model | |

The platform runs in a container, so `localhost` is not your computer. For a model service on your own computer, use `http://host.docker.internal:<port>/v1`. That service must accept connections from containers, so it cannot listen only on `127.0.0.1`.

## Methods

The **Methods** page of the platform shows the same facts step by step. A test compares the page, this README and the code.

### File formats

| Format | Files | How it is read | Uses |
|---|---|---|---|
| PDF | `.pdf` | Takes the text layer with its headings, bookmarks and form fields. Makes a picture of every page at 150 DPI. Scanned pages, and pages with fewer than 100 characters and something else on them, are read by the vision model (OCR). Pages with charts, drawings or pictures also get a description of them. | pypdfium2, Vision model |
| Word | `.docx` | Takes headings, lists, tables, text boxes, headers, footers and notes. Embedded pictures are described by the vision model. A Word file does not store page numbers, so the place is the heading. | python-docx, lxml, Vision model |
| Images | `.jpg` `.jpeg` `.png` | Keeps the picture at full size. The model gets a copy with a long side of at most 1,600 pixels. The vision model writes the visible text and a description. | Pillow, Vision model |
| Video | `.mp4` `.m4v` `.mov` `.mkv` `.webm` `.avi` | Looks at 5 small frames per second and keeps a frame when new content has settled on screen. Long moving shots give a frame every 8 seconds. Repeated frames are dropped. A video keeps at most 120 frames. Each kept frame is taken again at full size and described by the vision model. The sound track is transcribed in the same way as audio. | ffmpeg, NumPy, Pillow, Vision model, Speech model |
| Audio | `.mp3` `.m4a` `.aac` `.wav` `.flac` `.ogg` `.opus` | Converts to mono at 16 kHz and cuts at quiet moments into parts of at most 5 minutes. Silent parts are skipped. The speech model returns text with times. A unit covers about 45 seconds and ends with a sentence. | ffmpeg, NumPy, Speech model |
| Email | `.eml` | Takes the headers and the body. An HTML body becomes plain text. Attachments are listed by name. Their contents are not indexed. | Python standard library |
| Calendar | `.ics` | Each event or other entry becomes its own text, with readable dates and the title as heading. | Own parser |
| Markdown | `.md` | Splits at headings. Tables and code blocks stay together. | Own parser |
| Plain text | `.txt` | Splits at empty lines. Reads UTF-8 and UTF-16. | Own parser |

### Models

These are the defaults. Each can be changed with its environment variable. To change the embedding model, start with a new `STATE_DIR` and import the files again. **Other models can give different results. The test results below apply only to the models listed here.** The licenses are those of the open weights.

| Role | Default model | Used for | API it needs | Variable | License |
|---|---|---|---|---|---|
| Agent (LLM) | Kimi-K3 | The built-in agent: decides what to search, read and view, then writes the answer. | Chat completions with tool calling and image input | `AGENT_MODEL` | Kimi K3 License |
| Vision (VLM) | gemma-4-26B-A4B-it | OCR and descriptions of pages, pictures and video frames. At most 8 calls at the same time. | Chat completions with image input and a JSON schema | `VISION_MODEL` | Apache-2.0 |
| Embedding | bge-m3 | Vectors for evidence units and for search queries. | Embeddings | `EMBED_MODEL` | MIT |
| Speech (ASR) | Whisper-Large-V3-Turbo | Transcripts with times for audio and video. | Audio transcriptions with segment times | `ASR_MODEL` | MIT |

`gpt-oss-120b` (Apache-2.0) scores answers in our evaluation. It is **used only for evaluation and is not part of the product**.

### Five tools

| Tool | What it does |
|---|---|
| `start` | Begins a run for one question. Returns its id and the call limits. The built-in agent does not need it, because the platform starts the run. |
| `search` | Finds units by keyword and by meaning. Returns excerpts, not evidence that can be cited. |
| `read` | Returns the full text of a unit, and its neighbours within 12,000 characters. |
| `view` | Returns the picture, or one region of it, with a long side of at most 2,000 pixels. |
| `submit` | Ends the run with the answer. Every citation is checked first. |

A run has 30 calls for search, read and view together, and 5 calls for submit. The built-in agent stops after 20 minutes.

### Software

| Package | Version | License | Used for |
|---|---|---|---|
| Python | 3.12 | PSF-2.0 | Runs the service. Also reads email and HTML. |
| FastAPI | 0.170.4 | MIT | HTTP API, uploads and live events. |
| Starlette | 1.11.2 (from FastAPI) | BSD-3-Clause | The web layer below FastAPI. |
| Uvicorn | 0.58.0 | BSD-3-Clause | Web server. |
| HTTPX | 0.29.0 | BSD-3-Clause | Calls the model service. |
| Pydantic | 2.14.4 | MIT | Checks tool arguments and API data. |
| NumPy | 2.6.0 | BSD-3-Clause and others | Vector search, and choosing video frames and audio cuts. |
| pypdfium2 | 5.16.1 | BSD-3-Clause, Apache-2.0 | Text and page pictures of PDF files, with PDFium. |
| Pillow | 13.0.0 | MIT-CMU | Opens, turns, crops and resizes pictures. |
| python-docx | 1.2.0 | MIT | Reads Word files. |
| lxml | 6.2.1 (from python-docx) | BSD-3-Clause | Reads the notes of Word files. |
| mcp | 2.4.1 | MIT | The MCP server. |
| SQLite | 3.46.1 (from Python) | Public domain | Database and keyword index (FTS5). |
| ffmpeg | 7.1.6 (from Debian) | GPL (Debian build) | Decodes video and audio. Runs as a separate program. |

Versions marked "from" are not fixed by this project. They are the versions seen in the container when this was written.

## Use it from your own agent

`skills/infoweaver/` is an agent skill. Codex CLI, Claude Code and Hermes CLI use the same one. The skill only explains how to answer. The files and the evidence stay in the platform, and the agent gets them over MCP. So the skill alone cannot answer anything: **the platform must be running** (`make up`).

Run these commands in your own project folder. `REPO` is the path of this repository. Change the address if your platform does not use port 8080.

### Codex CLI
```bash
mkdir -p .agents/skills && cp -r "$REPO/skills/infoweaver" .agents/skills/   # install the skill
codex mcp add infoweaver --url http://127.0.0.1:8080/mcp                     # connect, changes ~/.codex
codex debug prompt-input "hello" | grep -c infoweaver/SKILL.md               # check the skill: not 0
codex mcp list                                                               # check the MCP setting
rm -r .agents/skills/infoweaver && codex mcp remove infoweaver               # remove
```
`codex exec` cannot ask for approval while it runs, so it refuses MCP tools by default. To ask with `codex exec`, first decide whether to approve the tools of this platform in advance. Then add `-c 'mcp_servers.infoweaver.default_tools_approval_mode="approve"'`.

### Claude Code
```bash
mkdir -p .claude/skills && cp -r "$REPO/skills/infoweaver" .claude/skills/   # install the skill
claude mcp add --transport http infoweaver http://127.0.0.1:8080/mcp         # connect, for this project only
claude mcp list                                                              # check MCP: Connected
rm -r .claude/skills/infoweaver && claude mcp remove infoweaver              # remove
```
Type `/` in Claude Code. The skill is loaded if `infoweaver` is in the list.

### Hermes CLI
The project must be a git repository, and you must trust it before its skills load.
```bash
mkdir -p .agents/skills && cp -r "$REPO/skills/infoweaver" .agents/skills/   # install the skill
hermes skills trust                                                          # trust the project, changes ~/.hermes
hermes mcp add infoweaver --url http://127.0.0.1:8080/mcp                    # connect, changes ~/.hermes
hermes skills list && hermes mcp test infoweaver                             # check
hermes mcp remove infoweaver && hermes skills untrust                        # remove
rm -r .agents/skills/infoweaver
```

### What has been tested

Only Codex CLI has been tested from setup to answer.

| | Install, check and remove | Answer a question |
|---|---|---|
| Codex CLI 0.171.0 | Tested | Tested |
| Claude Code 2.1.358 | MCP commands tested, loading the skill not yet | Not yet. The commands for `AGENT=claude` follow the official documentation and have never been run |
| Hermes CLI 0.20.5 | Not yet. The commands come from the official documentation | Not yet, and there is no automatic check, because it would have to change `~/.hermes` |

Runs by Claude Code appear as `other` on the platform. Hermes may pass pictures to the model as file paths only, so the model may not see them.

### Check it yourself
```bash
make verify-skill                       # no model needed: starts sample data, compares SKILL.md with MCP, and goes from start to submit once
make verify-skill-agent AGENT=codex     # a real CLI answers one question and uses its own quota
```
`verify-skill` uses port 8190 and rebuilds the sample data there each time. Run it before `verify-skill-agent`, which installs the skill in a temporary folder, leaves the global settings of the agent alone and approves the five tools in advance. It fails if the agent did not read SKILL.md, if the run or its citations are not right, or if the final answer differs from the submitted one.

- Your own question: `make verify-skill-agent URL=http://127.0.0.1:8080 QUESTION="..."`. Add `EXPECT=insufficient` if the files should not have the answer.
- Only show the command: add `ARGS=--show-command`.

## Latest test results

| Set | Correct | Runs |
|---|---|---|
| Brand-guideline check across a PDF manual, a video and an image | 1 of 1 | 2 of 3 |
| Development questions | 7 of 10 | 21 of 30 |
| Held-out questions | 9 of 15 | 26 of 45 |
| Picture controls (spacing that does and does not comply) | 4 of 4 | 8 of 8 |
| Fictional sample questions in this repo | 4 of 4 | 12 of 12 |

Each row is the most recent test of that set.

- Each question was asked three times, and each picture control twice. A question counts as correct when more than half of its runs are correct. `gpt-oss-120b` compared the answers with reference answers.
- The first three sets use a subset of [HippoCamp](https://github.com/synvo-ai/HippoCamp) with 114 files. We made the picture controls and the fictional questions ourselves.
- In one full round of the brand-guideline check, the development questions and the picture controls, all 157 citations pointed to units that the agent had opened in that run. In one full round of the fictional questions, all 32 did.
- These are few questions. They do not show how accurate the answers are in general. Nothing was compared with other systems.

[`eval/README.md`](eval/README.md) explains how the measurements work.

## Limits

**Answers and files**
- No links between files are stored, and there is no ontology and no knowledge graph. The agent searches several times and combines what it finds, so it can miss a connection that it does not search for.
- There is no reranking model.
- Descriptions, OCR and transcripts are written by models and can be wrong. The original picture stays available, so the agent can look for itself.
- A video is known by its kept frames and its speech. Something that shows only briefly can be missed.
- Attachments of an email are not opened. Other file types, such as spreadsheets and slides, are not supported.
- The citation check proves only that the agent opened the source. Read the source before you rely on an answer.

**Model services**
- Everything, including speech recognition, has been fully tested with only one OpenAI-compatible service.
- These may not work: models that accept only `max_completion_tokens` or do not accept `temperature`, services without strict JSON schema output, services that do not accept 64 texts in one embedding request, and services that reject extra fields in chat messages.

## Privacy

- **The model service gets your content.** Text, page pictures, video frames, audio and questions are sent to the service that you configure.
- **There is no login.** The platform listens only on `127.0.0.1`. Everyone who can reach it can read all files and answers, so do not put it on the internet.
- The original files, the evidence and the recorded steps stay on your computer, in `DATA_DIR` and `STATE_DIR`.

## Repository

```
infoweaver/core/      settings, data model, SQLite, events, model client
infoweaver/offline/   parsers, evidence units, index
infoweaver/online/    the five tools, the built-in agent, the MCP server
infoweaver/api/       HTTP API, import queue, sample data
infoweaver/web/       the web page, without a build step
skills/infoweaver/    the agent skill
examples/             fictional files and questions
eval/                 measurements through the HTTP API
tools/demo/           makes the demo page from recordings
docs/                 the demo page for GitHub Pages, and the architecture
tests/                tests for Python and the web page
```

To run the web tests you need Node.js, ffmpeg and a Chromium for Playwright: `cd tests/web && npm ci && npm test`. Some comments and the notes in `infoweaver/web/` and `tools/demo/` are in Traditional Chinese.

## Data, citation and license

The code and the files in `examples/` are under the [MIT license](LICENSE).

**Example files.** Tillowen, its products and its people are made up. We made every file ourselves. Third-party material in this repository:

| Material | Where | License |
|---|---|---|
| Fonts Outfit, Inter and Fraunces | Parts are embedded in `examples/files/brand-manual.pdf`. Outfit and Inter are also drawn in the example pictures and the film. The demo page contains these files | SIL Open Font License 1.1 |
| Voices made with CMU Flite (`slt`, `rms`) | Only the spoken sound, in `message-from-tobias.mp3` and `warm-walks-ad.mp4`. The demo page contains these files | Flite's BSD-like license, Carnegie Mellon University |

The software above is installed when the container is built and is not part of this repository.

**Evaluation data.** The questions and files of the first three test sets come from HippoCamp, under the HippoCamp Research License v1.0. That license does not allow sharing the original files, so they are not here. Only total scores are shown.

```bibtex
@misc{yang2026hippocampbenchmarkingcontextualagents,
      title={HippoCamp: Benchmarking Contextual Agents on Personal Computers},
      author={Zhe Yang and Shulin Tian and Kairui Hu and Shuai Liu and Hoang-Nhat Nguyen and Yichi Zhang and Zujin Guo and Mengying Yu and Zinan Zhang and Jingkang Yang and Chen Change Loy and Ziwei Liu},
      year={2026},
      eprint={2604.01221},
      archivePrefix={arXiv},
      primaryClass={cs.AI},
      url={https://arxiv.org/abs/2604.01221},
}
```
