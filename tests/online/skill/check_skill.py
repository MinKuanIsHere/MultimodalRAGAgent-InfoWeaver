"""Checks SKILL.md against the running service. Needs no model: `make verify-skill`.

    python -m tests.online.skill.check_skill SKILL_DIR SERVICE_URL
"""
import asyncio
import json
import re
import sys
from pathlib import Path
from typing import Any

from mcp import Client

from infoweaver.online.provider import IDLE_LIMIT

SEARCH = "燈籠"  # Finds text and pictures in the sample data of `make seed`.


def format_problems(folder: str, text: str) -> list[str]:
    """What the agents would refuse or misread. The rules are those of agentskills.io/specification."""
    match = re.match(r"---\n(.*?)\n---\n(.*)", text, re.DOTALL)
    if not match:
        return ["SKILL.md must start with a frontmatter block between --- lines"]
    problems, fields = [], {}
    for line in match[1].splitlines():
        key, colon, value = line.partition(": ")
        if not colon or not re.fullmatch(r"[a-z-]+", key):
            problems.append(f"the frontmatter line is not `key: value`: {line[:60]}")
        elif ": " in value or " #" in value or value[:1] in "\"'[{>|&*!%@`":
            problems.append(f"the value of {key} is not plain YAML text")
        fields[key] = value.strip()
    name, description = fields.get("name", ""), fields.get("description", "")
    if not re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", name) or len(name) > 64:
        problems.append(f"the name {name!r} must be lower case letters, digits and hyphens")
    if name != folder:
        problems.append(f"the name {name!r} must equal the folder name {folder!r}")
    if not 1 <= len(description) <= 1024:
        problems.append("the description must have 1 to 1024 characters")
    if not match[2].strip():
        problems.append("there are no instructions")
    return problems


def names_in(value: Any) -> set[str]:
    """Every key in a JSON value, at any depth."""
    if isinstance(value, dict):
        return set(value).union(*map(names_in, value.values()))
    return set().union(*map(names_in, value)) if isinstance(value, list) else set()


def names_in_schema(schema: Any) -> set[str]:
    """The parameters of a tool and the values they may take."""
    if isinstance(schema, list):
        return set().union(*map(names_in_schema, schema))
    if not isinstance(schema, dict):
        return set()
    own = set(schema.get("properties", {})) | {v for v in schema.get("enum", []) if isinstance(v, str)}
    return own.union(*map(names_in_schema, schema.values()))


def content_problems(text: str, tools: dict[str, dict], results: list[Any], idle_minutes: int) -> list[str]:
    """Names in `backticks` that the service does not have, and tools the skill forgets."""
    body = re.sub(r"```.*?```", "", text, flags=re.DOTALL)
    mentioned = {name for name in re.findall(r"`([^`]+)`", body) if re.fullmatch(r"[a-z][a-z0-9_]*", name)}
    known = set(tools).union(*map(names_in_schema, tools.values()), *map(names_in, results))
    problems = [f"SKILL.md mentions `{name}`, which the MCP server does not have" for name in sorted(mentioned - known)]
    problems += [f"SKILL.md does not mention the tool `{name}`" for name in tools if name not in mentioned]
    for minutes in re.findall(r"(\d+) minutes", body):
        if int(minutes) != idle_minutes:
            problems.append(f"SKILL.md says {minutes} minutes, but idle runs end after {idle_minutes}")
    return problems


async def use_every_tool(client: Client) -> list[Any]:
    """One run from start to submit. Returns all results."""
    results = []

    async def call(name: str, **arguments) -> Any:
        answer = await client.call_tool(name, arguments)
        if answer.is_error:
            raise RuntimeError(f"{name} failed: {answer.content[0].text}")
        results.append(json.loads(answer.content[0].text))
        if name == "view" and [part.type for part in answer.content] != ["text", "image"]:
            raise RuntimeError("view did not return a picture")
        return results[-1]

    run_id = (await call("start", question="Which lanterns are shown?", agent="other"))["run_id"]
    hits = (await call("search", run_id=run_id, query=SEARCH, limit=20))["hits"]
    picture = next((hit["id"] for hit in hits if hit["asset_id"]), None)
    words = next((hit["id"] for hit in hits if not hit["asset_id"]), None)
    if not picture or not words:
        raise RuntimeError("the library is not the sample data: run `make verify-skill`")
    await call("read", run_id=run_id, unit_id=words, after=1)
    await call("view", run_id=run_id, unit_id=picture)
    done = await call("submit", run_id=run_id, answer=f"See [{words}] and [{picture}].", citations=[words, picture])
    if not done["accepted"]:
        raise RuntimeError(f"submit was not accepted: {done}")
    return results


async def main(folder: Path, url: str) -> int:
    text = (folder / "SKILL.md").read_text()
    failed = 0

    def report(name: str, problems: list[str]) -> None:
        nonlocal failed
        failed += bool(problems)
        print("FAIL" if problems else "PASS", name)
        for problem in problems:
            print("     -", problem)

    report("the format of SKILL.md", format_problems(folder.name, text))
    async with Client(f"{url}/mcp") as client:
        listed = (await client.list_tools()).tools
        tools = {tool.name: tool.input_schema for tool in listed}
        # Optional parts of a result, such as `related`, may not occur in the sample data. The tools describe them.
        described = {name: None for tool in listed for name in re.findall(r"`([a-z_]+)`", tool.description)}
        try:
            results = await use_every_tool(client)
            report("start, search, read, view and submit over MCP", [])
        except RuntimeError as exc:
            results = []
            report("start, search, read, view and submit over MCP", [str(exc)])
    report("the tools, parameters and limits in SKILL.md exist",
           content_problems(text, tools, [*results, described], IDLE_LIMIT.seconds // 60))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main(Path(sys.argv[1]), sys.argv[2])))
