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
        (url_path_join(base, "cellmate", "ws"), WindowSocket, {"hub": _hub}),
        (url_path_join(base, "cellmate", "open"), OpenHandler, {"hub": _hub}),
        (url_path_join(base, "cellmate", "mcp", r"([0-9a-f]+)"), MCPHandler, {"hub": _hub}),
    ])
    serverapp.log.info("cellmate: agents ready (root %s)", _hub.root)

    # jupyter_server calls stop hooks only for ExtensionApps, not module extensions like
    # this one, so run ours from the server's own cleanup: it closes the agent CLIs
    # (which run in their own process groups) and removes their private config dirs
    original = serverapp.cleanup_extensions

    async def cleanup_extensions():
        try:
            await _hub.shutdown()
        except Exception:  # noqa: BLE001 - never block the server's own shutdown
            serverapp.log.exception("cellmate: shutdown failed")
        await original()

    serverapp.cleanup_extensions = cleanup_extensions


load_jupyter_server_extension = _load_jupyter_server_extension
