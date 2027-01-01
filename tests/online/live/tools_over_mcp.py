"""The same steps over MCP and over HTTP, on the running service with the sample library. Uses no agent model.

Run it inside the service container: `docker exec -i CONTAINER python - < tools_over_mcp.py`
"""
import asyncio
import json

import httpx
from mcp import Client

BASE = "http://127.0.0.1:8080"
QUESTION = "營地照片裡的安全旗在帳篷的哪一側？"


async def steps(call) -> list[dict]:
    started = await call("start", {"question": QUESTION, "agent": "other"})
    run = {"run_id": started["run_id"]}
    found = await call("search", {**run, "query": "營地照片 帳篷 安全旗", "kinds": ["image"]})
    unit_id = found["hits"][0]["id"]
    read = await call("read", {**run, "unit_id": unit_id})
    view = await call("view", {**run, "unit_id": unit_id, "region": [300, 200, 5000, 300]})
    submitted = await call("submit", {**run, "answer": f"左側 [{unit_id}]。", "citations": [unit_id]})
    return [started["limits"], found, read, view, submitted]


async def main() -> None:
    async with Client(f"{BASE}/mcp") as client:
        async def over_mcp(name, arguments):
            result = await client.call_tool(name, arguments)
            assert not result.is_error, result.content
            value = json.loads(result.content[0].text)
            if name == "view":
                value["data"] = result.content[1].data
            print(f"{name:7}", [type(part).__name__ for part in result.content], result.content[0].text[:230])
            return value
        by_mcp = await steps(over_mcp)
    async with httpx.AsyncClient(base_url=BASE, timeout=60) as http:
        async def over_http(name, arguments):
            return (await http.post(f"/api/tools/{name}", json=arguments)).raise_for_status().json()
        by_http = await steps(over_http)
    print("MCP and HTTP results are identical:", by_mcp == by_http)


asyncio.run(main())
