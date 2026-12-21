"""Jupyter server extension: runs the agents and connects them to notebooks."""
from __future__ import annotations

from jupyter_server.utils import url_path_join

from .handlers import OpenHandler, WindowSocket
from .hub import Hub
from .mcp import MCPHandler

_hub = None


def _load_jupyter_server_extension(serverapp):
    global _hub
    _hub = Hub(serverapp)
    base = serverapp.web_app.settings["base_url"]
    serverapp.web_app.add_handlers(".*$", [
        (url_path_join(base, "claude-cell", "ws"), WindowSocket, {"hub": _hub}),
        (url_path_join(base, "claude-cell", "open"), OpenHandler, {"hub": _hub}),
        (url_path_join(base, "claude-cell", "mcp", r"([0-9a-f]+)"), MCPHandler, {"hub": _hub}),
    ])
    serverapp.log.info("claude-cell: agents ready (root %s)", _hub.root)


async def _unload_jupyter_server_extension(serverapp):
    if _hub is not None:
        await _hub.shutdown()


load_jupyter_server_extension = _load_jupyter_server_extension
