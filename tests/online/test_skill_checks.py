"""The skill checks must fail when something is wrong. These tests use small made-up skills and traces."""
import json
import sys

import pytest

from infoweaver.online.tools import ARGS
from tests.online.skill import ask_agent
from tests.online.skill.ask_agent import checks, command, error_events, read_claude, read_codex, run_id_of
from tests.online.skill.check_skill import content_problems, format_problems

GOOD = """---
name: sample
description: Answers questions about files.
---
Call `start`, then `search`, `read` and `view` with a `region`, and `submit`. Your agent is `codex`.
A result can have a `notice`. Runs end after 30 minutes.
"""
TOOLS = {name: args.model_json_schema() for name, args in ARGS.items()}
RESULTS = [{"hits": [{"id": "x"}], "notice": "degraded"}]


def test_a_correct_skill_has_no_problems():
    assert format_problems("sample", GOOD) == []
    assert content_problems(GOOD, TOOLS, RESULTS, 30) == []


@pytest.mark.parametrize("old, new, problem", [
    ("---\nname", "name", "must start with a frontmatter"), ("name: sample", "name: Sample", "lower case"),
    ("name: sample", "name: other", "equal the folder name"), ("description: Answers", "about: Answers", "1 to 1024"),
    ("Answers questions", "Answers: questions", "not plain YAML"), ("Answers", "A" * 1100, "1 to 1024"),
    ("name: sample", "name sample", "not `key: value`")])
def test_format_problems_are_found(old, new, problem):
    assert any(problem in found for found in format_problems("sample", GOOD.replace(old, new, 1)))


@pytest.mark.parametrize("old, new, problem", [
    ("`view`", "`view`, `measure`", "mentions `measure`"), ("`region`", "`zoom`", "mentions `zoom`"),
    ("`codex`", "`robot`", "mentions `robot`"), ("`submit`", "submit", "does not mention the tool `submit`"),
    ("30 minutes", "45 minutes", "says 45 minutes")])
def test_names_the_server_does_not_have_are_found(old, new, problem):
    [found] = content_problems(GOOD.replace(old, new), TOOLS, RESULTS, 30)
    assert problem in found


# --- what a real agent did

def tool(name, result, **arguments):
    return {"type": "item.completed", "item": {
        "type": "mcp_tool_call", "server": "infoweaver", "tool": name, "arguments": arguments,
        "result": {"content": [{"type": "text", "text": json.dumps(result)}]}}}


def shell(text, output):
    return {"type": "item.completed", "item": {"type": "command_execution", "command": text,
                                               "aggregated_output": output}}


READ_SKILL = shell("cat .agents/skills/sample/SKILL.md", GOOD)
CALLS = [tool("start", {"run_id": "abc123"}), tool("read", {}), tool("submit", {"accepted": True}, answer="Two [u-1].")]
FINAL = {"type": "item.completed", "item": {"type": "agent_message", "text": "Two [u-1]."}}


def export(**changes):
    run = {"agent": "codex", "status": "answered", "answer": "Two [u-1].", "citations": ["u-1"], **changes}
    return {"run": run, "units": [{"id": "u-1"}, {"id": "u-2"}], "events": [
        {"type": "tool.returned", "payload": {"tool": "read", "error": None, "unit_ids": ["u-1"]}},
        {"type": "tool.returned", "payload": {"tool": "search", "error": None, "unit_ids": ["u-2"]}}]}


def failed(lines, exported, expect="answered"):
    results = checks("codex", read_codex(lines, GOOD), exported, expect, "")
    return [name for name, passed, _ in results if not passed]


def test_a_run_that_followed_the_skill_passes():
    lines = [READ_SKILL, *CALLS, FINAL]
    assert run_id_of(read_codex(lines, GOOD)) == "abc123"
    assert failed(lines, export()) == []


LOADED = "the agent loaded the skill before its first tool call"


@pytest.mark.parametrize("before, after", [
    ([], []), ([shell("cat SKILL.md", "No such file")], []), ([shell("head -3 SKILL.md", GOOD[:60])], []),
    ([], [READ_SKILL])])
def test_tools_without_the_skill_are_told_apart(before, after):
    assert LOADED in failed([*before, *CALLS, *after, FINAL], export())


@pytest.mark.parametrize("lines, exported, problem", [
    ([READ_SKILL, shell("ls /", "bin"), *CALLS, FINAL], export(), "it ran no other commands"),
    ([READ_SKILL, *CALLS, FINAL], export(agent="other"), "the run exists and names the agent"),
    ([READ_SKILL, *CALLS, FINAL], export(status="failed"), "the run ended as answered"),
    ([READ_SKILL, *CALLS, FINAL], export(citations=["u-2"]), "every citation was delivered in the run"),
    ([READ_SKILL, *CALLS, FINAL], export(citations=[]), "every citation was delivered in the run"),
    ([READ_SKILL, *CALLS], export(), "the final reply is the submitted answer")])
def test_each_mistake_is_found(lines, exported, problem):
    assert failed(lines, exported) == [problem]


def test_an_agent_that_never_started_a_run_fails():
    assert len(failed([READ_SKILL, FINAL], None)) == 4


# --- the whole command, with a small program in place of the agent

ENDED, SAME = "the agent ended normally", "the final reply is the submitted answer"
RETRY = {"type": "error", "message": "Reconnecting... 1/5"}
BROKEN = [{"type": "error", "message": "stream closed"},
          {"type": "turn.failed", "error": {"message": "stream closed for good"}}]


@pytest.fixture
def verify(tmp_path, monkeypatch, capsys):
    """Run `main` with an agent that prints these lines and then runs `end`."""
    skill = tmp_path / "sample"
    skill.mkdir()
    (skill / "SKILL.md").write_text(GOOD)
    kept = tmp_path / "kept"
    kept.mkdir()
    monkeypatch.setattr(ask_agent, "SKILL", skill)
    monkeypatch.setattr(ask_agent.tempfile, "tempdir", str(kept))
    monkeypatch.setattr(ask_agent, "fetch_export", lambda url, run_id: export())
    calls = []

    def run(lines, end="", tail=""):
        text = "".join(json.dumps(line) + "\n" for line in lines) + tail
        program = f"import sys, time; sys.stdout.write({text!r}); sys.stdout.flush(); {end}"
        monkeypatch.setattr(ask_agent, "command", lambda *_: calls.append(1) or [sys.executable, "-c", program])
        monkeypatch.setattr(sys, "argv", ["ask_agent", "codex", "How many?"])
        code = ask_agent.main()
        assert calls == [1]  # Never tried again.
        printed = capsys.readouterr().out
        failures = [line for line in printed.splitlines() if line.startswith("FAIL")]
        return code, printed, failures, [path for path in kept.rglob("*") if path.is_file()], text
    return run


def test_a_good_run_keeps_no_output(verify):
    code, printed, failures, kept, _ = verify([READ_SKILL, RETRY, *CALLS, FINAL])
    assert (code, failures, kept) == (0, [], [])
    assert f"PASS {ENDED}" in printed and "Reconnecting" not in printed


def test_an_agent_that_breaks_off_shows_its_error_events(verify):
    code, printed, failures, kept, text = verify(
        [READ_SKILL, *CALLS, *BROKEN], "sys.stderr.write('Reading additional input'); sys.exit(1)")
    assert code == 1
    assert "error: stream closed\n" in printed and "turn.failed: stream closed for good\n" in printed
    assert failures == [f"FAIL {ENDED} (exit code 1)", f"FAIL {SAME} (no such reply before the agent broke off)"]
    assert {path.name: path.read_text() for path in kept} == {
        "output.jsonl": text, "stderr.txt": "Reading additional input"}
    assert str(kept[0].parent) in printed


def test_an_exit_code_alone_fails_even_if_the_reply_is_right(verify):
    code, printed, failures, kept, _ = verify([READ_SKILL, *CALLS, FINAL], "sys.exit(3)")
    assert (code, failures, len(kept)) == (1, [f"FAIL {ENDED} (exit code 3)"], 2)
    assert "no error events" in printed


def test_an_agent_that_takes_too_long_is_stopped(verify, monkeypatch):
    monkeypatch.setattr(ask_agent, "TIMEOUT", 1)
    code, printed, failures, kept, text = verify([READ_SKILL, *CALLS, RETRY], "time.sleep(30)", tail='{"type": "it')
    assert code == 1
    assert failures[0] == f"FAIL {ENDED} (stopped after 1 seconds)" and len(failures) == 2
    assert "error: Reconnecting... 1/5" in printed
    assert text in [path.read_text() for path in kept]


def test_another_reply_is_not_mistaken_for_a_broken_agent(verify):
    other = {"type": "item.completed", "item": {"type": "agent_message", "text": "Two, I think."}}
    code, printed, failures, kept, _ = verify([READ_SKILL, *CALLS, other])
    assert (code, failures, len(kept)) == (1, [f"FAIL {SAME} (they differ)"], 2)
    assert f"PASS {ENDED}" in printed


def test_the_output_is_kept_when_the_platform_cannot_be_reached(verify, monkeypatch, tmp_path):
    def unreachable(url, run_id):
        raise OSError("connection refused")
    monkeypatch.setattr(ask_agent, "fetch_export", unreachable)
    with pytest.raises(OSError):
        verify([READ_SKILL, *CALLS, FINAL])
    assert list((tmp_path / "kept").rglob("output.jsonl"))


def test_error_events_of_both_agents_are_found():
    item = {"type": "item.completed", "item": {"type": "error", "message": "falling back"}}
    result = {"type": "result", "is_error": True, "subtype": "error_max_turns"}
    assert error_events([READ_SKILL, item, *BROKEN, FINAL, {"type": "result", "result": "Two."}, result]) == [
        "error: falling back", "error: stream closed", "turn.failed: stream closed for good", "result: error_max_turns"]


def test_insufficient_needs_no_citation():
    assert failed([READ_SKILL, *CALLS, FINAL], export(status="insufficient", citations=[]), "insufficient") == []


def test_the_skill_tool_of_claude_code_is_recognised():
    def turn(role, **part):
        return {"type": role, "message": {"content": [part]}}
    lines = [turn("assistant", type="tool_use", id="1", name="Skill", input={"skill": "infoweaver"}),
             turn("user", type="tool_result", tool_use_id="1", content="Launching skill"),
             turn("assistant", type="tool_use", id="2", name="mcp__infoweaver__submit", input={"answer": "Two."}),
             turn("user", type="tool_result", tool_use_id="2", content=[{"type": "text", "text": "{}"}]),
             {"type": "result", "result": "Two."}]
    trace = read_claude(lines, GOOD)
    assert [kind for kind, _ in trace.steps] == ["skill", "submit"]
    assert trace.submitted == trace.final == "Two."


@pytest.mark.parametrize("agent", ["codex", "claude"])
def test_no_command_turns_safety_checks_off(agent):
    line = " ".join(command(agent, "q", "http://127.0.0.1:1"))
    assert not any(word in line for word in ("dangerously", "bypass", "yolo", "full-access", "workspace-write"))
