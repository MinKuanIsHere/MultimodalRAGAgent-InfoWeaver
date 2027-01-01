# 平台網頁

純 HTML、CSS 和 ES modules，不需要建置，也不載入外部資源。由 API 服務放在 `/`，資料來自同一個 origin 的 `/api`。介面文字使用英文；題目、答案與檔案內容維持原文。

## 開發
```
node tests/web/mock-server.mjs      # http://127.0.0.1:8092，可用 PORT、MOCK_SPEED 調整
node tests/web/chinese-text.mjs     # 確認沒有殘留的中文介面文字
cd tests/web && npm ci              # 只安裝測試用的 playwright-core
npm test                            # 使用本機已安裝的 Chromium
npm run screenshots                 # 輸出到 workspace/screenshots/

make seed PORT=8093                 # 正式 API 與虛構資料
BASE_URL=http://127.0.0.1:8093 npm run live    # 在 tests/web 執行，輸出到 workspace/screenshots-live/

# 核對匯入的耗時、token 與 Markdown 分段，只使用 GET，可以對任何執行中的服務執行
BASE_URL=http://127.0.0.1:8093 npm run live:metrics

# 實際上傳，會呼叫模型約 5 次。兩個目錄都使用自己的空目錄
make up PORT=8093 MAX_UPLOAD_MB=1 STATE_DIR=<目錄> DATA_DIR=<目錄>
BASE_URL=http://127.0.0.1:8093 npm run live:upload    # 輸出到 workspace/screenshots-live-upload/

# 實際提問，會呼叫模型約 20 次。先依 tests/online/live/README.md 準備資料與服務
BASE_URL=http://127.0.0.1:8093 npm run live:ask    # 輸出到 workspace/screenshots-live-ask/
```
Mock server 需要 Node 與 ffmpeg，第一次啟動會在 `workspace/web-fixture/` 產生虛構檔案。

## 網址
- `#/overview`、`#/methods`、`#/sources`、`#/ask`：四個頁面。
- `#/ask/<run>`：一次問答。舊的 `#/runs/<run>` 會開啟同一頁，`#/runs` 會開啟 `#/ask`。
- `#/sources/<source>?unit=<unit>`：在 Sources 上以右側面板開啟檔案，可以指定證據單元。

## 結構
- `js/config.js`：展示名稱與 repo 連結。連結設為 `null` 就不顯示；離線 Demo 使用故事設定的 `repo`。
- `js/how-it-works.js`：Overview 的流程圖，只有流程與使用的模型。內容是 `js/methods-data.js` 的 `OVERVIEW`，模型名稱和 Methods 頁相同。
- `js/methods-data.js`：Methods 頁的全部內容，平台與 Demo 共用，repo 的 `README.md` 由同一份資料核對。套件版本、預設模型、格式或設定改變時，`tests/web/methods.test.mjs` 會失敗，請一起更新說明。
- `js/data.js`：唯一的資料存取模組，提供即時 API 與內嵌資料兩種來源。
- `js/timeline.js`：把事件整理成畫面狀態，即時與重播共用。
- `js/updates.js`：每 3 秒重新讀取問答與匯入清單，各頁共用。頁面在背景或使用內嵌資料時不輪詢。
- `js/dom.js`：建立 DOM 的唯一入口，字串一律成為文字節點，不使用 `innerHTML`。自動更新使用 `patch()`，保留 focus 與捲動位置；清單項目需要 `data-key`。
- `js/sidebar.js`、`js/panel.js`：側欄與問答歷史，以及所有來源共用的右側面板。
- `js/follow.js`：步驟新增時是否跟著往下捲。只有使用者的操作會改變狀態，內容增加不會。
- `js/run-view.js`、`js/viewer.js`、`js/units.js`：問答過程、原始檔案，以及分批畫出的證據單元清單。
- `js/evidence.js`：Evidence、Markdown 與 Links 的切換，平台的面板與 Demo 共用。看過 Links 再切回來時，選取的單元與捲動位置不變。
- `js/links.js`：link 類型的文字，以及各頁共用的 link 與建立狀態。匯入結束後沒有 `links.finished`，就是還在建立；只有 Sources 會跟著最後一個匯入的事件。
- `js/graph-layout.js`、`js/link-graph.js`：關聯圖的排列與繪圖，檔案的 Links 分頁與整個檔案庫共用。排列不使用亂數，同一份資料每次相同。
- `js/file-links.js`、`js/library-links.js`：一個檔案的 Links 分頁，以及 Sources 的總覽。兩者都有和圖內容相同的清單；圖中的按鈕不在 Tab 的順序內，鍵盤使用清單。
- `js/file-list.js`、`js/files-table.js`：All files 的搜尋、篩選與排序，前者是純函式。匯入資訊來自 `source.import`；沒有這個欄位或數字是 `null` 時顯示「—」並排在最後，`0` 是真正的 0。
- `js/metrics.js`：階段、耗時與 token。模型沒有回報 token 時會標示，不當成 0。
- `js/old-format.js`：舊紀錄的中文摘要在顯示時換成英文，不修改紀錄。
- `js/uploads.js`：上傳佇列與上傳區。一次傳一個檔案，離開 Sources 後仍會繼續。

## 內嵌資料
頁面有 `<script type="application/json" id="iw-export">` 時，不會呼叫 API。內容可以是一個 run 的 export，或合併多個 run：
```
{ "sources": [], "units": [], "assets": [], "links": [], "runs": [{ "run": {}, "events": [] }], "jobs": [{ "job": {}, "events": [] }] }
```
- 可以只收錄一部分內容，沒有收錄的項目會顯示「Not included in the demo」。
- `links` 和 `GET /api/links` 的格式相同。沒有這個欄位時，Links 顯示為沒有提供。
- `assets[].data_url` 與選填的 `sources[].raw_url` 必須是 base64 data URL。
- JSON 內的 `<` 必須寫成 `\u003c`，避免內容提早結束 script 標籤。
- 沒有 `raw_url` 時，影片改以關鍵畫面顯示。
- 單一 HTML 由 `tools/demo/` 產生，說明在 `tools/demo/README.md`。它使用這裡的元件，修改元件後請執行 `npm test`。
