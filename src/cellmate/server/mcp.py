"""The agents' notebook tools as an MCP server (streamable HTTP, plain JSON
responses), served by Jupyter at /cellmate/mcp/<token>. The token is per
notebook session, unguessable, and only ever written to a private file (Claude)
or a pipe (agy); requests must come from this machine."""
from __future__ import annotations

import json

from tornado import web

from .prompts import TOOLS


class MCPHandler(web.RequestHandler):
    def initialize(self, hub):
        self.hub = hub

    def check_xsrf_cookie(self):  # not a browser endpoint: authorized by the token
        pass

    def prepare(self):
        # keep the token out of the server log (Jupyter logs the URI of every 4xx, and
        # agents probe with GET, which gets a 405)
        self.request.uri = self.request.path = self.request.path.rsplit("/", 1)[0] + "/<token>"
        if self.request.remote_ip not in ("127.0.0.1", "::1"):
            raise web.HTTPError(403)

    def get(self, token):  # no server-initiated stream
        self.set_status(405)

    def delete(self, token):
        self.set_status(200 if token in self.hub.by_token else 404)

    async def post(self, token):
        session = self.hub.by_token.get(token)
        if session is None:
            raise web.HTTPError(404)
        try:
            msg = json.loads(self.request.body or b"null")
        except ValueError:
            raise web.HTTPError(400) from None
        if isinstance(msg, list):
            out = [r for r in [await self._handle(session, m) for m in msg] if r]
            return self._reply(out) if out else self.set_status(202)
        resp = await self._handle(session, msg)
        if isinstance(msg, dict) and msg.get("method") == "initialize":
            self.set_header("Mcp-Session-Id", token)
        return self._reply(resp) if resp else self.set_status(202)

    def _reply(self, body):
        self.set_header("Content-Type", "application/json")
        self.finish(json.dumps(body))

    async def _handle(self, session, msg):
        if not isinstance(msg, dict) or msg.get("id") is None:
            return None  # notification
        mid, method = msg["id"], msg.get("method")

        def ok(result):
            return {"jsonrpc": "2.0", "id": mid, "result": result}

        if method == "initialize":
            return ok({"protocolVersion": (msg.get("params") or {}).get("protocolVersion", "2025-06-18"),
                       "capabilities": {"tools": {}},
                       "serverInfo": {"name": "notebook", "version": "0.3"}})
        if method == "ping":
            return ok({})
        if method == "tools/list":
            return ok({"tools": getattr(session, "mcp_tools", TOOLS)})
        if method == "tools/call":
            p = msg.get("params") or {}
            args = p.get("arguments") or {}
            if not isinstance(args, dict):
                return ok({"isError": True, "content": [{"type": "text", "text": "arguments must be an object"}]})
            return ok(await session.call_tool(p.get("name"), args))
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"unknown method {method}"}}
