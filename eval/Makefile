.PHONY: all library questions prepare control showcase set dev judge-check judge summary rehearsal held-out test

# One measurement: raw answers, truths and traces go to workspace/eval/NAME (git-ignored).
# Not `?=`: some systems set NAME in the environment.
NAME = measurement
# Optional: your own defaults, such as QUESTIONS and JUDGE_CLIENT.
-include local.mk
export QUESTIONS JUDGE_CLIENT
ROOT := $(abspath $(CURDIR)/..)
MEASURE = python3 measure.py --name $(NAME)

# Used only by `judge`. Compose hands the key to the container; nothing else reads it.
ENV_FILE ?= $(or $(wildcard $(HOME)/.config/infoweaver-demo/.env),/dev/null)
export PORT = 8186
export DATA_DIR = $(ROOT)/workspace/eval/$(NAME)/judge-mounts/data
export STATE_DIR = $(ROOT)/workspace/eval/$(NAME)/judge-mounts/state
export HOST_UID := $(shell id -u)
export HOST_GID := $(shell id -g)
# The folder name as Compose accepts it, the same as in ../Makefile.
FOLDER := $(shell basename "$$(cd .. && pwd -P)" | LC_ALL=C tr A-Z a-z | LC_ALL=C tr -c 'a-z0-9_\n-' '-')
COMPOSE = docker compose --project-directory $(ROOT) --project-name infoweaver-$(FOLDER)-judge \
	--env-file $(ENV_FILE)
JUDGE_RUN = $(COMPOSE) run --rm --no-deps -T -e JUDGE_MODEL app python -

# Steps continue where they stopped. A question that was asked is never asked again.
all: judge-check prepare control dev judge summary

# Another library: one showcase question and the development questions on the service at DEV_API.
library: judge-check showcase dev judge summary

# The questions of a file (SET) on the service at DEV_API. The judge is checked after `set`, which copies the file.
questions: set judge summary

prepare control showcase set dev summary:
	$(MEASURE) $@

# Scores the reference answers and wrong answers, to see whether the judge can be used.
judge-check:
	mkdir -p "$(DATA_DIR)" "$(STATE_DIR)"
	$(MEASURE) judge-input check | $(JUDGE_RUN) | $(MEASURE) judge-save check

judge: judge-check
	$(MEASURE) judge-input answers | $(JUDGE_RUN) | $(MEASURE) judge-save answers
	$(COMPOSE) down

# Questions whose content nobody may see: only totals are shown. The rehearsal goes the same
# way with two development questions. `held-out` runs once; again, it only continues.
# The judge's own output names single answers, so it is thrown away.
BLIND = python3 measure.py --blind $@
rehearsal held-out:
	mkdir -p "$(DATA_DIR)" "$(STATE_DIR)"
	@$(BLIND) judge-input check | $(JUDGE_RUN) 2>/dev/null | $(BLIND) judge-save check
	@$(BLIND) run
	@$(BLIND) judge-input answers | $(JUDGE_RUN) 2>/dev/null | $(BLIND) judge-save answers
	@$(COMPOSE) down 2>/dev/null
	@$(BLIND) summary

test:
	python3 -m unittest -v test_measure
