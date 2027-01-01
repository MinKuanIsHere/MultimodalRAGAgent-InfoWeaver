# Multimodal RAG Agent (InfoWeaver)

**English** · [繁體中文](README.zh-TW.md) · [Live demo](https://minkuanishere.github.io/MultimodalRAGAgent-InfoWeaver/)

Agentic multimodal RAG with traceable citations. It turns PDFs, Word files, images, video, audio and email into evidence, and an agent answers questions from that evidence.

[![An answer in the demo, with its citations and the cited page of the brand manual](tools/demo/screenshot.png)](https://minkuanishere.github.io/MultimodalRAGAgent-InfoWeaver/)

The [live demo](https://minkuanishere.github.io/MultimodalRAGAgent-InfoWeaver/) replays real recordings with the fictional files in [`examples/`](examples/README.md). It runs in the browser, calls no model and cannot answer new questions.

What it does:
- **Keeps the place of everything.** Each piece of evidence knows its page, time or region in the original file.
- **Looks at pictures.** The agent can open a page, an image or a video frame, and zoom in on a part of it.
- **Links related files.** It shows which files share a name, a picture, a number or a day, and the evidence for it.
- **Checks citations.** An answer can only cite evidence that the agent opened while answering that question.
- **Says when the files are not enough.** A question can end with "insufficient evidence" instead of a guess.
- **Shows every step.** The web page shows each search, read and view, with times and token counts.
- **Works with other agents.** Use the built-in agent, or connect your own over MCP.

This is a personal project, not a service.

## How it works

```mermaid
flowchart LR
  subgraph Offline["Offline: once for each file, when it is imported"]
    Files --> Parse --> Describe --> Split --> Index --> LinkFiles["Link files"]
  end
  LinkFiles --> Store[("SQLite: units, keyword index, vectors, links<br>Folders: pictures, original files")]
  subgraph Online["Online: for every question, with one agent: built-in, or Codex / Claude Code over MCP"]
    Question --> Agent --> Search --> Read --> View --> Submit --> CitedAnswer["Cited answer"]
    View -. "again if the evidence is not enough" .-> Search
  end
  Store --> Search & View
  Store -- "text and linked files" --> Read
```

- **Keyword search**: SQLite FTS5 with the trigram tokenizer, ranked by BM25. Words that are too short for trigrams, such as two-character Chinese words, are found by scanning the text.
- **Search by meaning**: cosine similarity with every stored vector, in NumPy. There is no approximate index.
- **Merging**: Reciprocal Rank Fusion with k = 60, over the best 50 candidates of each ranking. It returns 8 units by default. If embedding fails, search continues with keywords only, and the agent is told.
- **Links between files**: after an import, fixed rules compare the files and store what they share, for example the name of another file, a phone number, a picture or a day. No model is used. Every link is stored in SQLite with a reason and the evidence in both files, and a file has at most 8. The web page shows them next to each file and as a graph of the library. Links are not a sixth tool: `read` lists them, and the agent decides whether to open those files. It can cite them only after that.
- **Citation check**: `submit` only accepts units that `read` or `view` returned in this run. Otherwise it rejects the answer and gives the reason. This proves that the agent opened the source, not that the source supports the sentence.

Each question is answered by one agent, and every agent uses the same five tools. The built-in agent calls them directly and uses `AGENT_MODEL` (Kimi-K3 by default). Codex and Claude Code reach them over MCP, follow the [skill](#use-it-from-your-own-agent), and use the model set in that agent. [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) describes the data, the tools and the API.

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
| `LINKS` | `on` | `off` stops linking files, and agents no longer see related files |
| `ENV_FILE` | `~/.config/infoweaver-demo/.env` | The settings file. Without it you can start, browse and search by keyword, but not import files or ask questions |

To import a whole folder, start with `make up DATA_DIR=/path/to/folder`, then run `curl -X POST http://127.0.0.1:8080/api/ingest -H 'Content-Type: application/json' -d '{"path": ""}'`. A folder named `uploads` at the top of `DATA_DIR` is skipped, because that name is used for uploaded files.

Files are linked by themselves after an import. `make links` does it again by hand.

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

| Format | Files | Tools and models, and what each does | Evidence | Place |
|---|---|---|---|---|
| PDF | `.pdf` | **pypdfium2**: Takes out the text layer, bookmarks and form fields, and draws every page as a picture at about 150 DPI.<br>**NumPy**: Finds where charts, drawings and pictures are on the page.<br>**Pillow**: Saves the page pictures, and makes smaller copies for the vision model.<br>**Vision model: gemma-4-26B-A4B-it**: Reads scanned pages without usable text, and pages with fewer than 100 characters and something else on them (OCR). Describes the charts, drawings and pictures on other pages. | Text from the file or from OCR, and descriptions of graphics | Page and heading, and the region of graphics |
| Word | `.docx` | **python-docx**: Takes out headings, lists, tables, text boxes, headers, footers and embedded pictures.<br>**lxml**: Reads footnotes and endnotes.<br>**Pillow**: Opens the embedded pictures, and makes smaller copies for the vision model.<br>**Vision model: gemma-4-26B-A4B-it**: Describes the embedded pictures and writes down their text. | Text and tables from the file, and descriptions of pictures | Heading. A Word file does not store page numbers |
| Images | `.jpg` `.jpeg` `.png` | **Pillow**: Turns the picture upright and keeps it at full size. Makes a copy for the vision model with a long side of at most 1,600 pixels.<br>**Vision model: gemma-4-26B-A4B-it**: Writes down the visible text and a description. | A description with the visible text | The whole picture. The agent can zoom in on a region |
| Video | `.mp4` `.m4v` `.mov` `.mkv` `.webm` `.avi` | **ffmpeg**: Takes out 5 small frames per second to compare, the chosen frames at full size, and the sound.<br>**NumPy**: Chooses the frames to keep: when new content has settled on screen, and every 8 seconds in long moving shots. Drops repeated frames and keeps at most 120. Cuts the sound as for audio.<br>**Pillow**: Saves the chosen frames, and makes smaller copies for the vision model.<br>**Vision model: gemma-4-26B-A4B-it**: Writes down the visible text and a description of each kept frame.<br>**Speech model: Whisper-Large-V3-Turbo**: Turns the speech into a transcript with times. | Descriptions of frames, and a transcript | The time of the frame or of the speech |
| Audio | `.mp3` `.m4a` `.aac` `.wav` `.flac` `.ogg` `.opus` | **ffmpeg**: Converts the sound to mono at 16 kHz, and writes the parts for the speech model.<br>**NumPy**: Cuts at quiet moments into parts of at most 5 minutes, and leaves out silent parts.<br>**Speech model: Whisper-Large-V3-Turbo**: Turns the speech into a transcript with times. | A transcript in passages of about 45 seconds that end with a sentence where possible | Start and end time |
| Email | `.eml` | **Python standard library**: Takes out the headers and the body, and turns an HTML body into plain text. Lists attachments by name. Their contents are not indexed. | Text from the file | Subject |
| Calendar | `.ics` | **Own parser**: Turns each event or other entry into text with readable dates. | Text from the file | Title of the entry |
| Markdown | `.md` | **Own parser**: Splits at headings, and keeps tables and code blocks together. | Text and tables from the file | Heading |
| Plain text | `.txt` | **Own parser**: Splits at empty lines. Reads UTF-8 and UTF-16. | Text from the file | The order in the file. There are no pages or headings |

The same for every format:
- **Split**: Our own code makes evidence units of about 1,500 characters, never more than 4,000, and keeps the place of each.
- **Keyword index**: SQLite FTS5 indexes the text of every unit, for search by keyword.
- **Vectors**: The embedding model, bge-m3, turns every unit into a vector, for search by meaning.
- **Links**: Fixed rules in our own code compare the files after the import and store what they share. No model is used.

### Database

- **SQLite**: One file, `infoweaver.db`, in `STATE_DIR`. SQLite 3.46.1 comes with Python. There is no separate database server and no vector database.
- **Contents**: Files, evidence units with their places, the keyword index, vectors, links, the list of pictures, imports, questions with their answers, and every recorded step.
- **Keyword index**: An FTS5 table with the trigram tokenizer, in the same file.
- **Vectors**: One vector for each unit that can be searched, stored as 32-bit floats in a table of the same file. A search reads them and compares them with NumPy.
- **Links**: A table with the type, the reason, the strength, and the evidence unit in both files. It is filled after the imports, and `read` returns the links of a file from it.
- **Pictures**: PDF pages, images and video frames are files in the `assets` folder of `STATE_DIR`. The database keeps where they are and which place they show.
- **Original files**: They stay in `DATA_DIR`, which is read-only. Uploads are in the `uploads` folder of `STATE_DIR`. They are never changed.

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
| `read` | Returns the full text of a unit, and its neighbours within 12,000 characters. Also lists the files linked to this one, with the reasons. The agent decides whether to open them, and has to open one before it can cite it. |
| `view` | Returns the picture, or one region of it, with a long side of at most 2,000 pixels. |
| `submit` | Ends the run with the answer. Every citation is checked first. |

A run has 30 calls for search, read and view together, and 5 calls for submit. The built-in agent stops after 20 minutes.

In the result of `read`, the linked files are called `related`.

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

`skills/infoweaver/` is an agent skill. Codex CLI and Claude Code use the same one. The skill only explains how to answer. The files and the evidence stay in the platform, and the agent gets them over MCP. So the skill alone cannot answer anything: **the platform must be running** (`make up`).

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
Hermes is not supported yet, see the table below. These commands are for trying it. Load the skill before you ask, and turn off the setting that loads tools only when they are needed. The project must be a git repository, and you must trust it before its skills load.
```bash
mkdir -p .agents/skills && cp -r "$REPO/skills/infoweaver" .agents/skills/   # install the skill
hermes skills trust                                                          # trust the project, changes ~/.hermes
hermes mcp add infoweaver --url http://127.0.0.1:8080/mcp                    # connect, changes ~/.hermes
hermes skills list && hermes mcp test infoweaver                             # check
hermes mcp remove infoweaver && hermes skills untrust                        # remove
rm -r .agents/skills/infoweaver
```

### What has been tested

Codex CLI and Claude Code have been tested from setup to answer. Hermes CLI is not supported.

| | Install, check and remove | Answer a question |
|---|---|---|
| Codex CLI 0.171.0 | Tested | Tested |
| Claude Code 2.1.358 | Tested | Tested |
| Hermes CLI 0.20.5 | Works only with the skill loaded in advance and deferred tool loading turned off | Not supported. With `gemma-4-26B` it completed the steps, but the answers were not reliable |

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
- Links between files come from fixed rules, such as a file name in a text, a shared phone number, the same picture or the same day. They can miss a connection, and a true link does not have to help with a question. There is no ontology and no knowledge graph. We have not shown that links make answers more often correct.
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
infoweaver/offline/   parsers, evidence units, index, links between files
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
