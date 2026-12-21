"""Tiny MCP server (streamable HTTP, plain-JSON responses) exposing run_python.

It runs in a background thread inside the kernel. Tool calls are handed to the
kernel's main thread through a queue, because IPython and matplotlib must run
there; the HTTP thread waits for the answer.
"""
from __future__ import annotations

import json
import queue
import secrets
import threading
from concurrent.futures import Future
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOOL = {
    "name": "run_python",
    "description": (
        "Execute Python code in the researcher's live Jupyter/IPython kernel. "
        "State persists between calls and is shared with the researcher, who sees "
        "the code and its output as it runs. IPython syntax (%magics, !shell) works. "
        "Returns stdout/stderr, rich outputs, the last expression's value, "
        "tracebacks, and images of figures."
    ),
    "inputSchema": {
        "type": "object",
        "properties": {"code": {"type": "string", "description": "Python code to run."}},
        "required": ["code"],
        "additionalProperties": False,
    },
}


class _Server(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        # The client hung up (e.g. the turn was interrupted). Nothing to report,
        # and printing here would leak a traceback into whatever cell is running.
        pass


class KernelBridge:
    """Serves run_python on http://127.0.0.1:<random port>/mcp/<random token>."""

    def __init__(self, events: "queue.Queue"):
        self.events = events  # main-thread queue receives ("tool", code, Future)
        self.token = secrets.token_urlsafe(24)
        self.path = f"/mcp/{self.token}"
        bridge = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _send(self, code, body=None, headers=()):
                data = b"" if body is None else json.dumps(body).encode()
                self.send_response(code)
                for k, v in headers:
                    self.send_header(k, v)
                if body is not None:
                    self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):  # no server-initiated SSE stream
                self._send(405)

            def do_DELETE(self):
                self._send(200 if self.path == bridge.path else 404)

            def do_POST(self):
                if self.path != bridge.path:
                    return self._send(404)
                n = int(self.headers.get("Content-Length") or 0)
                try:
                    msg = json.loads(self.rfile.read(n))
                except ValueError:
                    return self._send(400)
                if isinstance(msg, list):
                    out = [r for r in (bridge.handle(m) for m in msg) if r]
                    return self._send(200, out) if out else self._send(202)
                resp = bridge.handle(msg)
                hdr = [("Mcp-Session-Id", bridge.token)] if msg.get("method") == "initialize" else []
                return self._send(200, resp, hdr) if resp else self._send(202)

        self.server = _Server(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}{self.path}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def handle(self, msg: dict):
        mid, method = msg.get("id"), msg.get("method")
        if mid is None:  # notification
            return None

        def ok(result):
            return {"jsonrpc": "2.0", "id": mid, "result": result}

        if method == "initialize":
            return ok({
                "protocolVersion": (msg.get("params") or {}).get("protocolVersion", "2025-06-18"),
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "jupyter-kernel", "version": "0.2"},
            })
        if method == "ping":
            return ok({})
        if method == "tools/list":
            return ok({"tools": [TOOL]})
        if method == "tools/call":
            p = msg.get("params") or {}
            code = (p.get("arguments") or {}).get("code")
            if p.get("name") != "run_python" or not isinstance(code, str) or not code.strip():
                return ok({"isError": True,
                           "content": [{"type": "text", "text": "Expected run_python with {code: str}"}]})
            fut: Future = Future()
            self.events.put(("tool", code, fut))
            content, failed = fut.result()  # set by the kernel's main thread
            return ok({"isError": failed, "content": content})
        return {"jsonrpc": "2.0", "id": mid,
                "error": {"code": -32601, "message": f"unknown method {method}"}}

    def close(self):
        self.server.shutdown()
