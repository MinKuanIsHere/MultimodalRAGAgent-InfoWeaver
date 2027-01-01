"""The tools over MCP. A thin layer: it turns results into content and holds no state, so clients can reconnect."""
from mcp.server.lowlevel import Server
from mcp.types import (CallToolRequestParams, CallToolResult, ImageContent, ListToolsResult, TextContent, Tool)

from .guide import GUIDE
from .interface import ToolError, ViewResult
from .tools import ARGS, DESCRIPTIONS, Tools

START_FIRST = "\n\nCall start once per question. Pass the run_id it returns to every other tool."


def create_server(tools: Tools) -> Server:
    async def list_tools(ctx, params) -> ListToolsResult:
        return ListToolsResult(tools=[
            Tool(name=name, description=DESCRIPTIONS[name], input_schema=args.model_json_schema())
            for name, args in ARGS.items()])

    async def call_tool(ctx, params: CallToolRequestParams) -> CallToolResult:
        try:
            result = await tools.dispatch(params.name, params.arguments or {})
        except ToolError as exc:
            return CallToolResult(content=[TextContent(text=str(exc))], is_error=True)
        if not isinstance(result, ViewResult):
            return CallToolResult(content=[TextContent(text=result.model_dump_json())])
        # Only `content` is filled in: clients that prefer structured content would not show the picture.
        return CallToolResult(content=[TextContent(text=result.model_dump_json(exclude={"data"})),
                                       ImageContent(data=result.data, mime_type=result.media_type)])

    return Server("infoweaver", instructions=GUIDE + START_FIRST, on_list_tools=list_tools, on_call_tool=call_tool)
