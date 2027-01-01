.PHONY: up down restart health logs links test seed verify-skill verify-skill-agent

PORT ?= 8080
DATA_DIR ?= $(HOME)/.local/share/infoweaver-demo/data
STATE_DIR ?= $(CURDIR)/state/$(PORT)

# The settings file names the model service; settings.example shows what it can hold.
# Without it the service starts with models disabled.
ENV_FILE ?= $(or $(wildcard $(HOME)/.config/infoweaver-demo/.env),/dev/null)

# One project per worktree and port, so instances never touch each other.
# Compose accepts only lower-case letters, digits, - and _ in a project name.
FOLDER := $(shell basename "$$(pwd -P)" | LC_ALL=C tr A-Z a-z | LC_ALL=C tr -c 'a-z0-9_\n-' '-')
PROJECT = infoweaver-$(FOLDER)-$(PORT)
export PORT DATA_DIR STATE_DIR
export HOST_UID := $(shell id -u)
export HOST_GID := $(shell id -g)
COMPOSE = docker compose --project-name $(PROJECT) --env-file $(ENV_FILE)
TOOL_RUN = docker run --rm --network none --user $(HOST_UID):$(HOST_GID) \
	-v "$(CURDIR)/infoweaver:/app/infoweaver:ro"

SEED_DIR = $(STATE_DIR)/seed

# Creating the mounted directories first keeps Docker from creating them as root.
up:
	mkdir -p "$(DATA_DIR)" "$(STATE_DIR)"
	$(COMPOSE) up -d --build --wait --wait-timeout 120

down:
	$(COMPOSE) down

# Code is mounted, so a restart is enough to pick up changes.
restart:
	$(COMPOSE) restart

health:
	$(COMPOSE) ps
	curl -fsS --retry 10 --retry-delay 1 --retry-all-errors http://127.0.0.1:$(PORT)/api/health && echo

logs:
	$(COMPOSE) logs -f --tail 100

# Links the files of the running service again. Imports do this by themselves.
links:
	$(COMPOSE) exec -T app python -m infoweaver.offline.links

test:
	$(COMPOSE) build -q
	$(TOOL_RUN) -v "$(CURDIR)/tests:/app/tests:ro" $(PROJECT)-app python -m pytest $(ARGS)

# Fictional data in its own data and state directories, served on the same PORT.
# `make up` switches back to the real ones.
seed:
	mkdir -p "$(SEED_DIR)/data" "$(SEED_DIR)/state"
	$(COMPOSE) build -q
	$(COMPOSE) stop
	$(TOOL_RUN) -v "$(SEED_DIR):/seed" -v "$(CURDIR)/tests/fixtures:/fixtures" \
		$(PROJECT)-app python -m infoweaver.api.seed /seed /fixtures/seed_run_export.json
	$(MAKE) up DATA_DIR="$(SEED_DIR)/data" STATE_DIR="$(SEED_DIR)/state"

# A port of its own, because `seed` replaces the data that is served on its port.
SKILL_PORT ?= 8190
SKILL_DIR ?= $(CURDIR)/skills/infoweaver
URL ?= http://127.0.0.1:$(SKILL_PORT)
AGENT ?= codex
EXPECT ?= answered
QUESTION ?= 停電時要換上哪一種燈籠？需要幾顆電池？影片裡示範的是同一種嗎？
SKILL_APP = infoweaver-$(FOLDER)-$(SKILL_PORT)-app

# Checks the skill against a service with the sample data. Needs no model.
verify-skill:
	$(MAKE) seed PORT=$(SKILL_PORT) STATE_DIR="$(CURDIR)/state/$(SKILL_PORT)"
	docker run --rm --network container:$(SKILL_APP)-1 --user $(HOST_UID):$(HOST_GID) \
		-v "$(CURDIR)/infoweaver:/app/infoweaver:ro" -v "$(CURDIR)/tests:/app/tests:ro" \
		-v "$(SKILL_DIR):/skills/$(notdir $(SKILL_DIR)):ro" $(SKILL_APP) \
		python -m tests.online.skill.check_skill /skills/$(notdir $(SKILL_DIR)) http://127.0.0.1:8080

# Asks a real agent (codex or claude) on the service at URL. Uses the agent's login and quota.
verify-skill-agent: export QUESTION := $(QUESTION)
verify-skill-agent:
	python3 tests/online/skill/ask_agent.py $(AGENT) "$$QUESTION" --url $(URL) --expect $(EXPECT) $(ARGS)
