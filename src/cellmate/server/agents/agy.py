"""Antigravity (your Antigravity / Google subscription) through `agy acp`: the
Agent Client Protocol, JSON-RPC over stdio. One process per notebook conversation.

Its built-in tools ask the client for permission, which we grant for reading,
searching and fetching, and refuse for running commands. Its file-edit tool does
not ask (checked with agy 1.6.1), so edits are reported, not prevented; the system
prompt tells it to work only through the notebook tools."""
from __future__ import annotations

import asyncio
import json
import logging
import shutil

from . import AgentError, child_env
from .. import catalog

LIMIT = 64 * 1024 * 1024
SETUP_TIMEOUT = 120.0  # starting or loading a session, changing the model

log = logging.getLogger("cellmate")
ALLOW_KINDS = {"read", "search", "fetch", "think"}
CHANGE_KINDS = {"edit", "delete", "move"}


def available() -> bool:
    return shutil.which("agy") is not None


class Antigravity:
    name, label = "agy", "Antigravity"

    def __init__(self, cwd: str, mcp_url: str, system: str, session_id: str | None = None,
                 on_catalog=lambda c: None):
        self.cwd, self.mcp_url, self.system = cwd, mcp_url, system
        self.session_id = session_id
        self.proc = None
        self.config: dict = {}       # the session's current model family and thinking level
        self.defaults: dict = {}     # the session's initial default model and thinking level
        self.model_efforts: dict = {}
        self._custom_effort = False
        self.on_catalog = on_catalog  # called with what this agy offers, once a session is up
        self._next = 0
        self._pending: dict = {}
        self._emit = None
        self._stopping = False
        self._stderr: list = []
        self._starting = False
        self._lock = asyncio.Lock()

    def alive(self) -> bool:
        return self.proc is not None and self.proc.returncode is None

    # ---- JSON-RPC --------------------------------------------------------------

    async def _write(self, obj):
        self.proc.stdin.write((json.dumps(obj) + "\n").encode())
        await self.proc.stdin.drain()

    async def _call(self, method, params, timeout: float | None = None):
        """A JSON-RPC request. `timeout` for setup calls (a hung agy mustn't hang the turn);
        none for session/prompt, which lasts as long as the agent works."""
        self._next += 1
        mid = self._next
        fut = asyncio.get_running_loop().create_future()
        self._pending[mid] = fut
        try:
            await self._write({"jsonrpc": "2.0", "id": mid, "method": method, "params": params})
        except (BrokenPipeError, ConnectionResetError, AttributeError) as e:
            self._pending.pop(mid, None)
            raise AgentError("agy exited") from e
        if timeout is None:
            return await fut
        try:
            return await asyncio.wait_for(fut, timeout)
        except asyncio.TimeoutError:
            self._pending.pop(mid, None)
            raise AgentError(f"agy didn't answer {method} within {int(timeout)} s") from None

    async def _reply(self, mid, result=None, error=None):
        msg = {"jsonrpc": "2.0", "id": mid}
        msg.update({"error": error} if error else {"result": result})
        try:
            await self._write(msg)
        except (BrokenPipeError, ConnectionResetError):
            pass

    async def _read(self, proc):
        why = ""
        try:
            async for line in proc.stdout:
                try:
                    m = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(m, dict):
                    continue
                try:
                    if "method" not in m and "id" in m:
                        fut = self._pending.pop(m["id"], None)
                        if fut and not fut.done():
                            if "error" in m:
                                fut.set_exception(AgentError((m["error"] or {}).get("message", "agy error")))
                            else:
                                fut.set_result(m.get("result") or {})
                    elif "method" in m and "id" in m:
                        asyncio.ensure_future(self._request(m))
                    elif m.get("method") == "session/update":
                        self._update((m.get("params") or {}).get("update") or {})
                except Exception:  # noqa: BLE001 - one odd message mustn't end the conversation
                    log.exception("agy: handling %s", str(m)[:200])
        except (ValueError, asyncio.LimitOverrunError, OSError) as e:  # a line over LIMIT, a closed pipe
            why = f"{type(e).__name__}: {e}"
            log.warning("agy: reading stopped: %s", why)
            if proc.returncode is None:
                proc.kill()
        finally:
            err = AgentError("agy exited: " + (why or " ".join(self._stderr[-5:]).strip()))
            for fut in self._pending.values():
                if not fut.done():
                    fut.set_exception(err)
            self._pending.clear()

    async def _drain_stderr(self, proc):
        async for line in proc.stderr:
            self._stderr = (self._stderr + [line.decode(errors="replace").strip()])[-30:]

    def _emit_ev(self, ev):
        if self._emit is not None:
            self._emit(ev)

    async def _request(self, m):
        if m["method"] != "session/request_permission":
            return await self._reply(m["id"], error={"code": -32601, "message": "not supported"})
        p = m.get("params") or {}
        tc = p.get("toolCall") or {}
        raw = tc.get("rawInput") or {}
        ours = raw.get("ServerName") == "notebook"
        if self._stopping:
            return await self._reply(m["id"], {"outcome": {"outcome": "cancelled"}})
        allow = ours or tc.get("kind") in ALLOW_KINDS
        kind = "allow_once" if allow else "reject_once"
        opt = next((o for o in p.get("options") or [] if o.get("kind") == kind), None)
        if not allow:
            self._emit_ev({"type": "activity", "warn": True,
                           "title": f"blocked {tc.get('title') or tc.get('kind') or 'a tool'} "
                                    "(only notebook cells may run code)"})
        outcome = {"outcome": "selected", "optionId": opt["optionId"]} if opt else {"outcome": "cancelled"}
        await self._reply(m["id"], {"outcome": outcome})

    def _update(self, u: dict):
        k = u.get("sessionUpdate")
        if k == "agent_message_chunk":
            text = (u.get("content") or {}).get("text")
            if text:
                self._emit_ev({"type": "text", "text": text})
        elif k == "agent_thought_chunk":
            thought = (u.get("content") or {}).get("text")
            if thought:
                self._emit_ev({"type": "thought", "text": thought})
        elif k == "tool_call":
            self._emit_ev({"type": "break"})
            kind, title = u.get("kind"), u.get("title") or ""
            raw = u.get("rawInput") or {}
            if raw.get("ServerName") == "notebook" or title.startswith("notebook"):
                return
            if kind in CHANGE_KINDS:
                self._emit_ev({"type": "activity", "warn": True,
                               "title": f"changed a file directly: {title}"})
            elif kind in ALLOW_KINDS - {"think"}:
                self._emit_ev({"type": "activity", "title": f"{kind}: {title}"})
        elif k == "usage_update":
            self._emit_ev({"type": "usage", "agent": "agy", "context_used": u.get("used"),
                           "context_size": u.get("size")})

    # ---- lifecycle -------------------------------------------------------------

    async def start(self, emit=lambda ev: None):
        async with self._lock:
            if self.alive() and self.session_id:
                return
            if self.alive():  # a start that failed halfway
                await self.close()
            exe = shutil.which("agy")
            if not exe:
                raise AgentError("`agy` (Antigravity CLI) isn't on PATH")
            self.proc = await asyncio.create_subprocess_exec(
                exe, "acp", stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE, cwd=self.cwd, env=child_env(), limit=LIMIT,
                start_new_session=True)
            asyncio.ensure_future(self._read(self.proc))
            asyncio.ensure_future(self._drain_stderr(self.proc))
            await self._call("initialize", {
                "protocolVersion": 1,
                "clientCapabilities": {"fs": {"readTextFile": False, "writeTextFile": False},
                                       "terminal": False}}, timeout=SETUP_TIMEOUT)
            params = {"cwd": self.cwd,
                      "mcpServers": [{"type": "http", "name": "notebook", "url": self.mcp_url,
                                      "headers": []}],
                      "_meta": {"antigravity": {"systemPrompt": {"append": self.system}}}}
            r = None
            if self.session_id:
                try:  # replays history as session/update, which we ignore (no emit yet)
                    r = await self._call("session/load", {"sessionId": self.session_id, **params},
                                         timeout=SETUP_TIMEOUT)
                except AgentError:
                    emit({"type": "notice", "text": "Couldn't resume the earlier Antigravity "
                                                    "conversation; started a new one."})
                    r = None
            if r is None:
                r = await self._call("session/new", params, timeout=SETUP_TIMEOUT)
                self.session_id = r["sessionId"]
                emit({"type": "session", "id": self.session_id})
            self._read_config(r)
            tier = ((r.get("_meta") or {}).get("antigravity") or {}).get("tier")
            if isinstance(tier, dict) and tier.get("name"):
                emit({"type": "tier", "agent": "agy", "tier": tier["name"]})
            for k in ("model", "thought_level"):
                if k in self.config and k not in self.defaults:
                    self.defaults[k] = self.config[k]
            cat = catalog.agy_from_session(r)
            if cat:
                self.model_efforts = {m["id"]: list(m.get("efforts") or []) for m in cat.get("models") or []}
                self.on_catalog(cat)

    def _read_config(self, r: dict):
        for o in r.get("configOptions") or []:
            if o.get("id") in ("model", "thought_level"):
                self.config[o["id"]] = o.get("currentValue")
        if not r.get("configOptions") and (r.get("models") or {}).get("currentModelId"):
            self.config["model"] = r["models"]["currentModelId"]

    async def _configure(self, key: str, value: str):
        if not value or self.config.get(key) == value:
            return
        try:
            r = await self._call("session/set_config_option",
                                 {"sessionId": self.session_id, "configId": key, "value": value},
                                 timeout=SETUP_TIMEOUT)
            self._read_config(r or {})
        except AgentError:
            if key != "model":
                raise
            # an agy without config options: the flat model id
            await self._call("session/set_model", {"sessionId": self.session_id, "modelId": value},
                             timeout=SETUP_TIMEOUT)
            self.config["model"] = value

    @property
    def model(self) -> str | None:
        m, t = self.config.get("model"), self.config.get("thought_level")
        if m and self.model_efforts.get(m) == []:
            return m
        return f"{m} ({t})" if m and t else m

    async def turn(self, text: str, model=None, effort=None, images: list | None = None,
                   emit=lambda ev: None) -> dict:
        self._stopping, self._starting = False, True
        try:
            # Also when a warm-up start is still under way: wait for its session.
            await self.start(emit)
            await self._configure("model", model or self.defaults.get("model"))
            supported = self.model_efforts.get(self.config.get("model"))
            if supported != []:
                if effort:
                    if not supported or effort in supported:
                        await self._configure("thought_level", effort)
                        self._custom_effort = True
                elif self._custom_effort:
                    reset_to = self.defaults.get("thought_level") or "high"
                    if supported and reset_to not in supported:
                        reset_to = "high" if "high" in supported else supported[-1]
                    await self._configure("thought_level", reset_to)
                    self._custom_effort = False
            self._starting = False
            if self._stopping:  # Stop pressed while the session was starting
                return {"status": "stopped", "error": None, "model": self.model}
            self._emit = emit
            prompt_blocks = [
                {"type": "image", "data": img["data"], "mimeType": img["media_type"]}
                for img in (images or [])
            ]
            prompt_blocks.append({"type": "text", "text": text})
            r = await self._call("session/prompt", {
                "sessionId": self.session_id, "prompt": prompt_blocks})
        except AgentError as e:
            if not self.alive():
                self.proc = None
            if self._stopping:
                return {"status": "stopped", "error": None, "model": self.model}
            return {"status": "error", "error": str(e), "model": self.model}
        finally:
            self._emit, self._starting = None, False
        stop = r.get("stopReason")
        if stop == "cancelled" or self._stopping:
            return {"status": "stopped", "error": None, "model": self.model}
        res = {"status": "ok", "error": None, "model": self.model}
        if stop not in (None, "end_turn"):
            res["note"] = f"stopped early: {stop}"
        return res

    async def stop(self):
        if self._starting:
            # still starting: the prompt won't be sent; a start that hangs is ended
            self._stopping = True
            proc = self.proc

            def end_stuck_start():
                if self._starting and proc is not None and proc is self.proc and proc.returncode is None:
                    proc.kill()
            asyncio.get_running_loop().call_later(15, end_stuck_start)
            return
        if not self.alive() or self._emit is None:
            return
        self._stopping = True
        try:
            await self._write({"jsonrpc": "2.0", "method": "session/cancel",
                               "params": {"sessionId": self.session_id}})
        except (BrokenPipeError, ConnectionResetError):
            return
        proc = self.proc

        def kill_if_stuck():
            if self._stopping and self._emit is not None and proc is self.proc and proc.returncode is None:
                proc.kill()
        asyncio.get_running_loop().call_later(15, kill_if_stuck)

    async def close(self):
        proc, self.proc = self.proc, None
        if proc is not None and proc.returncode is None:
            proc.terminate()
            try:
                await asyncio.wait_for(proc.wait(), 3)
            except asyncio.TimeoutError:
                proc.kill()

