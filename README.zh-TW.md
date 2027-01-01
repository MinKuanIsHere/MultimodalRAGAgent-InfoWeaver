# Multimodal RAG Agent (InfoWeaver)

[English](README.md) · **繁體中文** · [線上 Demo](https://minkuanishere.github.io/MultimodalRAGAgent-InfoWeaver/)

引用可以追溯的 agentic multimodal RAG。先把 PDF、Word、圖片、影片、聲音與 email 整理成證據，再由 agent 依據這些證據回答問題。

[![Demo 中的一個回答，包含引用與被引用的品牌手冊頁面](tools/demo/screenshot.png)](https://minkuanishere.github.io/MultimodalRAGAgent-InfoWeaver/)

[線上 Demo](https://minkuanishere.github.io/MultimodalRAGAgent-InfoWeaver/) 重播真實的紀錄，使用 [`examples/`](examples/README.md) 的虛構檔案。它只在瀏覽器中執行，不呼叫模型，也不能回答新的問題。

它能做什麼：
- **保留所有內容的位置**：每一筆證據都知道自己在原始檔案的頁碼、時間或區域。
- **實際查看畫面**：agent 可以打開頁面、圖片或影片畫面，並放大其中一部分。
- **檢查引用**：答案只能引用 agent 在這次問答中打開過的證據。
- **檔案不足時會說明**：問答可以用「證據不足」結束，不必猜測。
- **顯示每一步**：網頁列出每次搜尋、閱讀與查看，以及時間和 token 數量。
- **可以搭配其他 agent**：使用內建的 agent，或讓自己的 agent 透過 MCP 連線。

這是個人專案，不是對外提供的服務。

## 運作方式

```mermaid
flowchart LR
  subgraph Offline["Offline：每個檔案匯入時執行一次"]
    Files --> Parse --> Describe --> Split --> Index
  end
  Index --> Store[("SQLite、畫面檔案、原始檔案")]
  subgraph Online["Online：每個問題執行一次"]
    Question --> Search --> Read --> View --> Submit --> CitedAnswer["Cited answer"]
    View -. "證據不足時再次搜尋" .-> Search
  end
  Store --> Search & Read & View
```

- **關鍵字搜尋**：SQLite FTS5（trigram），以 BM25 排序。兩個字的中文詞等太短的詞，改為掃描文字。
- **語意搜尋**：以 NumPy 計算和所有向量的 cosine similarity，沒有近似索引。
- **合併**：Reciprocal Rank Fusion，k = 60，兩種排名各取 50 個候選，預設回傳 8 個。embedding 失敗時只用關鍵字，並告知 agent。
- **引用檢查**：`submit` 只接受這次問答由 `read` 或 `view` 回傳過的單元，否則退回並說明原因。它能證明 agent 開過來源，不能證明來源支持那句話。

內建的 agent 直接呼叫工具，其他 agent 透過 MCP 使用相同的工具。資料、工具與 API 的說明在 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)（英文）。

## 快速開始

需要 Docker 與 Docker Compose、`make`，以及提供 OpenAI-compatible API 的模型服務。

**1. 取得程式，並建立設定檔**。設定檔放在 repo 外面。

```bash
git clone https://github.com/MinKuanIsHere/MultimodalRAGAgent-InfoWeaver.git
cd MultimodalRAGAgent-InfoWeaver
mkdir -p ~/.config/infoweaver-demo
cp -n settings.example ~/.config/infoweaver-demo/.env   # -n：不覆蓋已有的檔案
chmod 600 ~/.config/infoweaver-demo/.env
```

打開 `~/.config/infoweaver-demo/.env`，填入服務的網址、金鑰與模型名稱，見[模型服務](#模型服務)。

**2. 啟動平台**。

```bash
make up
make health   # "models": true 表示已經設定模型服務的網址
```

**3. 匯入範例檔案**。打開 <http://127.0.0.1:8080>，進入 **Sources**，把 `examples/files/` 的 11 個檔案拖曳到頁面上。也可以用指令上傳：

```bash
for file in examples/files/*; do
  curl -fsS -T "$file" "http://127.0.0.1:8080/api/uploads/$(basename "$file")" && echo
done
```

等所有檔案都顯示 **Ready**。這會呼叫模型約 30 次。

**4. 提問**。選擇 **New question**，試試這個問題：

> For the Warm Walks launch: how many Ember Flasks should we bring, where does it take place, and at what time does setup start?

企劃、email 與行事曆的內容不一致，agent 必須互相比對。正確答案是 160 個、Old Boathouse、07:30。點選引用可以打開來源。[`examples/README.md`](examples/README.md) 還有三個問題。

`make down` 會停止平台，並保留 `state/` 的資料。

### 指令與設定

```bash
make up       # 啟動，或套用修改過的設定
make restart  # 程式碼是掛載的，改完重新啟動即可
make seed     # 改用小型的虛構資料；make up 會換回來
make test     # Python 測試，不需要網路；可加 ARGS="-k search"
make logs
make down
```

| 變數 | 預設 | 說明 |
|---|---|---|
| `PORT` | `8080` | 不同 `PORT` 可以同時執行。所有指令都要帶相同的 `PORT` |
| `DATA_DIR` | `~/.local/share/infoweaver-demo/data` | 原始檔案的資料夾，唯讀 |
| `STATE_DIR` | `state/<PORT>` | 資料庫、產生的檔案與上傳的檔案。兩個平台不能共用 |
| `MAX_UPLOAD_MB` | `300` | 上傳單一檔案的大小上限 |
| `ENV_FILE` | `~/.config/infoweaver-demo/.env` | 設定檔。沒有它也能啟動、瀏覽與用關鍵字搜尋，但不能匯入和提問 |

要匯入整個資料夾，先用 `make up DATA_DIR=/path/to/folder` 啟動，再執行 `curl -X POST http://127.0.0.1:8080/api/ingest -H 'Content-Type: application/json' -d '{"path": ""}'`。`DATA_DIR` 最上層的 `uploads` 資料夾不會匯入，這個名稱保留給上傳的檔案。

### 模型服務

四個模型使用同一個網址與金鑰。修改設定後要執行 `make up`，`make restart` 不會重新讀取。

| 變數 | 用途 | 需要的 API |
|---|---|---|
| `LLM_BASE_URL` | 服務的網址，到 `/v1` 為止。必填，沒有預設值 | |
| `LLM_API_KEY` | 金鑰。服務不需要金鑰時留空 | |
| `AGENT_MODEL` | 回答問題 | chat completions、tool calling、圖片輸入 |
| `VISION_MODEL` | 匯入時讀取頁面、圖片和影片畫面 | chat completions、圖片輸入、JSON schema |
| `EMBED_MODEL` | 語意搜尋 | embeddings |
| `ASR_MODEL` | 語音轉文字 | audio transcriptions、`verbose_json` |
| `MODEL_TIMEOUT` | 等待一次回覆的秒數，預設 180。較慢的本機模型可以調高 | |

平台在 container 內執行，所以 `localhost` 不是你的電腦。要用自己電腦上的模型服務，網址填 `http://host.docker.internal:<port>/v1`，而且該服務要接受來自 container 的連線，不能只聽 `127.0.0.1`。

## 方法

平台的 **Methods** 頁有相同內容的逐步說明。測試會核對這一頁、README 與程式是否一致。

### 檔案格式

| 格式 | 副檔名 | 方式 | 使用 |
|---|---|---|---|
| PDF | `.pdf` | 文字層與每頁 150 DPI 的畫面；掃描頁與文字很少的頁面由視覺模型辨識，有圖的頁面另外描述 | pypdfium2、Vision model |
| Word | `.docx` | 標題、清單、表格、文字方塊、頁首頁尾與註解；內嵌圖片由視覺模型描述 | python-docx、lxml、Vision model |
| Images | `.jpg` `.jpeg` `.png` | 保留原尺寸，以最長 1600 px 的複本辨識文字並描述 | Pillow、Vision model |
| Video | `.mp4` `.m4v` `.mov` `.mkv` `.webm` `.avi` | 每秒取樣 5 格，新內容穩定後保留，最多 120 格；保留的影格由視覺模型描述，聲音轉成逐字稿 | ffmpeg、NumPy、Pillow、Vision model、Speech model |
| Audio | `.mp3` `.m4a` `.aac` `.wav` `.flac` `.ogg` `.opus` | 轉成 16 kHz 單聲道，在安靜的位置切成最長 5 分鐘，再轉成帶時間的逐字稿 | ffmpeg、NumPy、Speech model |
| Email | `.eml` | 標頭與內文；附件只列出名稱 | Python standard library |
| Calendar | `.ics` | 每個項目各自成為一段文字 | Own parser |
| Markdown | `.md` | 依標題分段，表格與程式碼保持完整 | Own parser |
| Plain text | `.txt` | 依空行分段 | Own parser |

### 模型

以下是預設值，可以用環境變數改成其他模型；更換 embedding 模型時，要換一個新的 `STATE_DIR` 並重新匯入。**更換模型後結果可能不同，下方的測試結果只適用於這裡列出的模型**。授權是公開權重的授權。

| 用途 | 預設模型 | 做什麼 | 需要的 API | 環境變數 | 授權 |
|---|---|---|---|---|---|
| Agent (LLM) | Kimi-K3 | 內建 agent：決定搜尋、閱讀與查看什麼，並寫出答案 | Chat completions with tool calling and image input | `AGENT_MODEL` | Kimi K3 License |
| Vision (VLM) | gemma-4-26B-A4B-it | 頁面、圖片與影格的 OCR 與描述 | Chat completions with image input and a JSON schema | `VISION_MODEL` | Apache-2.0 |
| Embedding | bge-m3 | 證據單元與搜尋文字的向量 | Embeddings | `EMBED_MODEL` | MIT |
| Speech (ASR) | Whisper-Large-V3-Turbo | 音訊與影片的逐字稿，帶有時間 | Audio transcriptions with segment times | `ASR_MODEL` | MIT |

`gpt-oss-120b`（Apache-2.0）是評分用的 judge，**只用於評測，不在產品中**。

### 五個工具

| 工具 | 用途 |
|---|---|
| `start` | 開始一次問答，取得 id 與次數上限。內建的 agent 不需要它，由平台開始 |
| `search` | 以關鍵字與語意尋找單元，只回傳摘要，摘要不能引用 |
| `read` | 讀取單元與前後單元的全文，最多 12,000 字元 |
| `view` | 查看畫面或其中一個區域，最長 2,000 px |
| `submit` | 提交答案與引用，先檢查引用才接受 |

每次問答的 `search`、`read`、`view` 合計 30 次，`submit` 5 次。內建的 agent 最多執行 20 分鐘。

### 軟體

| 套件 | 版本 | 授權 | 用途 |
|---|---|---|---|
| Python | 3.12 | PSF-2.0 | 執行服務，也用來解析 email 與 HTML |
| FastAPI | 0.170.4 | MIT | HTTP API、上傳與即時事件 |
| Starlette | 1.11.2（隨 FastAPI） | BSD-3-Clause | FastAPI 的底層 |
| Uvicorn | 0.58.0 | BSD-3-Clause | 網頁伺服器 |
| HTTPX | 0.29.0 | BSD-3-Clause | 呼叫模型服務 |
| Pydantic | 2.14.4 | MIT | 檢查工具的參數與 API 資料 |
| NumPy | 2.6.0 | BSD-3-Clause and others | 向量搜尋、選擇影格與切分聲音 |
| pypdfium2 | 5.16.1 | BSD-3-Clause, Apache-2.0 | PDF 的文字與頁面畫面 |
| Pillow | 13.0.0 | MIT-CMU | 開啟、轉正、裁切與縮放圖片 |
| python-docx | 1.2.0 | MIT | 讀取 Word |
| lxml | 6.2.1（隨 python-docx） | BSD-3-Clause | 讀取 Word 的註解 |
| mcp | 2.4.1 | MIT | MCP server |
| SQLite | 3.46.1（隨 Python） | Public domain | 資料庫與關鍵字索引 |
| ffmpeg | 7.1.6（隨 Debian） | GPL (Debian build) | 影片與聲音的解碼，以獨立的程式執行 |

標示「隨」的版本沒有固定，是撰寫時在 container 中看到的版本。

## 在自己的 agent 使用

`skills/infoweaver/` 是一個 agent skill，Codex CLI、Claude Code 和 Hermes CLI 共用同一份。skill 只說明回答問題的流程，檔案和證據都在平台上，由 agent 透過 MCP 取得。因此只安裝 skill 不能回答問題，**平台必須在執行中**（`make up`）。

以下指令在自己的專案目錄執行，`REPO` 是這個 repo 的路徑。平台不是使用 8080 時，要一起改網址。

### Codex CLI
```bash
mkdir -p .agents/skills && cp -r "$REPO/skills/infoweaver" .agents/skills/   # 安裝 skill
codex mcp add infoweaver --url http://127.0.0.1:8080/mcp                     # 連線，寫入 ~/.codex
codex debug prompt-input "hello" | grep -c infoweaver/SKILL.md               # 確認 skill：不是 0
codex mcp list                                                               # 確認 MCP 設定
rm -r .agents/skills/infoweaver && codex mcp remove infoweaver               # 移除
```
`codex exec` 不能在執行中詢問是否核准，預設會拒絕 MCP 工具。要用 `codex exec` 提問，先決定是否預先核准這個平台的工具，再加上 `-c 'mcp_servers.infoweaver.default_tools_approval_mode="approve"'`。

### Claude Code
```bash
mkdir -p .claude/skills && cp -r "$REPO/skills/infoweaver" .claude/skills/   # 安裝 skill
claude mcp add --transport http infoweaver http://127.0.0.1:8080/mcp         # 連線，只用於目前的專案
claude mcp list                                                              # 確認 MCP：Connected
rm -r .claude/skills/infoweaver && claude mcp remove infoweaver              # 移除
```
在 Claude Code 輸入 `/`，清單有 `infoweaver` 就表示 skill 已載入。

### Hermes CLI
專案內的 skill 必須在 git repo 裡，並且先信任這個專案。
```bash
mkdir -p .agents/skills && cp -r "$REPO/skills/infoweaver" .agents/skills/   # 安裝 skill
hermes skills trust                                                          # 信任專案，寫入 ~/.hermes
hermes mcp add infoweaver --url http://127.0.0.1:8080/mcp                    # 連線，寫入 ~/.hermes
hermes skills list && hermes mcp test infoweaver                             # 確認
hermes mcp remove infoweaver && hermes skills untrust                        # 移除
rm -r .agents/skills/infoweaver
```

### 測試過的範圍

只有 Codex CLI 從安裝到回答都測試過。

| | 安裝、確認與移除 | 實際回答問題 |
|---|---|---|
| Codex CLI 0.171.0 | 已實測 | 已實測 |
| Claude Code 2.1.358 | MCP 指令已實測；skill 的載入還沒有 | 還沒有。`AGENT=claude` 的指令依官方文件準備，沒有執行過 |
| Hermes CLI 0.20.5 | 還沒有，指令來自官方文件 | 還沒有，也沒有自動驗證，因為必須修改 `~/.hermes` |

Claude Code 的 run 在平台上顯示為 `other`。Hermes 可能只會把圖片以檔案路徑交給模型，看不到畫面。

### 自行驗證
```bash
make verify-skill                       # 不需要模型：啟動範例資料，檢查 SKILL.md 與 MCP 一致，並完成一次 start 到 submit
make verify-skill-agent AGENT=codex     # 用真正的 CLI 回答一題，會使用該 CLI 的額度
```
`verify-skill` 使用 port 8190，每次都會重建那裡的範例資料。先執行它，再執行 `verify-skill-agent`。後者在暫存目錄安裝 skill，不修改 agent 的全域設定，並預先核准五個工具。agent 沒有讀 SKILL.md、run 或引用不正確，或最後的回答和 submit 不同時，都會失敗。

- 自己的問題：`make verify-skill-agent URL=http://127.0.0.1:8080 QUESTION="..."`；預期檔案中沒有答案時加上 `EXPECT=insufficient`
- 只顯示指令，不執行：加上 `ARGS=--show-command`

## 最新測試結果

| 題組 | 答對 | 正確次數 |
|---|---|---|
| 品牌規範檢查，需要 PDF 手冊、影片與圖片 | 1 / 1 | 2 / 3 |
| 開發題 | 7 / 10 | 21 / 30 |
| 保留題 | 9 / 15 | 26 / 45 |
| 對照圖（符合與不符合間距規定） | 4 / 4 | 8 / 8 |
| 這個 repo 的虛構題目 | 4 / 4 | 12 / 12 |

每一列都是該題組最近一次的測試。

- 每題問 3 次，每張對照圖問 2 次，過半數正確才算答對。由 `gpt-oss-120b` 依參考答案評分。
- 前三組使用 [HippoCamp](https://github.com/synvo-ai/HippoCamp) 的一個子集，共 114 個檔案。對照圖與虛構題目是自製的。
- 在品牌規範檢查、開發題與對照圖的一輪完整測試中，157 個引用都指向 agent 在該次問答打開過的單元。在虛構題目的一輪完整測試中，32 個引用也是。
- 題數很少，不能代表一般的準確度，也沒有和其他系統比較。

測量方式見 [`eval/README.md`](eval/README.md)（英文）。

## 限制

**回答與檔案**
- 沒有儲存檔案之間的 link，也沒有 ontology 或 knowledge graph。跨檔案由 agent 多次搜尋後合併，沒有搜尋到的關係會遺漏。
- 沒有 rerank 模型。
- 描述、OCR 與逐字稿由模型產生，可能有錯；原始畫面保留，agent 可以自己查看。
- 影片只保留部分影格與語音，很短暫的畫面可能遺漏。
- 不開啟 email 的附件，也不支援試算表、簡報等其他格式。
- 引用檢查只能證明 agent 打開過來源。採用答案之前，請先閱讀來源。

**模型服務**
- 包含語音辨識在內，目前只在一個 OpenAI-compatible 服務上完整測試過。
- 以下情況可能無法使用：只接受 `max_completion_tokens` 或不接受 `temperature` 的模型、不支援 strict JSON schema 的服務、一次 embedding 不接受 64 段文字的服務，以及拒絕額外對話欄位的服務。

## 隱私

- **模型服務會收到檔案內容**：文字、頁面畫面、影片畫面、聲音與問題都會傳送到你設定的服務。
- **沒有登入機制**：平台只綁定 `127.0.0.1`。能連到它的人都能讀取所有檔案與回答，所以不要公開到網路上。
- 原始檔案、證據與步驟紀錄都留在你的電腦，位於 `DATA_DIR` 與 `STATE_DIR`。

## 目錄

```
infoweaver/core/      設定、資料模型、SQLite、事件、模型 client
infoweaver/offline/   解析、證據單元、索引
infoweaver/online/    五個工具、內建的 agent、MCP server
infoweaver/api/       HTTP API、匯入佇列、範例資料
infoweaver/web/       網頁，不需要建置
skills/infoweaver/    agent skill
examples/             虛構的檔案與題目
eval/                 透過 HTTP API 量測
tools/demo/           由紀錄產生 Demo 網頁
docs/                 GitHub Pages 的 Demo 網頁，以及架構說明
tests/                Python 與網頁的測試
```

網頁測試需要 Node.js、ffmpeg 與 Playwright 使用的 Chromium：`cd tests/web && npm ci && npm test`。

## 資料來源、引用與授權

程式與 `examples/` 的檔案使用 [MIT 授權](LICENSE)。

**範例檔案**：Tillowen 品牌、產品與人物都是虛構的，所有檔案都是自製的。這個 repo 包含的第三方素材：

| 素材 | 位置 | 授權 |
|---|---|---|
| Outfit、Inter 與 Fraunces 字型 | 部分字型內嵌在 `examples/files/brand-manual.pdf`。Outfit 與 Inter 也用來繪製範例圖片與影片。Demo 網頁包含這些檔案 | SIL Open Font License 1.1 |
| 以 CMU Flite（`slt`、`rms`）產生的語音 | 只有合成後的聲音，在 `message-from-tobias.mp3` 與 `warm-walks-ad.mp4`。Demo 網頁包含這些檔案 | Flite 的類 BSD 授權，Carnegie Mellon University |

上面列出的軟體在建立 container 時安裝，不包含在這個 repo 中。

**評測資料**：前三組測試的題目與檔案來自 HippoCamp，使用 HippoCamp Research License v1.0。該授權不允許轉載原始檔案，所以這裡沒有收錄，只列出總分。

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
