"""Claude Code (your Claude subscription) as a persistent `claude -p` process in
stream-json mode: one process per notebook conversation, one user message per turn."""
from __future__ import annotations

import asyncio
import json
import os
import shutil
import tempfile
import time

from ..prompts import TOOL_NAMES
from . import AgentError, child_env

READONLY_TOOLS = ["Read", "Glob", "Grep", "WebSearch", "WebFetch"]
LIMIT = 64 * 1024 * 1024  # stream-json lines carry tool results with images


def available() -> bool:
    return shutil.which("claude") is not None


class ClaudeCode:
    name, label = "claude", "Claude"

    def __init__(self, cwd: str, mcp_url: str, system: str, session_id: str | None = None):
        self.cwd, self.mcp_url, self.system = cwd, mcp_url, system
        self.session_id = session_id
        self.proc = None
        self.model = self.effort = None
        self.current_model = None
        self._cfgdir = None
        self._stderr: list = []
        self._stopping = False
        self._in_turn = False

    # ---- process -------------------------------------------------------------

    def _mcp_config(self) -> str:
        """In a private file: on the command line the URL (which grants code
        execution in the kernel) would be visible to other users via `ps`."""
        if self._cfgdir is None:
            self._cfgdir = tempfile.mkdtemp(prefix="cellmate-")
            path = os.path.join(self._cfgdir, "mcp.json")
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w") as f:
                json.dump({"mcpServers": {"notebook": {"type": "http", "url": self.mcp_url}}}, f)
        return os.path.join(self._cfgdir, "mcp.json")

    async def _spawn(self, model, effort, resume):
        exe = shutil.which("claude")
        if not exe:
            raise AgentError("`claude` (Claude Code) isn't on PATH")
        allowed = [f"mcp__notebook__{t}" for t in sorted(TOOL_NAMES)] + READONLY_TOOLS
        cmd = [exe, "-p", "--input-format", "stream-json", "--output-format", "stream-json",
               "--verbose", "--include-partial-messages",
               "--mcp-config", self._mcp_config(), "--strict-mcp-config",
               "--tools", ",".join(READONLY_TOOLS), "--allowedTools", ",".join(allowed),
               "--append-system-prompt", self.system]
        if resume:
            cmd += ["--resume", resume]
        if model:
            cmd += ["--model", model]
        if effort:
            cmd += ["--effort", effort]
        self._stderr = []
        self.proc = await asyncio.create_subprocess_exec(
            *cmd, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE, cwd=self.cwd, env=child_env(), limit=LIMIT,
            start_new_session=True)  # the kernel's interrupts are ours to forward
        self.model, self.effort = model, effort
        asyncio.ensure_future(self._drain_stderr(self.proc))

    async def _drain_stderr(self, proc):
        async for line in proc.stderr:
            self._stderr = (self._stderr + [line.decode(errors="replace")])[-30:]

    def alive(self) -> bool:
        return self.proc is not None and self.proc.returncode is None

    async def _send(self, obj):
        self.proc.stdin.write((json.dumps(obj) + "\n").encode())
        await self.proc.stdin.drain()

    # ---- turns ---------------------------------------------------------------

    async def turn(self, text: str, model=None, effort=None, images: list | None = None,
                   emit=lambda ev: None) -> dict:
        model, effort = model or None, effort or None
        if self.alive() and effort != self.effort:
            await self.close(keep_config=True)  # effort is fixed per process
        content = [
            {"type": "image", "source": {"type": "base64", "media_type": img["media_type"], "data": img["data"]}}
            for img in (images or [])
        ]
        content.append({"type": "text", "text": text})
        for attempt in range(2):
            if not self.alive():
                await self._spawn(model, effort, self.session_id)
            elif model != self.model:
                await self._send({"type": "control_request", "request_id": f"m{time.time_ns()}",
                                  "request": {"subtype": "set_model", "model": model or "default"}})
                self.model = model
            self._stopping, self._in_turn = False, True
            proc = self.proc
            try:
                await self._send({"type": "user", "message": {"role": "user", "content": content}})
                res = await self._read_turn(proc, emit)
            except (BrokenPipeError, ConnectionResetError, AttributeError):
                # AttributeError: the process was closed under us (reset, rewind)
                res = {"status": "error", "error": "claude exited", "died": True, "started": False}
            finally:
                self._in_turn = False
            started = res.pop("started", True)
            if proc is not self.proc and self.proc is not None:
                # a reset replaced the process mid-turn: this turn is over, don't retry it
                return {"status": "stopped", "error": None, "model": self.current_model}
            gone = (res.get("status") == "error" and not started
                    and "no conversation found" in (res.get("error") or "").lower())
            if gone:
                # the real CLI reports a missing conversation as an error result, then exits
                await self.close(keep_config=True)
                res["died"] = True
            if res.pop("died", False):
                err = "".join(self._stderr[-8:]).strip()
                self.proc = None
                if self._stopping and not gone:
                    return {"status": "stopped", "error": None, "model": self.current_model}
                if not started and self.session_id and attempt == 0:
                    # e.g. "No conversation found": the saved conversation is gone (another
                    # machine, or cleaned up). Start a new one rather than failing.
                    self.session_id = None
                    emit({"type": "session", "id": None})
                    emit({"type": "notice", "text": "Couldn't resume the earlier Claude "
                                                    "conversation; started a new one."})
                    continue
                return {"status": "error", "error": err or "claude exited unexpectedly",
                        "model": self.current_model}
            return res
        return {"status": "error", "error": "claude couldn't start", "model": None}

    async def _read_turn(self, proc, emit) -> dict:
        started = False
        streamed_thought = False
        while True:
            line = await proc.stdout.readline()
            if not line:
                return {"status": "error", "died": True, "started": started}
            try:
                m = json.loads(line)
            except ValueError:
                continue
            t = m.get("type")
            if t == "system" and m.get("subtype") == "init":
                started = True
                self.current_model = m.get("model") or self.current_model
                if m.get("session_id") and m["session_id"] != self.session_id:
                    self.session_id = m["session_id"]
                    emit({"type": "session", "id": self.session_id})
            elif t == "stream_event":
                started = True
                e = m.get("event") or {}
                et = e.get("type")
                delta = e.get("delta") or {}
                if et == "content_block_delta":
                    dtype = delta.get("type")
                    if dtype == "text_delta":
                        emit({"type": "text", "text": delta["text"]})
                    elif dtype == "thinking_delta" and delta.get("thinking"):
                        streamed_thought = True
                        emit({"type": "thought", "text": delta["thinking"]})
                elif et == "content_block_start" and (e.get("content_block") or {}).get("type") == "tool_use":
                    emit({"type": "break"})
                elif et == "message_stop":
                    emit({"type": "text", "text": "\n\n"})
            elif t == "assistant":
                msg = m.get("message") or {}
                if msg.get("model"):
                    self.current_model = msg["model"]
                for b in msg.get("content") or []:
                    if b.get("type") == "thinking" and not streamed_thought and b.get("thinking"):
                        emit({"type": "thought", "text": b["thinking"]})
                    elif b.get("type") == "tool_use" and not b.get("name", "").startswith("mcp__notebook__"):
                        emit({"type": "activity", "title": self._describe(b.get("name"), b.get("input") or {})})
            elif t == "rate_limit_event":
                info = m.get("rate_limit_info") or {}
                win = info.get("unifiedWindows") or {}
                emit({"type": "usage", "agent": "claude",
                      "five_hour": (win.get("five_hour") or {}).get("utilization"),
                      "seven_day": (win.get("seven_day") or {}).get("utilization"),
                      "resets_at": info.get("resetsAt"), "status": info.get("status")})
            elif t == "result":
                if self._stopping:
                    status = "stopped"
                elif m.get("is_error"):
                    status = "error"
                else:
                    status = "ok"
                err = None
                if status == "error":
                    err = m.get("result") or "; ".join(m.get("errors") or []) or m.get("subtype")
                return {"status": status, "error": err, "model": self.current_model, "started": started}

    def _describe(self, name: str, inp: dict) -> str:
        def rel(p):
            try:
                r = os.path.relpath(p, self.cwd)
                return p if r.startswith("..") else r
            except ValueError:
                return p
        if name == "Read":
            return f"read {rel(inp.get('file_path', '?'))}"
        if name == "Glob":
            return f"listed {inp.get('pattern', '?')}"
        if name == "Grep":
            where = f" in {rel(inp['path'])}" if inp.get("path") else ""
            return f"searched for “{inp.get('pattern', '?')}”{where}"
        if name == "WebSearch":
            return f"searched the web: {inp.get('query', '?')}"
        if name == "WebFetch":
            return f"read {inp.get('url', '?')}"
        return name or "tool"

    async def stop(self):
        if not self.alive() or not self._in_turn:
            return
        self._stopping = True
        try:
            await self._send({"type": "control_request", "request_id": f"i{time.time_ns()}",
                              "request": {"subtype": "interrupt"}})
        except (BrokenPipeError, ConnectionResetError):
            return
        proc = self.proc

        def kill_if_stuck():
            if self._in_turn and self._stopping and proc is self.proc and proc.returncode is None:
                proc.kill()  # the turn didn't end: the next one resumes in a new process
        asyncio.get_running_loop().call_later(10, kill_if_stuck)

    async def close(self, keep_config: bool = False):
        proc, self.proc = self.proc, None
        if proc is not None and proc.returncode is None:
            try:
                proc.stdin.close()
                await asyncio.wait_for(proc.wait(), 3)
            except (asyncio.TimeoutError, OSError):
                proc.kill()
        if not keep_config and self._cfgdir:
            shutil.rmtree(self._cfgdir, ignore_errors=True)
            self._cfgdir = None

