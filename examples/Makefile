# The example files and their recording. See README.md.
.PHONY: files verify start record measure stop

ENV_DIR ?= $(HOME)/.local/share/infoweaver-demo/public-example
ENV_PORT ?= 8085
ENV_FILES = $(CURDIR)/environment.json
SOURCE_DIR = $(CURDIR)/files
# Model calls. `start` and `record` stop at this number. `measure` does not know about the imports, so give it the rest.
MAX_CALLS ?= 100
# Not `?=`: some systems set NAME in the environment.
NAME = public-example
# Calls that `measure` keeps free for each run in progress and for the judge.
RUN_RESERVE ?= 35
JUDGE_RESERVE ?= 20
export ENV_DIR ENV_PORT ENV_FILES SOURCE_DIR MAX_CALLS RUN_RESERVE JUDGE_RESERVE

# Makes the files again. Needs `npm ci` in build/, ffmpeg with flite, and Chromium.
files:
	cd build && node build.mjs && node verify.mjs

verify:
	cd build && node verify.mjs

# Imports the files that are not uploaded later. Calls the models the first time.
start stop:
	$(MAKE) --no-print-directory -C ../tools/demo env-$@

# Uploads three files and asks the first question, once.
record:
	node record.mjs

# Asks every question until it has three runs, and compares them with questions.json.
measure:
	SET=$(CURDIR)/questions.json DEV_API=http://127.0.0.1:$(ENV_PORT) $(MAKE) --no-print-directory -C ../eval questions NAME=$(NAME)
