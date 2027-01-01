# 示範環境，以及由它的紀錄產生、可以離線開啟的單一 HTML。說明在 README.md。
#   make -C tools/demo env-start env-record ENV_DIR=<目錄> ENV_PORT=8082   # 會呼叫模型
#   make -C tools/demo demo ENV_DIR=<目錄> ENV_PORT=8082                  # 只讀取，不呼叫模型
.PHONY: demo public build check check-data check-page check-realtime env-start env-reset env-stop env-record

# 選用：自己的預設值，例如 STORY、ENV_FILES 與 SOURCE_DIR。
-include local.mk

ROOT = $(abspath ../..)
ENV_PORT ?= 8081
BASE_URL ?= http://127.0.0.1:$(ENV_PORT)
STORY ?= stories/public.json
# 示範環境的檔案清單，以及清單中的路徑從哪裡開始。
ENV_FILES ?= $(ROOT)/examples/environment.json
SOURCE_DIR ?= $(ROOT)/examples/files
# 錄製的上傳與問答，由 env-record 產生。
RECORDING ?= $(ENV_DIR)/recording.json
# 較早的服務，用來讀取 BASE_URL 沒有的問答。
EARLIER_URL ?=
# 評分輸出的 results.json，可以有多個，用來標示每題的驗收結果。
RESULTS ?=
# 預設收錄模型的思考文字，公開版不收錄；THINKING=0 完全不收錄，並輸出到另一個檔案。
THINKING ?=
OUT ?= $(ROOT)/workspace/demo/infoweaver-demo$(if $(filter 0,$(THINKING)),-no-thinking).html
# 檢查時的截圖。
SHOTS ?= $(OUT:.html=-shots)
# 另一個不公開的 HTML。產生公開版時，用來確認沒有它的內容。
PRIVATE ?=
export ENV_PORT ENV_FILES SOURCE_DIR BASE_URL EARLIER_URL STORY RECORDING RESULTS THINKING OUT PRIVATE

demo: build
	$(MAKE) --no-print-directory check

# 公開版：虛構的範例，輸出可以 commit。需要先啟動 examples/ 的服務並完成錄製。
PUBLIC_DIR ?= $(HOME)/.local/share/infoweaver-demo/public-example
PUBLIC_PORT ?= 8085
PUBLIC_RESULTS ?=
# GitHub Pages 使用的 docs/index.html 存在時，直接更新它。
PUBLIC_OUT = $(or $(wildcard $(ROOT)/docs/index.html),$(ROOT)/tools/demo/public/index.html)
PUBLIC = STORY=stories/public.json RECORDING=$(PUBLIC_DIR)/recording.json BASE_URL=http://127.0.0.1:$(PUBLIC_PORT) EARLIER_URL= THINKING= \
	RESULTS="$(PUBLIC_RESULTS)" OUT=$(PUBLIC_OUT) SHOTS=$(ROOT)/workspace/demo/public-shots
public:
	$(MAKE) --no-print-directory demo $(PUBLIC)
public-%:
	$(MAKE) --no-print-directory $* $(PUBLIC)

build:
	node build.mjs

# 依序執行：check-page 會量測反應時間，不能同時重新產生圖片。
check: check-data
	$(MAKE) --no-print-directory check-page

# 和 API 的紀錄比對，並掃描輸出。
check-data:
	node verify.mjs "$(OUT)"

# 用離線的瀏覽器從 file:// 開啟並完整操作。需要先在 tests/web 執行 npm ci。
check-page:
	node $(ROOT)/tests/web/demo-check.mjs "$(OUT)" "$(SHOTS)"

# 以 1× 真實速度完整重播一次，和紀錄的時間比較。需要幾分鐘，所以不包含在 check。
check-realtime:
	node $(ROOT)/tests/web/demo-realtime.mjs "$(OUT)" "$(SHOTS)"

# 獨立的服務與狀態。第一次 env-start 會呼叫模型匯入檔案。
env-start env-reset env-stop: env-%:
	node environment.mjs $*

# 錄製一次真實的上傳與問答，會呼叫模型。
env-record:
	node record.mjs
