# Multimodal RAG Agent (InfoWeaver)

[English](README.md) · **繁體中文** · [線上 Demo](https://minkuanishere.github.io/MultimodalRAGAgent-InfoWeaver/)

引用可以追溯的 agentic multimodal RAG。先把 PDF、Word、圖片、影片、聲音與 email 整理成證據，再由 agent 依據這些證據回答問題。

[![Demo 中的一個回答，包含引用與被引用的品牌手冊頁面](tools/demo/screenshot.png)](https://minkuanishere.github.io/MultimodalRAGAgent-InfoWeaver/)

[線上 Demo](https://minkuanishere.github.io/MultimodalRAGAgent-InfoWeaver/) 重播真實的紀錄，使用 [`examples/`](examples/README.md) 的虛構檔案。它只在瀏覽器中執行，不呼叫模型，也不能回答新的問題。

它能做什麼：
- **保留所有內容的位置**：每一筆證據都知道自己在原始檔案的頁碼、時間或區域。
- **實際查看畫面**：agent 可以打開頁面、圖片或影片畫面，並放大其中一部分。
- **連結相關的檔案**：顯示哪些檔案有相同的名稱、圖片、號碼或日期，以及依據在哪裡。
- **檢查引用**：答案只能引用 agent 在這次問答中打開過的證據。
- **檔案不足時會說明**：問答可以用「證據不足」結束，不必猜測。
- **顯示每一步**：網頁列出每次搜尋、閱讀與查看，以及時間和 token 數量。
- **可以搭配其他 agent**：使用內建的 agent，或讓自己的 agent 透過 MCP 連線。

這是個人專案，不是對外提供的服務。

## 運作方式

```mermaid
flowchart LR
  subgraph Offline["Offline：每個檔案匯入時執行一次"]
    Files --> Parse --> Describe --> Split --> Index --> LinkFiles["Link files"]
  end
  LinkFiles --> Store[("SQLite：證據單元、關鍵字索引、向量、link<br>資料夾：圖片、原始檔案")]
  subgraph Online["Online：每個問題執行一次，由一個 agent 回答：內建的 agent，或透過 MCP 的 Codex / Claude Code"]
    Question --> Agent --> Search --> Read --> View --> Submit --> CitedAnswer["Cited answer"]
    View -. "證據不足時再次搜尋" .-> Search
  end
  Store --> Search & View
  Store -- "全文與相關的檔案" --> Read
```

- **關鍵字搜尋**：SQLite FTS5（trigram），以 BM25 排序。兩個字的中文詞等太短的詞，改為掃描文字。
- **語意搜尋**：以 NumPy 計算和所有向量的 cosine similarity，沒有近似索引。
- **合併**：Reciprocal Rank Fusion，k = 60，兩種排名各取 50 個候選，預設回傳 8 個。embedding 失敗時只用關鍵字，並告知 agent。
- **檔案之間的 link**：匯入後以固定的規則比對檔案，記錄它們的共同點，例如另一個檔案的名稱、電話號碼、圖片或日期，不使用模型。每個 link 都存在 SQLite，包含理由與兩個檔案中的依據，每個檔案最多 8 個。網頁在檔案旁與整個檔案庫的關聯圖顯示它們。Link 不是第六個工具：`read` 會列出它們，由 agent 決定要不要打開那些檔案，打開後才能引用。
- **引用檢查**：`submit` 只接受這次問答由 `read` 或 `view` 回傳過的單元，否則退回並說明原因。它能證明 agent 開過來源，不能證明來源支持那句話。

每個問題由一個 agent 回答，所有 agent 都使用相同的五個工具。內建的 agent 直接呼叫工具，使用 `AGENT_MODEL`（預設為 Kimi-K3）。Codex 與 Claude Code 透過 MCP 連線並依照 [skill](#在自己的-agent-使用) 回答，使用該 agent 自己設定的模型。資料、工具與 API 的說明在 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)（英文）。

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
| `LINKS` | `on` | 設為 `off` 時不建立檔案之間的 link，agent 也看不到相關檔案 |
| `ENV_FILE` | `~/.config/infoweaver-demo/.env` | 設定檔。沒有它也能啟動、瀏覽與用關鍵字搜尋，但不能匯入和提問 |

要匯入整個資料夾，先用 `make up DATA_DIR=/path/to/folder` 啟動，再執行 `curl -X POST http://127.0.0.1:8080/api/ingest -H 'Content-Type: application/json' -d '{"path": ""}'`。`DATA_DIR` 最上層的 `uploads` 資料夾不會匯入，這個名稱保留給上傳的檔案。

匯入後會自動建立檔案之間的 link。`make links` 可以手動重新建立。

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

| 格式 | 副檔名 | 工具與模型，以及各自的目的 | 產生的依據 | 位置 |
|---|---|---|---|---|
| PDF | `.pdf` | **pypdfium2**：取出文字層、書籤與表單欄位，並把每頁畫成約 150 DPI 的畫面<br>**NumPy**：找出頁面中圖表、線稿與圖片的位置<br>**Pillow**：儲存頁面畫面，並製作給視覺模型的縮小複本<br>**Vision model: gemma-4-26B-A4B-it**：辨識沒有可用文字的掃描頁，以及少於 100 個字元但有其他內容的頁面（OCR）；描述其他頁面中的圖表、線稿與圖片 | 檔案中的文字或 OCR，以及圖的描述 | 頁碼與標題，圖另有區域 |
| Word | `.docx` | **python-docx**：取出標題、清單、表格、文字方塊、頁首、頁尾與內嵌圖片<br>**lxml**：讀取註腳與章節附註<br>**Pillow**：開啟內嵌圖片，並製作給視覺模型的縮小複本<br>**Vision model: gemma-4-26B-A4B-it**：描述內嵌圖片並寫下其中的文字 | 檔案中的文字與表格，以及圖片的描述 | 標題。Word 檔案沒有記錄頁碼 |
| Images | `.jpg` `.jpeg` `.png` | **Pillow**：把圖片轉正並保留原尺寸，另外製作最長 1600 px 的複本給視覺模型<br>**Vision model: gemma-4-26B-A4B-it**：寫下看得到的文字與描述 | 包含可見文字的描述 | 整張圖片，agent 可以放大其中一個區域 |
| Video | `.mp4` `.m4v` `.mov` `.mkv` `.webm` `.avi` | **ffmpeg**：每秒取樣 5 格小畫面供比對，並取出選中的原尺寸影格與聲音<br>**NumPy**：選擇要保留的影格：新內容穩定後保留，持續移動的長鏡頭每 8 秒保留一格；去除重複的影格，最多 120 格。聲音的切分和音訊相同<br>**Pillow**：儲存選中的影格，並製作給視覺模型的縮小複本<br>**Vision model: gemma-4-26B-A4B-it**：寫下每個保留影格中看得到的文字與描述<br>**Speech model: Whisper-Large-V3-Turbo**：把語音轉成帶有時間的逐字稿 | 影格的描述與逐字稿 | 影格或語音的時間 |
| Audio | `.mp3` `.m4a` `.aac` `.wav` `.flac` `.ogg` `.opus` | **ffmpeg**：把聲音轉成 16 kHz 單聲道，並寫出給語音模型的各段檔案<br>**NumPy**：在安靜的位置切成最長 5 分鐘的段落，略過沒有聲音的部分<br>**Speech model: Whisper-Large-V3-Turbo**：把語音轉成帶有時間的逐字稿 | 每段約 45 秒的逐字稿，盡可能在句尾結束 | 開始與結束時間 |
| Email | `.eml` | **Python standard library**：取出標頭與內文，把 HTML 內文轉成純文字。附件只列出名稱，不索引內容 | 檔案中的文字 | 主旨 |
| Calendar | `.ics` | **Own parser**：把每個活動或其他項目轉成文字，日期改成容易閱讀的格式 | 檔案中的文字 | 項目的標題 |
| Markdown | `.md` | **Own parser**：依標題分段，表格與程式碼保持完整 | 檔案中的文字與表格 | 標題 |
| Plain text | `.txt` | **Own parser**：依空行分段，可讀取 UTF-8 與 UTF-16 | 檔案中的文字 | 在檔案中的順序，沒有頁碼或標題 |

所有格式都相同的步驟：
- **切分**：以自己的程式切成約 1,500 字元的證據單元，最多 4,000 字元，並保留各自的位置。
- **關鍵字索引**：以 SQLite FTS5 索引每個單元的文字，供關鍵字搜尋。
- **向量**：以 embedding 模型 bge-m3 把每個單元轉成向量，供語意搜尋。
- **Link**：匯入後以自己寫的固定規則比對檔案，記錄它們的共同點，不使用模型。

### 資料庫

- **SQLite**：只有一個檔案 `infoweaver.db`，放在 `STATE_DIR`。SQLite 3.46.1 隨 Python 提供。沒有獨立的資料庫服務，也沒有向量資料庫。
- **內容**：檔案、證據單元與位置、關鍵字索引、向量、link、圖片的清單、匯入紀錄、問題與答案，以及記錄下來的每一步。
- **關鍵字索引**：同一個檔案中的 FTS5 資料表，使用 trigram tokenizer。
- **向量**：每個可以搜尋的單元有一個向量，以 32-bit 浮點數存在同一個檔案的資料表。搜尋時讀出來，以 NumPy 比對。
- **Link**：一張資料表，包含類型、理由、強度與兩個檔案中的依據。匯入後寫入，`read` 從這裡取得一個檔案的 link。
- **圖片**：PDF 頁面、圖片與影格是 `STATE_DIR` 的 `assets` 資料夾中的檔案，資料庫記錄它們的路徑與對應的位置。
- **原始檔案**：留在唯讀的 `DATA_DIR`；上傳的檔案在 `STATE_DIR` 的 `uploads` 資料夾。內容都不會被修改。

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
| `read` | 讀取單元與前後單元的全文，最多 12,000 字元。也會列出和這個檔案有 link 的檔案與理由；由 agent 決定要不要打開，打開後才能引用 |
| `view` | 查看畫面或其中一個區域，最長 2,000 px |
| `submit` | 提交答案與引用，先檢查引用才接受 |

每次問答的 `search`、`read`、`view` 合計 30 次，`submit` 5 次。內建的 agent 最多執行 20 分鐘。

在 `read` 的結果中，有 link 的檔案稱為 `related`。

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

`skills/infoweaver/` 是一個 agent skill，Codex CLI 和 Claude Code 共用同一份。skill 只說明回答問題的流程，檔案和證據都在平台上，由 agent 透過 MCP 取得。因此只安裝 skill 不能回答問題，**平台必須在執行中**（`make up`）。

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
目前不支援 Hermes，原因見下方的表格。以下指令供試用：提問前先載入 skill，並關閉工具的延後載入。專案內的 skill 必須在 git repo 裡，並且先信任這個專案。
```bash
mkdir -p .agents/skills && cp -r "$REPO/skills/infoweaver" .agents/skills/   # 安裝 skill
hermes skills trust                                                          # 信任專案，寫入 ~/.hermes
hermes mcp add infoweaver --url http://127.0.0.1:8080/mcp                    # 連線，寫入 ~/.hermes
hermes skills list && hermes mcp test infoweaver                             # 確認
hermes mcp remove infoweaver && hermes skills untrust                        # 移除
rm -r .agents/skills/infoweaver
```

### 測試過的範圍

Codex CLI 和 Claude Code 從安裝到回答都測試過。不支援 Hermes CLI。

| | 安裝、確認與移除 | 實際回答問題 |
|---|---|---|
| Codex CLI 0.171.0 | 已實測 | 已實測 |
| Claude Code 2.1.358 | 已實測 | 已實測 |
| Hermes CLI 0.20.5 | 必須預先載入 skill，並關閉工具的延後載入 | 不支援。使用 `gemma-4-26B` 時能完成流程，但答案不可靠 |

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
- 檔案之間的 link 來自固定的規則，例如文字中的檔名、相同的電話號碼、圖片或日期。它們可能遺漏關係，正確的 link 也不一定對問題有幫助。沒有 ontology 或 knowledge graph。我們沒有證明 link 能讓答案更常正確。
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
infoweaver/offline/   解析、證據單元、索引、檔案之間的 link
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
