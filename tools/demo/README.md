# Demo

這裡有兩個工具：可以重複還原的示範環境，以及由它的真實紀錄產生、可以離線操作的示範網站（單一 HTML）。

## 示範網站
外觀與操作和平台相同，因為直接使用 `infoweaver/web/` 的外框、頁面與元件，只把資料換成紀錄的重播。頁面全部使用英文，標示為重播，不能連線、上傳新檔案或回答其他問題。

```
make -C examples start record                            # 匯入 examples/ 的檔案，上傳並提問一次，會呼叫模型
make -C tools/demo public PUBLIC_RESULTS=<results.json>  # 產生並檢查，只使用 GET
```
故事設定 `stories/public.json` 的 `runs` 要先換成自己的 run id，在 `<ENV_DIR>/recording.json` 與平台的網址可以看到。可以是之後另外執行的問答，更換後重新產生即可。

自己的檔案使用另一份檔案清單與故事設定：
```
export ENV_DIR=$HOME/.local/share/infoweaver-demo/<名稱> ENV_PORT=8082
export ENV_FILES=<檔案清單> SOURCE_DIR=<檔案的資料夾> STORY=<故事設定>
make -C tools/demo env-start MAX_CALLS=1400    # 匯入檔案庫，會呼叫模型
make -C tools/demo env-record MAX_CALLS=1500   # 上傳並提問一次，會呼叫模型
make -C tools/demo demo                        # 產生並檢查，只使用 GET
```
`env-record` 在同一個環境只能執行一次，結果在 `<ENV_DIR>/recording.json`。HTML 輸出在 git 忽略的 `workspace/demo/`，可用 `OUT` 調整。需要 Node 與 ffmpeg；檢查頁面時使用 `tests/web` 的 playwright-core。常用的設定可以寫在 `tools/demo/local.mk`。

同一套程式可以產生兩種版本，由故事設定的 `public` 決定：

| | 私人版（預設） | 公開版（`"public": true`） |
|---|---|---|
| 資料 | 可能包含第三方素材，**不能 commit 或散布** | `examples/` 的虛構資料，可以 commit |
| 思考文字 | 收錄，可以關閉 | 一律不收錄，不能打開 |
| 檔案 | 較大的檔案只有預覽 | 全部完整收錄 |
| 大小上限 | 80 MB | 15 MB |
| 額外的檢查 | | 有說明與分享用的 meta；沒有其他故事設定的問題與 run id，以及 `PRIVATE` 那個 HTML 的任何檔名、id、問題、答案、證據與圖片。可以在 `stories/` 加上名單 `never-public.json`（選用，內容是 `{"everywhere": [], "public": []}`），列出不能出現的名稱 |

公開版輸出到 `docs/index.html`，沒有這個檔案時輸出到 `tools/demo/public/index.html`，截圖在 `workspace/demo/public-shots/`：
```
make -C tools/demo public PUBLIC_RESULTS=<results.json> PRIVATE=<私人版的 HTML>   # 產生並檢查
make -C tools/demo public-check-realtime                                          # 其他指令也可以加上 public-
```

| 設定 | 用途 |
|---|---|
| `STORY` | `stories/*.json`：上方的標示 `label`（必填）、repo 連結 `repo`、分享用的說明 `description`、問題 `question`、檔案庫的來源 `library`（接在 About 的「The library has N files」後面）、資料來源與授權 `credits`、限制 `limits`，使用英文。`runs` 是要收錄的 run id，依順序出現在側欄的 History 與 Ask 的清單，第一個是 `question` 的問答；沒有指定時只使用錄製的那一次 |
| `BASE_URL` | 讀取紀錄的服務，預設是 `ENV_PORT` 的示範環境。使用狀態的複本時，檔案、上傳與問答都從同一個服務讀取 |
| `RECORDING` | 上傳的紀錄，預設是 `<ENV_DIR>/recording.json` |
| `EARLIER_URL` | 較早的服務，用來讀取 `BASE_URL` 沒有的問答。檔案在這些問答之後重新匯入過時，另外收錄當時的單元；從這些問答開啟檔案會看到當時的內容，標示「Earlier import of this file」 |
| `RESULTS` | 評分輸出的 `results.json`，可以用空白分開多個檔案。只取出每題幾次正確，以及這一次是否正確；沒有指定時不標示。故事設定的 `unchecked` 列出還沒有評分的 run id，這幾題不標示；其他問答沒有評分結果時會停止。不是由評分模型、而是由專案審查直接對照標準答案的題目，在檔案中加上 `"reviewed": true`，About 會分開說明：`{"items": [{"item": "…", "reviewed": true, "runs": [{"run_id": "…", "correct": true}]}]}` |
| `THINKING=0` | 完全不收錄模型的思考文字，輸出到 `infoweaver-demo-no-thinking.html`。預設會收錄 |

### 收錄的內容
- 檔案庫的所有檔案、完整 Markdown 與全部證據單元。
- 檔案之間的全部 link，以及 read 步驟當時列出的相關檔案。link 由目前的檔案庫建立，所以從較早的問答開啟後來重新匯入的檔案時，不顯示 link，並說明原因。上傳的重播不包含建立 link 的過程；檔案匯入完成後才出現它的 link。
- 上傳的檔案，以及 200 KB 以下的圖片、音訊與文字檔，保留完整的原始檔與畫面。其他檔案只有縮小的畫面，頁面標示「Preview only in this demo」。
- 被引用或看過的畫面最長 1600 px。其他預覽從 720 px 開始，超過 60 MB 時逐步降低；最低時仍超過 80 MB 就停止，不會刪減檔案或問題。圖片使用 AVIF，透明的圖片使用 WebP。
- 縮小的結果存在 `workspace/demo/previews/`。第一次需要讀取全部原圖，約 1 GB；之後幾秒就能重新產生。
- 錄製的上傳、匯入與指定的問答。模型的思考文字逐字保留，標示為未驗證；紀錄只有前面一段時如實標示。`THINKING=0` 時整個移除，畫面上也沒有思考的區塊。

### 操作
- History 一開始就有全部的問答，點開是完整的對話。不必先上傳，也不必先按 Ask。Ask 從清單選擇問題後，從頭重播同一個問答。
- 重播的控制在最上方的 Demo 列，對應目前的頁面：Sources 是上傳，每個問答各有自己的進度、速度與縮短等待。Overview、Methods、Skill 與 Ask 沒有可以重播的過程，改為前往重播的連結。
- 離開頁面時，那一個重播會暫停並保留進度，回來後按 Resume 繼續。同時只有一個重播在播放。
- Reset demo 回到初始狀態：沒有上傳的檔案，全部的問答都是完整的對話。

### 檢查
`make demo` 會自動執行，也可以單獨執行 `make -C tools/demo check`：
- `verify.mjs`：和 API 逐項比對。收錄的檔案、單元、link、事件與圖片必須和清單完全相同；思考文字的順序與內容必須和紀錄相同，`THINKING=0` 時必須完全沒有；再確認沒有金鑰、個人路徑或內部網址，Skill 頁和 `README.md`、`SKILL.md` 一致。
- `tests/web/demo-check.mjs`：從 `file://` 離線開啟，依序完成整個操作流程，核對每個問答的步驟、列出的相關檔案、思考文字、時間、token、答案與引用，逐一開啟每個 link 兩端的依據，確認各個重播互不影響，並留下每一步的截圖。預設在 HTML 旁邊的 `-shots/`，可用 `SHOTS` 調整。

重播預設是 1× 真實速度，不縮短等待。`make -C tools/demo check-realtime` 會以這個速度完整播放上傳與第一個問答，並和紀錄的時間比較。兩者同時進行，需要的時間和較長的紀錄相同。

### 結構
- `site.js`：進入點。`replay.js` 是重播的時鐘與控制，`replay-data.js` 是和即時 API 相同介面的資料來源。
- `parts.js`、`skill-page.js`、`step-title.js`、`site.css`：Demo 專用的部分。Skill 頁由 `skill.mjs` 從 `README.md`、`SKILL.md` 與 `skill.json` 產生，文件改變而說明沒有更新時會停止。
- `build.mjs`、`lib.mjs`、`images.mjs`：讀取紀錄、縮小圖片、合併程式。瀏覽器不能從 `file://` 載入模組，所以合併成一段。圖片各自放在一個標籤，用到時才解碼。

## 示範環境
獨立的服務：已經匯入一些檔案，但還沒有要現場上傳的檔案。預設使用 `examples/` 的檔案，在 port 8081，資料與狀態在 git 忽略的 `workspace/demo-environment/`，和 8080 完全分開。

```
make -C tools/demo env-start    # 第一次會複製檔案並匯入，會呼叫模型；之後只啟動服務，保留目前的內容
make -C tools/demo env-reset    # 還原到上傳前的狀態，不呼叫模型
make -C tools/demo env-stop     # 停止服務，保留資料
```
- 還原會清除上傳的檔案、問答紀錄，以及它們的模型快取，所以下次上傳是真實的處理時間。完成後會自動確認。
- 要上傳的檔案在 `workspace/demo-environment/upload/`。Windows 的瀏覽器可以用 `wslpath -w <目錄>` 查詢路徑，或以 `UPLOAD_DIR=/mnt/c/...` 放到其他位置。
- 檔案清單是 `ENV_FILES`（預設 `examples/environment.json`），路徑相對於 `SOURCE_DIR`（預設 `examples/files`）。`library` 是 `"*"` 時，匯入資料夾中 `upload` 以外的所有檔案。
- 其他設定：`ENV_PORT`、`ENV_DIR`、`MAX_CALLS`（模型呼叫的上限，達到時停止服務）。`ENV_PORT` 不能是 8080。
- 瀏覽器會記住面板寬度與側欄。需要完全相同的畫面時，使用無痕視窗。
