"""Install the skill in an empty project, ask a real agent, and check what it did: `make verify-skill-agent`.

Runs on the host, because the agent does. Uses only the standard library. Nothing outside the
temporary project is changed. The agent uses its own login and its own model quota.
"""
import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path

SKILL = Path(__file__).parents[3] / "skills" / "infoweaver"
TOOLS = ("start", "search", "read", "view", "submit")
TIMEOUT = 600  # seconds
# Where each agent looks for skills in a project, and the name it gives to `start`.
FOLDERS = {"codex": ".agents/skills", "claude": ".claude/skills"}
NAMES = {"codex": "codex", "claude": "other"}


@dataclass
class Trace:
    """What the agent did, in order: ("skill", ""), ("command", text) or (tool, result)."""
    steps: list[tuple[str, str]] = field(default_factory=list)
    submitted: str | None = None  # The answer of the last submit.
    final: str = ""


def command(agent: str, prompt: str, url: str) -> list[str]:
    if agent == "codex":
        # The sandbox stays read-only. Only the five tools of this one server are approved beforehand.
        return ["codex", "exec", "--json", "--ephemeral", "--ignore-user-config", "--skip-git-repo-check",
                "--sandbox", "read-only", "--disable", "apps", "--disable", "plugins", "-c", 'web_search="disabled"',
                "-c", f'mcp_servers.infoweaver.url="{url}/mcp"',
                "-c", 'mcp_servers.infoweaver.default_tools_approval_mode="approve"', prompt]
    server = {"mcpServers": {"infoweaver": {"type": "http", "url": f"{url}/mcp"}}}
    allowed = ["Skill(infoweaver)", *(f"mcp__infoweaver__{tool}" for tool in TOOLS)]
    return ["claude", "--print", "--output-format", "stream-json", "--verbose", "--no-session-persistence",
            "--setting-sources", "project", "--strict-mcp-config", "--mcp-config", json.dumps(server),
            "--tools", "Skill", "--allowedTools", ",".join(allowed), "--permission-prompts", "none", "--", prompt]


def read_codex(lines: list[dict], skill_text: str) -> Trace:
    """Codex reads a skill with a shell command. Only the full text in its output counts as loaded."""
    trace = Trace()
    for line in lines:
        item = line.get("item", {})
        if line.get("type") != "item.completed":
            continue
        if item["type"] == "command_execution":
            whole = skill_text.strip() in (item.get("aggregated_output") or "")
            trace.steps.append(("skill", "") if whole else ("command", item.get("command", "")))
        elif item["type"] == "mcp_tool_call" and item["server"] == "infoweaver":
            content = (item.get("result") or {}).get("content") or [{}]
            trace.steps.append((item["tool"], content[0].get("text", "")))
            if item["tool"] == "submit":
                trace.submitted = item["arguments"].get("answer")
        elif item["type"] == "agent_message":
            trace.final = item["text"]
    return trace


def read_claude(lines: list[dict], skill_text: str) -> Trace:
    """Claude Code loads a skill with its Skill tool. Written from its documentation, not tried yet."""
    trace, calls = Trace(), {}
    for line in lines:
        content = line.get("message", {}).get("content")
        for part in content if isinstance(content, list) else []:
            if part.get("type") == "tool_use":
                calls[part["id"]] = part
            elif part.get("type") == "tool_result" and part["tool_use_id"] in calls:
                call, result = calls[part["tool_use_id"]], part.get("content")
                name, failed = call["name"].removeprefix("mcp__infoweaver__"), part.get("is_error")
                text = result if isinstance(result, str) else "".join(p.get("text", "") for p in result or [])
                if name == "Skill" and call["input"].get("skill") == "infoweaver" and not failed:
                    trace.steps.append(("skill", ""))
                elif name in TOOLS:
                    trace.steps.append((name, text))
                    if name == "submit":
                        trace.submitted = call["input"].get("answer")
                else:
                    trace.steps.append(("command", json.dumps(call["input"])[:200]))
        if line.get("type") == "result":
            trace.final = line.get("result") or ""
    return trace


READERS = {"codex": read_codex, "claude": read_claude}


def run_id_of(trace: Trace) -> str | None:
    found = [re.search(r'"run_id":\s*"([a-z0-9]+)"', text) for tool, text in trace.steps if tool == "start"]
    return found[0][1] if found and found[0] else None


def parse(output: str) -> list[dict]:
    """The events in the output. An agent that was stopped can leave half a line behind."""
    events = []
    for text in output.splitlines():
        try:
            event = json.loads(text)
        except ValueError:
            continue
        if isinstance(event, dict):
            events.append(event)
    return events


def error_events(lines: list[dict]) -> list[str]:
    """What the agent itself reported as an error, in order. An agent can recover from some of them."""
    found = []
    for line in lines:
        item = line.get("item") or {}
        if line.get("type") == "error":
            found.append(f"error: {line.get('message')}")
        elif line.get("type") == "turn.failed":
            found.append(f"turn.failed: {(line.get('error') or {}).get('message')}")
        elif line.get("type") == "item.completed" and item.get("type") == "error":
            found.append(f"error: {item.get('message')}")
        elif line.get("type") == "result" and line.get("is_error"):  # Claude Code
            found.append(f"result: {line.get('result') or line.get('subtype')}")
    return found


def run_agent(line: list[str], project: str, kept: Path) -> str:
    """Run the agent once, with its output in `kept`. Returns how it broke off, or "" for a normal end."""
    with (kept / "output.jsonl").open("wb") as output, (kept / "stderr.txt").open("wb") as errors:
        try:
            code = subprocess.run(line, cwd=project, stdin=subprocess.DEVNULL, stdout=output, stderr=errors,
                                  timeout=TIMEOUT).returncode
        except subprocess.TimeoutExpired:
            return f"stopped after {TIMEOUT} seconds"
    return f"exit code {code}" if code else ""


def fetch_export(url: str, run_id: str) -> dict:
    with urllib.request.urlopen(f"{url}/api/runs/{run_id}/export", timeout=60) as response:
        return json.load(response)


def checks(agent: str, trace: Trace, export: dict | None, expect: str, broke_off: str) -> list[tuple[str, bool, str]]:
    """Name, passed, and what was seen. `broke_off` comes from `run_agent`."""
    kinds = [kind for kind, _ in trace.steps]
    first_tool = next((i for i, kind in enumerate(kinds) if kind in TOOLS), len(kinds))
    others = [text for kind, text in trace.steps if kind == "command"]
    run = (export or {}).get("run", {})
    delivered = {unit for event in (export or {}).get("events", []) if event["type"] == "tool.returned"
                 and event["payload"]["tool"] in ("read", "view") and not event["payload"]["error"]
                 for unit in event["payload"]["unit_ids"]}
    known = {unit["id"] for unit in (export or {}).get("units", [])}
    cited = run.get("citations", [])
    bad = [unit for unit in cited if unit not in delivered or unit not in known]
    same = trace.submitted is not None and trace.final.strip() == trace.submitted.strip() == (
        run.get("answer") or "").strip()
    return [
        ("the agent loaded the skill before its first tool call", "skill" in kinds[:first_tool],
         "loaded" if "skill" in kinds else "the skill was never loaded; the MCP tools alone were used" if run
         else "the skill was never loaded"),
        ("it ran no other commands", not others, "; ".join(others)[:300] or "none"),
        ("the run exists and names the agent", run.get("agent") == NAMES[agent], f"agent: {run.get('agent')}"),
        (f"the run ended as {expect}", run.get("status") == expect, f"status: {run.get('status')}"),
        ("every citation was delivered in the run", bool(run) and not bad and (bool(cited) or expect != "answered"),
         f"{len(cited) - len(bad)} of {len(cited)}"),
        ("the agent ended normally", not broke_off, broke_off or "exit code 0"),
        ("the final reply is the submitted answer", same,
         "identical" if same else "no such reply before the agent broke off" if broke_off else "they differ"),
    ]


def install(agent: str, project: Path) -> None:
    shutil.copytree(SKILL, project / FOLDERS[agent] / SKILL.name)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("agent", choices=FOLDERS)
    parser.add_argument("question")
    parser.add_argument("--url", default="http://127.0.0.1:8190")
    parser.add_argument("--expect", choices=["answered", "insufficient"], default="answered")
    parser.add_argument("--log", type=Path, help="keep the agent's own output in this file")
    parser.add_argument("--without-skill", action="store_true", help="do not install it, to see the check fail")
    parser.add_argument("--show-command", action="store_true", help="print the command and stop")
    options = parser.parse_args()
    line = command(options.agent, f"Use InfoWeaver to answer this question: {options.question}", options.url)
    if options.show_command:
        print(subprocess.list2cmdline(line))
        return 0
    with tempfile.TemporaryDirectory(prefix="infoweaver-skill-") as folder:
        if not options.without_skill:
            install(options.agent, Path(folder))
        print(f"{time.strftime('%H:%M:%S')} asking {options.agent}: {options.question}", flush=True)
        started = time.time()
        kept = Path(tempfile.mkdtemp(prefix="infoweaver-output-"))  # Removed only when every check passed.
        broke_off = run_agent(line, folder, kept)
        print(f"{time.strftime('%H:%M:%S')} finished after {time.time() - started:.0f} seconds")
    output = (kept / "output.jsonl").read_text(errors="replace")
    if options.log:
        options.log.write_text(output)
    lines = parse(output)
    if broke_off:
        errors = (kept / "stderr.txt").read_text(errors="replace").strip()
        print(f"\nThe agent broke off: {broke_off}. Its last error events:")
        print("\n".join(f"  {text}" for text in error_events(lines)[-5:]) or "  no error events")
        print(f"The end of its stderr:\n  {errors[-500:] or 'empty'}\n")
    trace = READERS[options.agent](lines, (SKILL / "SKILL.md").read_text())
    run_id = run_id_of(trace)
    print("run:", run_id, "\nsteps:", " > ".join(kind for kind, _ in trace.steps))
    try:
        export = fetch_export(options.url, run_id) if run_id else None
    except OSError:
        print("The platform did not return the run. The agent's output is kept in", kept)
        raise
    print(f"\n{trace.final}\n\ncitations: {export['run']['citations'] if export else None}\n")
    results = checks(options.agent, trace, export, options.expect, broke_off)
    for name, passed, seen in results:
        print("PASS" if passed else "FAIL", f"{name} ({seen})")
    print("Whether the answer is right is for you to judge.")
    if all(passed for _, passed, _ in results):
        shutil.rmtree(kept)
        return 0
    print("The agent's output is kept in", kept)
    return 1


if __name__ == "__main__":
    sys.exit(main())
