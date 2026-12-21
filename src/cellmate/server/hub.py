"""Connects JupyterLab windows (one WebSocket each), the notebooks open in them,
and the agents working in those notebooks.

A turn: the window sends {"type": "prompt"}; the notebook's agent runs; its text
and activity stream back to the window; its tool calls arrive over MCP
(mcp.py -> NotebookSession.call_tool), are sent to the window, which runs them on
the live notebook and answers with {"type": "tool_result"}."""
from __future__ import annotations

import asyncio
import logging
import os
import secrets
import time

from . import catalog
from . import outputs as out
from . import risk
from .agents import agy, claude_code
from .prompts import (AGY_EXTRA, CANCELLED, CLAUDE_EXTRA, CLOSED, INTERRUPTED, SYSTEM, TARGET_NOTE,
                      TOOL_NAMES)

log = logging.getLogger("cellmate")
DETACHED_GRACE = 600  # keep a notebook's agents this long after its window goes away


def _text(text: str, error: bool = False) -> dict:
    return {"content": [{"type": "text", "text": text}], "isError": error}


class NotebookSession:
    def __init__(self, hub: "Hub", nbid: str, path: str, window, sessions: dict):
        self.hub, self.nbid, self.path, self.window = hub, nbid, path, window
        self.token = secrets.token_hex(16)
        hub.by_token[self.token] = self
        self.session_ids = {k: v for k, v in (sessions or {}).items() if v}
        self.agents: dict = {}
        self.turn = None            # {"id", "agent", "stopping"}
        self.calls: dict = {}       # call id -> Future of the window's tool_result
        self.created_files: set = set()
        self._reaper = None

    # ---- plumbing ---------------------------------------------------------------

    def send(self, msg: dict):
        if self.window is not None:
            self.window.send({**msg, "nb": self.nbid})

    @property
    def kernel_cwd(self) -> str:
        return os.path.normpath(os.path.join(self.hub.root, os.path.dirname(self.path)))

    def agent(self, name: str):
        if name not in self.agents:
            url = f"{self.hub.mcp_base}{self.token}"
            sid = self.session_ids.get(name)
            if name == "claude":
                self.agents[name] = claude_code.ClaudeCode(self.hub.root, url, SYSTEM + CLAUDE_EXTRA, sid)
            elif name == "agy":
                self.agents[name] = agy.Antigravity(self.hub.root, url, SYSTEM + AGY_EXTRA, sid,
                                                    on_catalog=lambda c: self.hub.set_catalog("agy", c))
            else:
                raise ValueError(f"unknown agent {name!r}")
        return self.agents[name]

    def attach(self, window):
        self.window = window
        if self._reaper is not None:
            self._reaper.cancel()
            self._reaper = None

    def detach(self):
        """The window went away (reload, closed tab): stop work, keep the agents
        for a while in case it comes back."""
        self.window = None
        self._cancel_calls(CLOSED)
        if self.turn:
            asyncio.ensure_future(self.stop(self.turn["id"]))
        loop = asyncio.get_event_loop()
        self._reaper = loop.call_later(DETACHED_GRACE, lambda: asyncio.ensure_future(self.close()))

    async def close(self):
        if self._reaper is not None:
            self._reaper.cancel()
        self._cancel_calls(CLOSED)
        for a in self.agents.values():
            try:
                await a.close()
            except Exception:
                log.exception("closing agent")
        self.agents.clear()
        self.hub.by_token.pop(self.token, None)
        if self.hub.sessions.get(self.nbid) is self:
            del self.hub.sessions[self.nbid]

    def _cancel_calls(self, why: str):
        for fut in self.calls.values():
            if not fut.done():
                fut.set_result({"status": "failed", "note": why})

    # ---- turns ------------------------------------------------------------------

    async def run_turn(self, msg: dict):
        tid, name = msg.get("turn"), msg.get("agent") or "claude"
        if self.turn is not None:
            return self.send({"type": "done", "turn": tid, "status": "error",
                              "error": "the agent is still working on the previous request"})
        self.turn = {"id": tid, "agent": name, "stopping": False}
        t0 = time.monotonic()
        res = {"status": "error", "error": "unknown"}
        try:
            agent = self.agent(name)
            first = not agent.session_id
            ctx = out.context_block(msg.get("context") or {}, path=self.path,
                                    kernel_cwd=self.kernel_cwd, root=self.hub.root, first_turn=first)
            text = f"{ctx}\n\n{msg.get('text', '')}"
            target = msg.get("target")
            if target:
                text += TARGET_NOTE.format(id=str(target)[:8])
            model = msg.get("model")
            if name == "claude" and model == "default":
                model = None
            res = await agent.turn(text, model=model, effort=msg.get("effort"),
                                   emit=lambda ev: self._on_event(tid, name, ev))
        except Exception as e:  # noqa: BLE001 - report anything to the notebook
            log.exception("turn failed")
            res = {"status": "error", "error": str(e) or type(e).__name__}
        finally:
            self.turn = None
            self._cancel_calls(CANCELLED)
        res["model_label"] = self.hub.model_label(name, res.get("model"))
        self.send({"type": "done", "turn": tid, "agent": name,
                   "elapsed": round(time.monotonic() - t0, 1), **res})

    def _on_event(self, tid, name, ev: dict):
        if ev.get("type") == "session":
            if ev.get("id"):
                self.session_ids[name] = ev["id"]
            else:
                self.session_ids.pop(name, None)
            return self.send({"type": "session", "agent": name, "id": ev.get("id")})
        if ev.get("type") == "usage":
            self.hub.usage[name] = ev
            return self.hub.broadcast({**ev, "type": "usage"})
        self.send({**ev, "turn": tid, "agent": name})

    async def stop(self, tid):
        if not self.turn or self.turn["id"] != tid or self.turn["stopping"]:
            return
        self.turn["stopping"] = True
        agent = self.agents.get(self.turn["agent"])
        if agent is not None:
            await agent.stop()

    async def warm(self, name: str):
        """Start an agent ahead of the first request (agy takes a few seconds, and
        its model list comes from the session)."""
        a = self.agent(name)
        if name == "agy" and not a.alive():
            try:
                await a.start(lambda ev: self._on_event(None, name, ev))
            except Exception as e:  # noqa: BLE001
                return self.send({"type": "notice", "text": f"Antigravity didn't start: {e}"})
            # (start() reported the model list through on_catalog)

    # ---- tools (called from the MCP endpoint) ----------------------------------

    async def call_tool(self, name: str, args: dict) -> dict:
        if name not in TOOL_NAMES:
            return _text(f"unknown tool {name}", True)
        if self.window is None:
            return _text(CLOSED, True)
        if self.turn is None or self.turn["stopping"]:
            return _text(CANCELLED, True)
        risks, new_files = [], []
        if name in ("run_cell", "peek", "edit_cell"):
            code = args.get("code")
            if not isinstance(code, str) or not code.strip():
                return _text("`code` must be a non-empty string", True)
            risks, new_files = risk.check(code, self.kernel_cwd, self.created_files)
            if name == "peek" and (risks or new_files):
                why = "; ".join(r["detail"] for r in risks) or "it writes files"
                return _text(f"peek is for read-only looks and this code changes things ({why}). "
                             "Use run_cell, which asks the researcher where needed.", True)
        if name == "edit_cell" and not isinstance(args.get("cell_id"), str):
            return _text("`cell_id` must be a string", True)
        cid = secrets.token_hex(6)
        fut = asyncio.get_event_loop().create_future()
        self.calls[cid] = fut
        self.send({"type": "tool", "turn": self.turn["id"], "call": cid, "name": name,
                   "args": args, "risk": risks})
        try:
            res = await fut
        finally:
            self.calls.pop(cid, None)
        if res.get("status") in ("ok", "error"):
            self.created_files.update(p for p in new_files if os.path.exists(p))
        return self._to_mcp(name, args, res)

    def tool_result(self, msg: dict):
        fut = self.calls.get(msg.get("call"))
        if fut is not None and not fut.done():
            fut.set_result(msg)

    def _to_mcp(self, name: str, args: dict, res: dict) -> dict:
        status = res.get("status")
        note = (res.get("note") or "").strip()
        if status == "failed":
            return _text(note or "The tool failed.", True)
        if status == "missing":
            return _text(f"No cell with id {args.get('cell_id')!r}; call read_notebook for ids.", True)
        if status == "declined":
            return _text("The researcher declined this" + (f": {note}" if note else ".")
                         + " Don't retry it as is.", True)
        if name == "read_notebook":
            cells = res.get("cells") or []
            include = args.get("include_outputs", True)
            per = 4000 if len(cells) <= 25 else 800
            text = "\n\n".join(out.cell_to_text(c, outputs=include, limit=per) for c in cells)
            return _text(out.clean_text(text or "(the notebook is empty)", 80_000))
        head = []
        if res.get("cell_id"):
            head.append(f"[cell {res['cell_id'][:8]}]")
        if res.get("edited"):
            head.append("The researcher edited your code before running it. It now reads:\n"
                        f"```python\n{res['edited'].rstrip()}\n```")
        if res.get("not_run"):
            head.append("Edited; not run.")
            return _text("\n".join(head))
        outputs = res.get("outputs") or []
        text, pngs = out.outputs_to_text(outputs)
        if status == "interrupted":
            head.append(INTERRUPTED)
        elif out.error_of(outputs):
            head.append("[the code raised an error]")
        body = "\n".join(head + [text or "(no output)"])
        content = [{"type": "text", "text": body}]
        content += [{"type": "image", "data": p, "mimeType": "image/png"} for p in pngs]
        return {"content": content, "isError": status == "interrupted" or bool(out.error_of(outputs))}


class Hub:
    def __init__(self, serverapp):
        self.app = serverapp
        self.root = os.path.realpath(os.path.expanduser(serverapp.root_dir))
        self.windows: list = []     # most recently focused last
        self.sessions: dict = {}    # nbid -> NotebookSession
        self.by_token: dict = {}    # MCP token -> NotebookSession
        self.usage: dict = {}
        self.catalog: dict = catalog.load()  # last known; refreshed from the CLIs below
        self.fresh: set = set()  # agents whose list was confirmed since this server started
        self._open_waits: dict = {}
        if claude_code.available():
            asyncio.ensure_future(self._refresh_claude_catalog())

    async def _refresh_claude_catalog(self):
        try:
            cat = await catalog.claude_models()
        except Exception:  # noqa: BLE001 - the cached list stays in use
            log.exception("cellmate: listing Claude models failed")
            return
        if cat:
            self.set_catalog("claude", cat)

    def set_catalog(self, agent: str, cat: dict):
        """What an agent's CLI just said it offers (confirming or replacing the cached list)."""
        changed = self.catalog.get(agent) != cat
        if changed:
            self.catalog[agent] = cat
            catalog.save(self.catalog)
        if changed or agent not in self.fresh:
            self.fresh.add(agent)
            self.broadcast({"type": "agents", "agents": self.agents_info()})

    def model_label(self, agent: str, model) -> str | None:
        """'claude-opus-5-5' -> 'Opus 5.5'; 'gemini-4-carbon (low)' -> 'Gemini Carbon, low thinking'."""
        if not model:
            return None
        models = (self.catalog.get(agent) or {}).get("models") or []
        if agent == "claude":
            for m in models:
                if m["id"] != "default" and model in (m.get("resolved"), m["id"]):
                    return m["label"]
            return model
        fam, _, lvl = model.partition(" (")
        lvl = lvl.rstrip(")")
        name = next((m["label"] for m in models if m["id"] == fam), fam)
        return f"{name}, {lvl} thinking" if lvl else name

    @property
    def mcp_base(self) -> str:
        base = self.app.base_url if self.app.base_url.endswith("/") else self.app.base_url + "/"
        return f"http://127.0.0.1:{self.app.port}{base}cellmate/mcp/"

    def agents_info(self) -> list:
        """Each agent with the models it offers: [] until its CLI has been asked
        (Claude at server start; Antigravity when its first session starts)."""
        out = []
        for aid, label, ok in (("claude", "Claude", claude_code.available()),
                               ("agy", "Antigravity", agy.available())):
            cat = self.catalog.get(aid) or {}
            out.append({"id": aid, "label": label, "available": ok,
                        "models": cat.get("models") or [], "default": cat.get("default") or {},
                        "effort_label": cat.get("effort_label") or "Effort", "fresh": aid in self.fresh})
        return out

    def broadcast(self, msg: dict):
        for w in list(self.windows):
            w.send(msg)

    # ---- windows ----------------------------------------------------------------

    def window_opened(self, w):
        self.windows.append(w)
        w.send({"type": "hello", "root": self.root, "agents": self.agents_info(),
                "usage": list(self.usage.values())})

    def window_closed(self, w):
        if w in self.windows:
            self.windows.remove(w)
        for s in list(self.sessions.values()):
            if s.window is w:
                s.detach()
        for fut in list(self._open_waits.values()):
            if not fut.done() and getattr(fut, "window", None) is w:
                fut.set_result(False)

    async def dispatch(self, w, msg: dict):
        t = msg.get("type")
        nbid = msg.get("nb")
        s = self.sessions.get(nbid) if nbid else None
        if t == "attach":
            if s is None:
                s = self.sessions[nbid] = NotebookSession(self, nbid, msg.get("path", ""), w,
                                                          msg.get("sessions") or {})
            else:
                s.attach(w)
                s.path = msg.get("path", s.path)
        elif t == "detach" and s is not None:
            await s.close()
        elif t == "path" and s is not None:
            s.path = msg.get("path", s.path)
        elif t == "prompt" and s is not None:
            await s.run_turn(msg)
        elif t == "stop" and s is not None:
            await s.stop(msg.get("turn"))
        elif t == "tool_result" and s is not None:
            s.tool_result(msg)
        elif t == "warm" and s is not None:
            await s.warm(msg.get("agent") or "claude")
        elif t == "focus":
            if w in self.windows:
                self.windows.remove(w)
                self.windows.append(w)
        elif t == "opened":
            fut = self._open_waits.pop(msg.get("req"), None)
            if fut is not None and not fut.done():
                fut.set_result(bool(msg.get("opened")))

    async def open_in_window(self, path: str) -> bool:
        """Ask the most recently focused window to open a notebook. It only does
        if its tab is visible; otherwise cm opens a browser tab (which also
        brings the browser forward)."""
        if not self.windows:
            return False
        w = self.windows[-1]
        req = secrets.token_hex(6)
        fut = asyncio.get_event_loop().create_future()
        fut.window = w
        self._open_waits[req] = fut
        w.send({"type": "open", "path": path, "req": req})
        try:
            return await asyncio.wait_for(fut, 2)
        except asyncio.TimeoutError:
            return False
        finally:
            self._open_waits.pop(req, None)

    async def shutdown(self):
        for s in list(self.sessions.values()):
            await s.close()
