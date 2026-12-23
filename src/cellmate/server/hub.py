"""Connects JupyterLab windows (one WebSocket each), the notebooks open in them,
and the agents working in those notebooks.

A turn: the window sends {"type": "prompt"}; the notebook's agent runs; its text
and activity stream back to the window; its tool calls arrive over MCP
(mcp.py -> NotebookSession.call_tool), are sent to the window, which runs them on
the live notebook and answers with {"type": "tool_result"}."""
from __future__ import annotations

import ast
import asyncio
import datetime as dt
import json
import logging
import os
from pathlib import Path
import re
import secrets
import shutil
import time

from . import catalog
from . import dataflow
from . import doctor
from . import export as nb_export
from . import memory
from . import papers
from . import modules as proj_modules
from . import outputs as out
from . import risk
from . import state as proj_state
from .agents import agy, claude_code
from .prompts import (AGY_EXTRA, CANCELLED, CHAT_SYSTEM, CHAT_TOOL_NAMES, CHAT_TOOLS, CLAUDE_EXTRA, NO_PLAN_NOTE, PLAN_NOTE,
                      CLEAN_NOTE, CLOSED, INTERRUPTED, SYSTEM, TARGET_NOTE, TOOL_NAMES, VERIFY_NOTE)

log = logging.getLogger("cellmate")
DETACHED_GRACE = 600  # keep a notebook's agents this long after its window goes away
_SKIP_DIRS = {".git", ".venv", "venv", "env", "node_modules", "__pycache__", ".ipynb_checkpoints",
              ".pytest_cache", ".mypy_cache", ".ruff_cache", "dist", "build", "target"}
_ALLOWED_IMAGE_MIMES = {"image/png", "image/jpeg", "image/webp"}


def _text(text: str, error: bool = False) -> dict:
    return {"content": [{"type": "text", "text": text}], "isError": error}


class NotebookSession:
    def __init__(self, hub: "Hub", nbid: str, path: str, window, sessions: dict):
        self.hub, self.nbid, self.path, self.window = hub, nbid, path, window
        self.token = secrets.token_hex(16)
        hub.by_token[self.token] = self
        self.session_ids = {k: v for k, v in (sessions or {}).items() if v}
        self.agents: dict = {}
        self.usage: dict = {}
        self.turn = None            # {"id", "agent", "stopping"}
        # Held while reset() closes the agents: the socket dispatches messages concurrently, and
        # a prompt sent right after a reset (Retry, a queued request) must start a new conversation.
        self._resetting = asyncio.Lock()
        self.calls: dict = {}       # call id -> Future of the window's tool_result
        self.created_files: set = set()
        self.flow = dataflow.Tracker()  # live staleness: the cell runs this session saw
        self.last_cell = ""  # the cell the agent ran last (log_run links to it)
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

    def attach(self, window, sessions: dict | None = None):
        self.window = window
        if self._reaper is not None:
            self._reaper.cancel()
            self._reaper = None
        for k, v in (sessions or {}).items():
            if v and k not in self.session_ids and k not in self.agents:
                self.session_ids[k] = v
        for u in self.usage.values():
            self.send({**u, "type": "usage"})
        if self.path:
            self.send({"type": "checkpoints", "checkpoints": proj_state.list_checkpoints(self.hub.root, self.path)})

    def detach(self):
        """The window went away (reload, closed tab): stop work, keep the agents
        for a while in case it comes back."""
        self.window = None
        self._cancel_calls(CLOSED)
        if self.turn:
            asyncio.ensure_future(self.stop(self.turn["id"]))
        loop = asyncio.get_running_loop()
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
        if self._resetting.locked():
            async with self._resetting:
                pass
        if self.turn is not None:
            return self.send({"type": "done", "turn": tid, "status": "error",
                              "error": "the agent is still working on the previous request"})
        self.turn = {"id": tid, "agent": name, "stopping": False}
        t0 = time.monotonic()
        res = {"status": "error", "error": "unknown"}
        try:
            agent = self.agent(name)
            first = not agent.session_id
            raw_text = msg.get("text", "")
            ctx = out.context_block(msg.get("context") or {}, path=self.path,
                                    kernel_cwd=self.kernel_cwd, root=self.hub.root,
                                    first_turn=first, prompt_text=raw_text)
            text = f"{ctx}\n\n{raw_text}"
            target = msg.get("target")
            if msg.get("verify"):
                text += VERIFY_NOTE
            elif msg.get("cleanup"):
                text += CLEAN_NOTE
            elif target:
                text += TARGET_NOTE.format(id=str(target)[:8])
            if not msg.get("verify") and not msg.get("cleanup"):
                if msg.get("plan") == "always":
                    text += PLAN_NOTE
                elif msg.get("plan") == "never":
                    text += NO_PLAN_NOTE
            images = []
            for img in (msg.get("images") or [])[:6]:
                if isinstance(img, dict) and isinstance(img.get("data"), str) and img["data"]:
                    mime = img.get("media_type") or out.image_mime(img["data"])
                    if mime in _ALLOWED_IMAGE_MIMES:
                        data = img["data"].split(",", 1)[-1] if img["data"].startswith("data:") else img["data"]
                        images.append({"media_type": mime, "data": data.strip()})
            model = msg.get("model")
            if name == "claude" and model == "default":
                model = None
            res = await agent.turn(text, model=model, effort=msg.get("effort"), images=images,
                                   emit=lambda ev: self._on_event(tid, name, ev))
        except Exception as e:  # noqa: BLE001 - report anything to the notebook
            log.exception("turn failed")
            res = {"status": "error", "error": str(e) or type(e).__name__}
        finally:
            self.turn = None
            self._cancel_calls(CANCELLED)
        res["model_label"] = self.hub.model_label(name, res.get("model"))
        if name == "agy":
            asyncio.ensure_future(self.hub.refresh_agy_quota())
        self.send({"type": "done", "turn": tid, "agent": name,
                   "elapsed": round(time.monotonic() - t0, 1), **res})

    def _on_event(self, tid, name, ev: dict):
        if ev.get("type") == "session":
            if ev.get("id"):
                self.session_ids[name] = ev["id"]
            else:
                self.session_ids.pop(name, None)
            return self.send({"type": "session", "agent": name, "id": ev.get("id")})
        if ev.get("type") == "tier":
            self.hub.set_agy_tier(ev.get("tier"))
            return
        if ev.get("type") == "usage":
            if name == "claude":
                self.hub.usage[name] = ev
                return self.hub.broadcast({**ev, "type": "usage"})
            self.usage[name] = ev
            return self.send({**ev, "type": "usage"})
        self.send({**ev, "turn": tid, "agent": name})

    async def stop(self, tid):
        if not self.turn or self.turn["id"] != tid or self.turn["stopping"]:
            return
        self.turn["stopping"] = True
        agent = self.agents.get(self.turn["agent"])
        if agent is not None:
            await agent.stop()

    async def reset(self, agent_name: str | None = None):
        """Forget this notebook's conversation(s) while keeping cells and kernel state."""
        async with self._resetting:
            await self._reset(agent_name)

    async def _reset(self, agent_name: str | None):
        targets = (agent_name,) if agent_name in ("claude", "agy") else ("claude", "agy")
        if self.turn and self.turn["agent"] in targets:
            await self.stop(self.turn["id"])
        for a in targets:
            inst = self.agents.pop(a, None)
            if inst is not None:
                try:
                    await inst.close()
                except Exception:
                    log.exception("closing agent on reset")
            self.session_ids.pop(a, None)
            self.usage.pop(a, None)
            self.send({"type": "session", "agent": a, "id": None})
            if a == "agy":
                self.send({"type": "usage", "agent": "agy", "context_used": 0, "context_size": 0})
        if len(targets) > 1:
            self.created_files.clear()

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
        if name in ("log_finding", "log_run", "search_project"):
            return await self._call_memory_tool(name, args)
        if name in ("write_module", "edit_module"):
            return await self._call_module_tool(name, args)
        risks, new_files = [], []
        if name in ("run_cell", "peek", "edit_cell"):
            code = args.get("code")
            if not isinstance(code, str) or not code.strip():
                return _text("`code` must be a non-empty string", True)
            risks, new_files = risk.check(code, self.kernel_cwd, self.created_files,
                                          allow_append=(name != "peek"))
            if name == "peek" and (risks or new_files):
                why = "; ".join(r["detail"] for r in risks) or "it writes files"
                return _text(f"peek is for read-only looks and this code changes things ({why}). "
                             "Use run_cell, which asks the researcher where needed.", True)
        if name in ("edit_cell", "delete_cell", "move_cell") and not isinstance(args.get("cell_id"), str):
            return _text("`cell_id` must be a string", True)
        if name == "move_cell" and not isinstance(args.get("after_cell_id"), str):
            return _text("`after_cell_id` must be a string ('' for top of notebook)", True)
        if name == "insert_markdown":
            md = args.get("markdown")
            if not isinstance(md, str) or not md.strip():
                return _text("`markdown` must be a non-empty string", True)
        if name == "propose_plan":
            steps, pred = args.get("steps"), args.get("prediction")
            if (not isinstance(steps, list) or not steps or len(steps) > 12
                    or not all(isinstance(x, str) and x.strip() for x in steps)):
                return _text("`steps` must be a list of 1-12 non-empty strings", True)
            if not isinstance(pred, str) or not pred.strip():
                return _text("`prediction` must be a non-empty string", True)
        if name == "resolve_prediction":
            if args.get("outcome") not in ("held", "failed", "inconclusive"):
                return _text("`outcome` must be one of held, failed, inconclusive", True)
            if not isinstance(args.get("evidence"), str) or not args["evidence"].strip():
                return _text("`evidence` must be a non-empty string", True)
        if name == "ask_researcher":
            q, opts = args.get("question"), args.get("options")
            if not isinstance(q, str) or not q.strip() or not isinstance(opts, list) or not opts:
                return _text("`question` (str) and non-empty `options` (list) are required", True)
        cid = secrets.token_hex(6)
        fut = asyncio.get_running_loop().create_future()
        self.calls[cid] = fut
        self.send({"type": "tool", "turn": self.turn["id"], "call": cid, "name": name,
                   "args": args, "risk": risks})
        try:
            res = await fut
        finally:
            self.calls.pop(cid, None)
        if res.get("status") in ("ok", "error"):
            self.created_files.update(p for p in new_files if os.path.exists(p))
        if name in ("run_cell", "edit_cell") and res.get("cell_id"):
            self.last_cell = str(res["cell_id"])
        res = self._to_mcp(name, args, res)
        return res

    async def _ask_window(self, name: str, args: dict) -> dict:
        """A round trip to the browser for something only it knows (a pseudo-tool)."""
        cid = secrets.token_hex(6)
        fut = asyncio.get_running_loop().create_future()
        self.calls[cid] = fut
        self.send({"type": "tool", "turn": self.turn["id"], "call": cid, "name": name, "args": args, "risk": []})
        try:
            return await fut
        finally:
            self.calls.pop(cid, None)

    def _activity(self, title: str):
        self.send({"type": "activity", "turn": self.turn["id"], "agent": self.turn["agent"], "title": title})

    async def _call_memory_tool(self, name: str, args: dict) -> dict:
        root = self.hub.root
        if name == "search_project":
            q = args.get("query")
            if not isinstance(q, str) or not q.strip():
                return _text("`query` must be a non-empty string", True)
            self._activity(f"searched the project for {q.strip()[:40]!r}")
            return _text(memory.search_text(root, q))
        if name == "log_run":
            rname, metrics, config = args.get("name"), args.get("metrics"), args.get("config")
            if not isinstance(rname, str) or not rname.strip():
                return _text("`name` must be a non-empty string", True)
            if not isinstance(metrics, dict) or not metrics:
                return _text("`metrics` must be a non-empty object, e.g. {\"val_acc\": 0.91}", True)
            if config is not None and not isinstance(config, dict):
                return _text("`config` must be an object", True)
            cell = args.get("cell_id") if isinstance(args.get("cell_id"), str) else self.last_cell
            rec = memory.add_run(root, name=rname, metrics=metrics, config=config,
                                 notes=str(args.get("notes") or ""), notebook=self.path, cell_id=cell,
                                 agent=self.turn["agent"])
            self._activity(f"logged run {rec['name']!r}")
            self.hub.broadcast_memory()
            return _text(f"Logged run {rec['id']} ({rec['name']}) in {memory.RUNS}.")
        # log_finding
        note, kind = args.get("note"), args.get("kind") or "result"
        if not isinstance(note, str) or not note.strip():
            return _text("`note` must be a non-empty string", True)
        if kind not in memory.KINDS:
            return _text(f"`kind` must be one of {', '.join(memory.KINDS)}", True)
        ids = args.get("evidence_cell_ids") or []
        if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
            return _text("`evidence_cell_ids` must be a list of cell ids", True)
        evidence, missing = [], []
        if ids:
            res = await self._ask_window("finding_evidence", {"cell_ids": ids[:10]})
            evidence = res.get("evidence") or []
            missing = res.get("missing") or []
        rec = memory.add_finding(root, note=note, kind=kind, notebook=self.path, evidence=evidence,
                                 agent=self.turn["agent"])
        _, cur = out.read_notes(root)
        bullet = memory.finding_bullet(rec)
        saved = self.hub.save_notes(f"# Project Research Notes\n\n{bullet}\n" if not cur.strip()
                                    else cur.rstrip() + f"\n{bullet}\n")
        self._activity(f"logged finding in {saved['path']}")
        self.hub.broadcast_memory()
        msg = f"Recorded finding {rec['id']} in {memory.FINDINGS} and {saved['path']}."
        if missing:
            msg += f" No cell with id {', '.join(missing)}: those weren't linked as evidence."
        return _text(msg)

    async def _call_module_tool(self, name: str, args: dict) -> dict:
        try:
            full_dest, norm_rel = proj_modules.safe_module_path(self.hub.root, str(args.get("path") or ""))
        except ValueError as e:
            return _text(str(e), True)
        existed = full_dest.is_file()
        before = full_dest.read_text(encoding="utf-8", errors="replace") if existed else ""
        if name == "write_module":
            code = args.get("code")
            if not isinstance(code, str) or not code.strip():
                return _text("`code` must be a non-empty Python string", True)
            after = code.rstrip() + "\n"
        else:
            if not existed:
                return _text(f"{norm_rel} does not exist yet; use write_module to create it.", True)
            old_s = args.get("old_string")
            new_s = args.get("new_string")
            if not isinstance(old_s, str) or not old_s or not isinstance(new_s, str):
                return _text("`old_string` (non-empty) and `new_string` are required", True)
            if old_s not in before:
                return _text(f"`old_string` was not found in {norm_rel}; Read the file first.", True)
            after = before.replace(old_s, new_s, 1)

        try:
            ast.parse(after, filename=norm_rel)
        except SyntaxError as e:
            return _text(f"SyntaxError in {norm_rel} line {e.lineno}: {e.msg}", True)

        needs_review = existed and str(full_dest) not in self.created_files
        if needs_review and self.turn is not None:
            cid = secrets.token_hex(6)
            fut = asyncio.get_running_loop().create_future()
            self.calls[cid] = fut
            self.send({
                "type": "tool",
                "turn": self.turn["id"],
                "call": cid,
                "name": "approve_module",
                "args": {
                    "path": norm_rel,
                    "before": before,
                    "after": after,
                    "summary": str(args.get("summary") or ""),
                },
                "risk": [],
            })
            try:
                res = await fut
            finally:
                self.calls.pop(cid, None)
            if res.get("status") != "ok":
                return self._to_mcp(name, args, res)
            if isinstance(res.get("edited"), str) and res["edited"].strip():
                after = res["edited"].rstrip() + "\n"

        full_dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = full_dest.with_name(f".{full_dest.name}.tmp")
        tmp.write_text(after, encoding="utf-8")
        tmp.replace(full_dest)
        if not existed:
            self.created_files.add(str(full_dest))
        proj_modules._SYMBOL_CACHE.pop(str(full_dest), None)
        mtime = round(full_dest.stat().st_mtime, 3)
        self.hub._known_py_mtimes[norm_rel] = mtime
        parsed = proj_modules.parse_file_symbols(full_dest, norm_rel, self.hub.root) or {}
        mod_name = parsed.get("module") or proj_modules.rel_to_import_module(self.hub.root, norm_rel)
        sigs = [s["signature"] for s in (parsed.get("symbols") or [])]

        if self.turn is not None:
            self.send({
                "type": "module_event",
                "turn": self.turn["id"],
                "agent": self.turn["agent"],
                "action": "updated" if existed else "created",
                "path": norm_rel,
                "module": mod_name,
                "symbols": sigs,
                "existed": existed,
                "before": before,
                "after": after,
                "mtime": mtime,
                "summary": str(args.get("summary") or ""),
            })
        self.hub.broadcast({
            "type": "modules",
            "modules": proj_modules.index_project_modules(self.hub.root),
            "default_pkg": proj_modules.detect_default_package_dir(self.hub.root),
        })
        self.hub.broadcast({
            "type": "module_changed",
            "path": norm_rel,
            "module": mod_name,
            "mtime": mtime,
        })
        verb = "Updated" if existed else "Created"
        if not all(p.isidentifier() for p in mod_name.split(".")):
            return _text(f"{verb} {norm_rel}. Its name isn't a valid Python module name, so it can't be "
                         "imported: run it as a script, or ask before renaming it.")
        return _text(f"{verb} {norm_rel} (importable as `{mod_name}`, hot-reloaded in kernel).")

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
        if status == "declined" and name == "propose_plan":
            return _text("The researcher wants a different plan" + (f": {note}" if note else ".")
                         + " Revise it and propose again, or ask what they want.", True)
        if status == "declined":
            return _text("The researcher declined this" + (f": {note}" if note else ".")
                         + " Don't retry it as is.", True)
        if name == "read_notebook":
            cells = res.get("cells") or []
            include = args.get("include_outputs", True)
            per = 4000 if len(cells) <= 25 else 800
            text = "\n\n".join(out.cell_to_text(c, outputs=include, limit=per) for c in cells)
            return _text(out.clean_text(text or "(the notebook is empty)", 80_000))
        if name == "check_reproducibility":
            rep = doctor.audit_cells(
                res.get("cells") or [],
                kernel_vars=set(res.get("kernel_vars") or []),
                stale_ids=set(res.get("stale_ids") or []),
            )
            lines = [rep["summary"]]
            for item in rep["issues"]:
                cid = str(item.get("cell_id") or "")[:8]
                tag = item["severity"].upper()
                lines.append(f"- [{tag}] [cell {cid}] {item['message']}")
            return _text("\n".join(lines))
        if name == "ask_researcher":
            return _text(f"Researcher answered: {res.get('answer', '')}")
        if name == "propose_plan":
            return _text("The researcher approved the plan. Go ahead"
                         + (f"; they added: {note}" if note else ".")
                         + " When the results are in, call resolve_prediction.")
        if name == "resolve_prediction":
            return _text(f"Recorded: the prediction {args.get('outcome')}.")
        if name == "insert_markdown":
            cid = str(res.get("cell_id") or "")[:8]
            return _text(f"[cell {cid}] Markdown cell inserted.")
        if name == "delete_cell":
            cid = str(res.get("cell_id") or args.get("cell_id") or "")[:8]
            return _text(f"[cell {cid}] Cell deleted.")
        if name == "move_cell":
            cid = str(res.get("cell_id") or args.get("cell_id") or "")[:8]
            return _text(f"[cell {cid}] Cell moved.")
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
        content += [{"type": "image", "data": p, "mimeType": out.image_mime(p)} for p in pngs]
        return {"content": content, "isError": status == "interrupted" or bool(out.error_of(outputs))}


class ChatSession:
    """General side-panel research chat: read-only access to the active notebook
    (read_notebook + peek) and project files without inserting or mutating cells."""

    mcp_tools = CHAT_TOOLS

    def __init__(
        self,
        hub: "Hub",
        cid: str,
        window=None,
        *,
        title: str = "Chat 1",
        session_ids: dict | None = None,
        history: list[dict] | None = None,
        updated_at: float | None = None,
    ):
        self.hub, self.cid = hub, cid
        # every window showing this chat gets its messages (most recent last)
        self.windows: list = [window] if window is not None else []
        self.title = title
        self.token = secrets.token_hex(16)
        hub.by_token[self.token] = self
        self.agents: dict = {}
        self.session_ids: dict = {k: v for k, v in (session_ids or {}).items() if v}
        self.history: list[dict] = list(history or [])
        self.updated_at: float = updated_at or time.time()
        self.turn = None            # {"id", "agent", "stopping", "nb"}
        self._reaper = None

    def to_persist_dict(self) -> dict:
        return {
            "id": self.cid,
            "title": self.title,
            "session_ids": dict(self.session_ids),
            "history": self.history[-60:],
            "updated_at": self.updated_at,
        }

    @property
    def window(self):
        return self.windows[-1] if self.windows else None

    def send(self, msg: dict):
        for w in list(self.windows):
            w.send({**msg, "chat": self.cid})

    def join(self, window):
        """Make sure `window` gets this chat's messages."""
        if window in self.windows:
            self.windows.remove(window)
        self.windows.append(window)
        if self._reaper is not None:
            self._reaper.cancel()
            self._reaper = None

    def history_msg(self) -> dict:
        m = {"type": "chat_history", "chat": self.cid, "title": self.title, "messages": self.history[-60:]}
        if self.turn and "reply" in self.turn:
            # an answer still streaming: a window that (re)opens this tab picks it up mid-way
            m["live"] = {"turn": self.turn["id"], "agent": self.turn["agent"],
                         "text": "".join(self.turn["reply"]), "thought": "".join(self.turn["thought"]),
                         "activities": list(self.turn["activities"])}
        return m

    def attach(self, window):
        self.join(window)
        window.send(self.history_msg())

    def detach(self, window=None):
        if window is None:
            self.windows.clear()
        elif window in self.windows:
            self.windows.remove(window)
        if self.turn and not self.windows:
            asyncio.ensure_future(self.stop(self.turn["id"]))

    async def close(self):
        if self._reaper is not None:
            self._reaper.cancel()
        for a in self.agents.values():
            try:
                await a.close()
            except Exception:
                log.exception("closing chat agent")
        self.agents.clear()
        self.hub.by_token.pop(self.token, None)
        if self.hub.chats.get(self.cid) is self:
            del self.hub.chats[self.cid]

    def agent(self, name: str):
        if name not in self.agents:
            url = f"{self.hub.mcp_base}{self.token}"
            sid = self.session_ids.get(name)
            if name == "claude":
                self.agents[name] = claude_code.ClaudeCode(
                    self.hub.root, url, CHAT_SYSTEM + CLAUDE_EXTRA, sid
                )
            elif name == "agy":
                self.agents[name] = agy.Antigravity(
                    self.hub.root, url, CHAT_SYSTEM + AGY_EXTRA, sid,
                    on_catalog=lambda c: self.hub.set_catalog("agy", c),
                )
            else:
                raise ValueError(f"unknown agent {name!r}")
        return self.agents[name]

    async def run_turn(self, msg: dict):
        tid, name = msg.get("turn"), msg.get("agent") or "claude"
        if self.turn is not None:
            return self.send({"type": "chat_done", "turn": tid, "status": "error",
                              "error": "still answering the previous message"})
        nbid = msg.get("nb")
        nb_sess = self.hub.sessions.get(nbid) if nbid else None
        self.turn = {"id": tid, "agent": name, "stopping": False, "nb": nbid}
        try:
            t0 = time.monotonic()
            raw_text = msg.get("text", "")
            images = []
            for img in (msg.get("images") or [])[:6]:
                if isinstance(img, dict) and isinstance(img.get("data"), str) and img["data"]:
                    mime = img.get("media_type") or out.image_mime(img["data"])
                    if mime in _ALLOWED_IMAGE_MIMES:
                        data = img["data"].split(",", 1)[-1] if img["data"].startswith("data:") else img["data"]
                        images.append({"media_type": mime, "data": data.strip(), "name": img.get("name") or "image"})
            is_first_msg = not self.history
            self.history.append({
                "role": "user",
                "turn": tid,
                "text": raw_text,
                "images": [{"media_type": x["media_type"], "data": x["data"], "name": x["name"]} for x in images],
            })
            self.updated_at = time.time()
            if is_first_msg and re.match(r"^Chat \d+$", self.title) and raw_text.strip():
                self.title = proj_state.auto_chat_title(raw_text, self.title)
            self.hub.persist_chats()
            self.hub.broadcast(self.hub.chats_meta())
        except Exception as e:  # noqa: BLE001 - never leave the chat stuck busy
            log.exception("starting a chat turn")
            self.turn = None
            return self.send({"type": "chat_done", "turn": tid, "status": "error",
                              "error": str(e) or type(e).__name__})
        reply_buf: list[str] = []
        thought_buf: list[str] = []
        activities: list[str] = []
        self.turn.update(reply=reply_buf, thought=thought_buf, activities=activities)
        res = {"status": "error", "error": "unknown"}

        def on_ev(ev: dict):
            et = ev.get("type")
            if et == "session":
                if ev.get("id"):
                    self.session_ids[name] = ev["id"]
                else:
                    self.session_ids.pop(name, None)
            elif et == "tier":
                self.hub.set_agy_tier(ev.get("tier"))
            elif et == "usage":
                if name == "claude":
                    self.hub.usage[name] = ev
                    self.hub.broadcast({**ev, "type": "usage"})
            elif et == "text":
                chunk = ev.get("text", "")
                reply_buf.append(chunk)
                self.send({"type": "chat_text", "turn": tid, "agent": name, "text": chunk})
            elif et == "thought":
                chunk = ev.get("text", "")
                thought_buf.append(chunk)
                self.send({"type": "chat_thought", "turn": tid, "agent": name, "text": chunk})
            elif et == "activity":
                title = ev.get("title") or ""
                if title:
                    activities.append(title)
                self.send({"type": "chat_activity", "turn": tid, "agent": name,
                           "title": title, "warn": ev.get("warn")})

        try:
            agent = self.agent(name)
            first = not agent.session_id
            prompt = raw_text
            prior_block = ""
            if first and len(self.history) > 1:
                # Session was rewound (or restarted) with surviving prior chat turns:
                # feed ONLY the kept history so deleted turns never pollute context.
                kept_lines: list[str] = []
                for item in self.history[:-1][-20:]:
                    who = "Researcher" if item.get("role") == "user" else f"Assistant ({item.get('model') or item.get('agent') or 'agent'})"
                    body = out.neutralize(out.clean_text(str(item.get("text") or "").strip(), 2500))
                    if body:
                        kept_lines.append(f"[{who}]\n{body}")
                if kept_lines:
                    prior_block = (
                        "<prior_chat_transcript note='Conversation was rewound to this point; "
                        "later discarded turns are omitted.'>\n"
                        + "\n\n".join(kept_lines)
                        + "\n</prior_chat_transcript>"
                    )
            if msg.get("context") and nb_sess is not None:
                ctx = out.context_block(
                    msg["context"], path=nb_sess.path, kernel_cwd=nb_sess.kernel_cwd,
                    root=self.hub.root, first_turn=first, prompt_text=raw_text
                )
                prefix = f"{ctx}\n\n{prior_block}" if prior_block else ctx
                prompt = f"{prefix}\n\n{raw_text}"
            elif first:
                extra_blocks: list[str] = []
                rel_notes, notes_text = out.read_notes(self.hub.root)
                if notes_text.strip():
                    extra_blocks.append(
                        f'<project_research_notes path="{out.attr(rel_notes)}">\n'
                        f"{out.neutralize(out.clean_text(notes_text.strip(), 4000))}\n</project_research_notes>"
                    )
                if prior_block:
                    extra_blocks.append(prior_block)
                for sym in proj_modules.referenced_symbols(raw_text, self.hub.root):
                    extra_blocks.append(
                        f"<referenced_symbol path={sym['path']!r} symbol={sym['symbol']!r} "
                        f"lines='{sym['start_line']}-{sym['end_line']}'>\n```python\n{sym['source']}\n```\n</referenced_symbol>"
                    )
                if extra_blocks:
                    prompt = "\n\n".join(extra_blocks) + f"\n\n{raw_text}"
            else:
                sym_blocks = [
                    f"<referenced_symbol path={sym['path']!r} symbol={sym['symbol']!r} "
                    f"lines='{sym['start_line']}-{sym['end_line']}'>\n```python\n{sym['source']}\n```\n</referenced_symbol>"
                    for sym in proj_modules.referenced_symbols(raw_text, self.hub.root)
                ]
                if sym_blocks:
                    prompt = "\n\n".join(sym_blocks) + f"\n\n{raw_text}"
            model = msg.get("model")
            if name == "claude" and model == "default":
                model = None
            res = await agent.turn(prompt, model=model, effort=msg.get("effort"),
                                   images=images, emit=on_ev)
        except Exception as e:  # noqa: BLE001
            log.exception("chat turn failed")
            res = {"status": "error", "error": str(e) or type(e).__name__}
        finally:
            self.turn = None
        label = self.hub.model_label(name, res.get("model"))
        elapsed = round(time.monotonic() - t0, 1)
        full_reply = "".join(reply_buf).strip()
        if full_reply or res.get("status") == "error":
            self.history.append({
                "role": "assistant",
                "turn": tid,
                "agent": name,
                "model": label or name,
                "elapsed": elapsed,
                "text": full_reply,
                "thought": "".join(thought_buf).strip()[:4000],
                "activities": activities,
                "status": res.get("status"),
                "error": res.get("error"),
            })
        if name == "agy":
            asyncio.ensure_future(self.hub.refresh_agy_quota())
        self.updated_at = time.time()
        self.hub.persist_chats()
        self.hub.broadcast(self.hub.chats_meta())
        self.send({"type": "chat_done", "turn": tid, "agent": name,
                   "elapsed": elapsed, "model_label": label, **res})

    async def stop(self, tid):
        if not self.turn or (tid and self.turn["id"] != tid) or self.turn["stopping"]:
            return
        self.turn["stopping"] = True
        agent = self.agents.get(self.turn["agent"])
        if agent is not None:
            await agent.stop()

    async def warm(self, name: str):
        a = self.agent(name)
        if name == "agy" and not a.alive():
            try:
                await a.start(lambda ev: self.hub.set_agy_tier(ev.get("tier")) if ev.get("type") == "tier" else None)
            except Exception as e:  # noqa: BLE001
                self.send({"type": "chat_notice", "text": f"Antigravity didn't start: {e}"})

    async def reset(self):
        if self.turn:
            await self.stop(self.turn["id"])
        for a in list(self.agents.values()):
            try:
                await a.close()
            except Exception:
                log.exception("closing chat agent on reset")
        self.agents.clear()
        self.session_ids.clear()
        self.history.clear()
        self.updated_at = time.time()
        self.hub.persist_chats()
        self.hub.broadcast(self.hub.chats_meta())
        self.send({"type": "chat_history", "title": self.title, "messages": []})

    async def rewind(self, turn_id: str, *, edit: bool = False):
        """Truncate chat history from `turn_id` onwards and purge the agent session
        so subsequent turns re-seed cleanly from only the surviving messages."""
        if self.turn:
            await self.stop(self.turn["id"])
        cut_idx = next((i for i, m in enumerate(self.history) if m.get("turn") == turn_id), None)
        removed_user = None
        if cut_idx is not None:
            for item in self.history[cut_idx:]:
                if item.get("role") == "user":
                    removed_user = item
                    break
            self.history = self.history[:cut_idx]
        for a in list(self.agents.values()):
            try:
                await a.close()
            except Exception:
                log.exception("closing chat agent on rewind")
        self.agents.clear()
        self.session_ids.clear()
        self.updated_at = time.time()
        self.hub.persist_chats()
        self.hub.broadcast(self.hub.chats_meta())
        self.send({"type": "chat_history", "title": self.title, "messages": self.history[-60:]})
        if edit and removed_user is not None:
            self.send({
                "type": "chat_rewound_edit",
                "text": removed_user.get("text") or "",
                "images": removed_user.get("images") or [],
            })

    async def call_tool(self, name: str, args: dict) -> dict:
        if name not in CHAT_TOOL_NAMES:
            return _text(f"tool {name!r} is not available in general chat (read-only)", True)
        if self.window is None or self.turn is None or self.turn["stopping"]:
            return _text(CANCELLED, True)
        if name == "search_project":
            q = args.get("query")
            if not isinstance(q, str) or not q.strip():
                return _text("`query` must be a non-empty string", True)
            self.send({"type": "chat_activity", "turn": self.turn["id"], "agent": self.turn["agent"],
                       "title": f"searched the project for {q.strip()[:40]!r}"})
            return _text(memory.search_text(self.hub.root, q))
        nbid = self.turn.get("nb")
        nb_sess = self.hub.sessions.get(nbid) if nbid else None
        if nb_sess is None or nb_sess.window is None:
            return _text("No active notebook is attached to this chat message.", True)
        if name == "peek":
            code = args.get("code")
            if not isinstance(code, str) or not code.strip():
                return _text("`code` must be a non-empty string", True)
            risks, new_files = risk.check(code, nb_sess.kernel_cwd, nb_sess.created_files, allow_append=False)
            if risks or new_files:
                why = "; ".join(r["detail"] for r in risks) or "it writes files"
                return _text(f"peek is strictly read-only ({why}).", True)
            first = code.strip().splitlines()[0][:50]
            self.send({"type": "chat_activity", "turn": self.turn["id"],
                       "agent": self.turn["agent"], "title": f"peeked at {first}"})
        elif name == "read_notebook":
            self.send({"type": "chat_activity", "turn": self.turn["id"],
                       "agent": self.turn["agent"], "title": "read active notebook"})
        call_id = secrets.token_hex(6)
        fut = asyncio.get_running_loop().create_future()
        nb_sess.calls[call_id] = fut
        nb_sess.send({"type": "tool", "turn": f"chat:{self.turn['id']}", "chat_ro": True,
                      "call": call_id, "name": name, "args": args, "risk": []})
        try:
            res = await fut
        finally:
            nb_sess.calls.pop(call_id, None)
        return nb_sess._to_mcp(name, args, res)


class Hub:
    def __init__(self, serverapp):
        self.app = serverapp
        self.root = os.path.realpath(os.path.expanduser(serverapp.root_dir))
        self.windows: list = []     # most recently focused last
        self.sessions: dict = {}    # nbid -> NotebookSession
        self.chats: dict = {}       # chat_id -> ChatSession
        self.chat_ids: list[str] = []
        self.active_chat_id: str = "main"
        self.by_token: dict = {}    # MCP token -> NotebookSession | ChatSession
        self._load_persisted_chats()
        self.usage: dict = {}
        self.agy_tier: str | None = None
        self.hardware: dict = {}
        self.catalog: dict = catalog.load()  # last known; refreshed from the CLIs below
        self.fresh: set = set()  # agents whose list was confirmed since this server started
        self._open_waits: dict = {}
        self._agy_quota_lock = asyncio.Lock()
        self._known_py_mtimes: dict[str, float] = {
            m["path"]: m["mtime"] for m in proj_modules.index_project_modules(self.root)
        }
        self._hw_task = asyncio.ensure_future(self._hardware_loop())
        self._mod_task = asyncio.ensure_future(self._module_watch_loop())
        if claude_code.available():
            asyncio.ensure_future(self._refresh_claude_catalog())
        if agy.available():
            asyncio.ensure_future(self.refresh_agy_quota())

    def _load_persisted_chats(self):
        loaded = proj_state.load_chats(self.root)
        for t in loaded["tabs"]:
            cid = t["id"]
            self.chats[cid] = ChatSession(
                self, cid, None,
                title=t.get("title") or "Chat",
                session_ids=t.get("session_ids"),
                history=t.get("history"),
                updated_at=t.get("updated_at"),
            )
            self.chat_ids.append(cid)
        self.active_chat_id = loaded["active"]

    def chats_meta(self) -> dict:
        tabs = []
        for cid in list(self.chat_ids):
            cs = self.chats.get(cid)
            if cs is not None:
                tabs.append({
                    "id": cs.cid,
                    "title": cs.title,
                    "count": len(cs.history),
                    "busy": cs.turn is not None,
                })
        return {"type": "chat_tabs", "active": self.active_chat_id, "tabs": tabs}

    def persist_chats(self):
        tabs = [self.chats[cid].to_persist_dict() for cid in self.chat_ids if cid in self.chats]
        proj_state.save_chats(self.root, self.active_chat_id, tabs)

    def promote_chat(self, cs: ChatSession, nb_rel_path: str = "") -> str:
        real_root = Path(self.root).resolve()
        folder = self._safe_nb_dir(nb_rel_path)
        today = dt.date.today().isoformat()
        slug = re.sub(r"[^a-zA-Z0-9._-]+", "-", cs.title.lower()).strip("-") or "chat"
        base = f"{today}-{slug}"
        dest = folder / f"{base}.ipynb"
        n = 2
        while dest.exists():
            dest = folder / f"{base}-{n}.ipynb"
            n += 1
        nb_json = nb_export.promote_chat_to_notebook(cs.title, cs.history)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(json.dumps(nb_json, indent=1) + "\n", encoding="utf-8")
        self.broadcast({"type": "notebooks", "notebooks": self.list_project_notebooks()})
        return dest.resolve().relative_to(real_root).as_posix()

    def set_agy_tier(self, tier: str | None):
        if tier and tier != self.agy_tier:
            self.agy_tier = tier
            if "agy_quota" in self.usage:
                self.usage["agy_quota"] = {**self.usage["agy_quota"], "tier": tier}
                self.broadcast({**self.usage["agy_quota"], "type": "usage"})

    async def refresh_agy_quota(self):
        if not agy.available() or self._agy_quota_lock.locked():
            return
        async with self._agy_quota_lock:
            try:
                q = await catalog.agy_quota()
            except Exception:  # noqa: BLE001
                log.exception("cellmate: reading Antigravity usage failed")
                return
            if q:
                if self.agy_tier:
                    q["tier"] = self.agy_tier
                self.usage["agy_quota"] = q
                self.broadcast({**q, "type": "usage"})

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
                "usage": list(self.usage.values()), "notes": self.get_notes(),
                "notebooks": self.list_project_notebooks(), "hardware": self.hardware,
                "chat_tabs": self.chats_meta(),
                "modules": proj_modules.index_project_modules(self.root),
                "default_pkg": proj_modules.detect_default_package_dir(self.root)})
        asyncio.ensure_future(self._refresh_hardware())

    # ---- project index & research notes -----------------------------------------

    async def list_project_files(self, limit: int = 1500) -> list[str]:
        try:
            proc = await asyncio.create_subprocess_exec(
                "git", "-C", self.root, "ls-files", "--cached", "--others", "--exclude-standard",
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
            raw, _ = await asyncio.wait_for(proc.communicate(), 3)
            if proc.returncode == 0 and raw:
                files = [ln for ln in raw.decode(errors="replace").splitlines()
                         if ln and not any(part in _SKIP_DIRS for part in ln.split("/"))]
                return sorted(files)[:limit]
        except (OSError, asyncio.TimeoutError):
            pass
        found = []
        for dirpath, dirnames, filenames in os.walk(self.root):
            dirnames[:] = [d for d in dirnames if d not in _SKIP_DIRS and not d.startswith(".venv")]
            for fn in filenames:
                if fn.startswith("."):
                    continue
                rel = os.path.relpath(os.path.join(dirpath, fn), self.root).replace(os.sep, "/")
                found.append(rel)
                if len(found) >= limit * 2:
                    break
            if len(found) >= limit * 2:
                break
        return sorted(found)[:limit]

    def list_project_notebooks(self, limit: int = 25) -> list[dict]:
        open_paths = {s.path for s in self.sessions.values() if s.window is not None and s.path}
        nbs = []
        seen = 0
        for dirpath, dirnames, filenames in os.walk(self.root):
            dirnames[:] = [d for d in dirnames if d not in _SKIP_DIRS and not d.startswith(".")]
            seen += len(filenames) + len(dirnames)
            if seen > 50_000:  # a huge tree (cm run in $HOME, a data folder): stop looking
                break
            for fn in filenames:
                if not fn.endswith(".ipynb"):
                    continue
                full = os.path.join(dirpath, fn)
                try:
                    mtime = os.path.getmtime(full)
                except OSError:
                    continue
                rel = os.path.relpath(full, self.root).replace(os.sep, "/")
                nbs.append((mtime, rel, full))
        nbs.sort(reverse=True)
        out_list = []
        for mtime, rel, full in nbs[:limit]:
            summary, count = "", 0
            try:
                with open(full, encoding="utf-8") as f:
                    data = json.load(f)
                cells = data.get("cells") or []
                count = len(cells)
                for c in cells:
                    src = out._join(c.get("source")).strip()
                    if not src:
                        continue
                    role = ((c.get("metadata") or {}).get("cellmate") or {}).get("role")
                    if c.get("cell_type") == "markdown" or role == "prompt":
                        summary = src.splitlines()[0].lstrip("# ").strip()[:90]
                        break
                if not summary and cells:
                    first_src = out._join(cells[0].get("source")).strip()
                    summary = first_src.splitlines()[0][:80] if first_src else ""
            except (OSError, ValueError):
                pass
            out_list.append({"path": rel, "mtime": round(mtime, 1), "cells": count,
                             "summary": summary, "open": rel in open_paths})
        return out_list

    def get_notes(self) -> dict:
        rel, text = out.read_notes(self.root)
        return {"path": rel, "text": text}

    def save_notes(self, text: str, base: str | None = None) -> dict:
        """Save the drawer's lab notes. `base` is the text that edit started from: lines
        added to the file since (a finding the agent logged, an edit in another window or
        editor) are kept instead of being overwritten by the older copy."""
        if isinstance(base, str):
            _, current = out.read_notes(self.root)
            if current != base:
                gone = set(base.splitlines()) | set(text.splitlines())
                extra = [ln for ln in current.splitlines() if ln.strip() and ln not in gone]
                if extra:
                    text = text.rstrip("\n") + "\n" + "\n".join(extra) + "\n"
        full = Path(out.notes_path(self.root))
        rel = os.path.relpath(full, self.root).replace(os.sep, "/")
        full.parent.mkdir(parents=True, exist_ok=True)
        tmp = full.with_name(f".{full.name}.tmp")
        tmp.write_text(text, encoding="utf-8")
        tmp.replace(full)
        payload = {"path": rel, "text": text}
        self.broadcast({"type": "notes", **payload})
        return payload

    def memory_payload(self) -> dict:
        return {"type": "memory", "runs": memory.runs(self.root), "findings": memory.findings(self.root),
                "runs_path": memory.RUNS, "findings_path": memory.FINDINGS}

    def broadcast_memory(self):
        self.broadcast(self.memory_payload())


    # ---- hardware telemetry, export & fork --------------------------------------

    async def _probe_hardware(self) -> dict:
        hw: dict = {}
        try:
            import psutil
            vm = psutil.virtual_memory()
            hw["ram_used_gb"] = round((vm.total - vm.available) / (1024 ** 3), 1)
            hw["ram_total_gb"] = round(vm.total / (1024 ** 3), 1)
            hw["ram_pct"] = round(vm.percent)
        except Exception:
            try:
                mem: dict[str, int] = {}
                with open("/proc/meminfo", encoding="utf-8") as f:
                    for ln in f:
                        k, _, rest = ln.partition(":")
                        if k in ("MemTotal", "MemAvailable"):
                            mem[k] = int(rest.strip().split()[0])
                if "MemTotal" in mem and "MemAvailable" in mem:
                    tot = mem["MemTotal"] / (1024 ** 2)
                    used = (mem["MemTotal"] - mem["MemAvailable"]) / (1024 ** 2)
                    hw["ram_used_gb"] = round(used, 1)
                    hw["ram_total_gb"] = round(tot, 1)
                    hw["ram_pct"] = round(100 * used / tot) if tot else 0
            except OSError:
                pass
        nvsmi = shutil.which("nvidia-smi")
        if nvsmi:
            try:
                proc = await asyncio.create_subprocess_exec(
                    nvsmi,
                    "--query-gpu=index,name,utilization.gpu,memory.used,memory.total",
                    "--format=csv,noheader,nounits",
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.DEVNULL,
                )
                raw, _ = await asyncio.wait_for(proc.communicate(), 2)
                if proc.returncode == 0 and raw:
                    gpus = []
                    for ln in raw.decode(errors="replace").strip().splitlines():
                        parts = [p.strip() for p in ln.split(",")]
                        if len(parts) >= 5:
                            used_mb, tot_mb = float(parts[3]), float(parts[4])
                            gpus.append({
                                "index": int(parts[0]),
                                "name": parts[1],
                                "util_pct": int(float(parts[2])),
                                "vram_used_gb": round(used_mb / 1024, 1),
                                "vram_total_gb": round(tot_mb / 1024, 1),
                                "vram_pct": round(100 * used_mb / tot_mb) if tot_mb else 0,
                            })
                    if gpus:
                        hw["gpus"] = gpus
            except (OSError, ValueError, asyncio.TimeoutError):
                pass
        return hw

    async def _refresh_hardware(self):
        if not self.windows:
            return
        hw = await self._probe_hardware()
        if hw and hw != self.hardware:
            self.hardware = hw
            self.broadcast({"type": "hardware", **hw})

    async def _hardware_loop(self):
        try:
            while True:
                await asyncio.sleep(10)
                if self.windows:
                    await self._refresh_hardware()
        except asyncio.CancelledError:
            return

    async def _module_watch_loop(self):
        interval = 2.5
        try:
            while True:
                await asyncio.sleep(interval)
                if not self.windows:
                    continue
                # off the event loop: in a big tree the walk takes seconds, and a slow
                # scan backs the watcher off instead of stalling turns and the kernel
                t0 = time.monotonic()
                current = await asyncio.to_thread(proj_modules.index_project_modules, self.root)
                interval = min(60.0, max(2.5, 10 * (time.monotonic() - t0)))
                cur_map = {m["path"]: m for m in current}
                changed: list[dict] = []
                for path, entry in cur_map.items():
                    old_m = self._known_py_mtimes.get(path)
                    if old_m is not None and entry["mtime"] > old_m + 1e-4:
                        changed.append(entry)
                if changed or set(cur_map) != set(self._known_py_mtimes):
                    self._known_py_mtimes = {p: e["mtime"] for p, e in cur_map.items()}
                    self.broadcast({
                        "type": "modules",
                        "modules": current,
                        "default_pkg": proj_modules.detect_default_package_dir(self.root),
                    })
                    for entry in changed:
                        self.broadcast({
                            "type": "module_changed",
                            "path": entry["path"],
                            "module": entry["module"],
                            "mtime": entry["mtime"],
                        })
        except asyncio.CancelledError:
            return

    def _safe_nb_dir(self, nb_rel_path: str) -> Path:
        real_root = Path(self.root).resolve()
        candidate = (real_root / os.path.dirname(nb_rel_path or "")).resolve()
        if candidate != real_root and real_root not in candidate.parents:
            return real_root
        return candidate

    def export_notebook(self, s: NotebookSession, fmt: str, nb_data: dict | None) -> dict:
        real_root = Path(self.root).resolve()
        folder = self._safe_nb_dir(s.path)
        stem = Path(s.path or "notebook.ipynb").stem
        if not isinstance(nb_data, dict):
            disk = (folder / Path(s.path).name).resolve()
            nb_data = json.loads(disk.read_text(encoding="utf-8"))
        if fmt == "py":
            dest = nb_export.script_dest(folder / f"{stem}.ipynb")
            res = nb_export.export_python(nb_data, dest, source_name=Path(s.path or "notebook.ipynb").name)
        else:
            dest = folder / f"{stem}-report.md"
            res = nb_export.export_markdown(nb_data, dest, title=stem)
            refs = papers.references_markdown(nb_data, self.root)
            if refs:
                with open(dest, "a", encoding="utf-8") as f:
                    f.write(f"\n\n{refs}\n")
        rel = dest.resolve().relative_to(real_root).as_posix()
        return {"format": fmt, "rel_path": rel, **{k: v for k, v in res.items() if k != "path"}}

    def fork_notebook(self, s: NotebookSession, nb_data: dict | None, up_to_cell_id: str | None,
                      requested_name: str | None) -> str:
        real_root = Path(self.root).resolve()
        folder = self._safe_nb_dir(s.path)
        src_name = Path(s.path or "notebook.ipynb").stem
        if not isinstance(nb_data, dict):
            disk = (folder / Path(s.path).name).resolve()
            nb_data = json.loads(disk.read_text(encoding="utf-8"))
        cells = list(nb_data.get("cells") or [])
        if up_to_cell_id:
            cut = next((i for i, c in enumerate(cells)
                        if str(c.get("id") or "").startswith(str(up_to_cell_id))), None)
            if cut is not None:
                cells = cells[: cut + 1]
        clean_slug = re.sub(r"[^a-zA-Z0-9._-]+", "-", (requested_name or f"{src_name}-fork").strip()).strip("-")
        if clean_slug.endswith(".ipynb"):
            clean_slug = clean_slug[: -len(".ipynb")]
        clean_slug = clean_slug or f"{src_name}-fork"
        dest = folder / f"{clean_slug}.ipynb"
        n = 2
        while dest.exists():
            dest = folder / f"{clean_slug}-{n}.ipynb"
            n += 1
        meta_copy = json.loads(json.dumps(nb_data.get("metadata") or {}))
        cm_meta = dict(meta_copy.get("cellmate") or {})
        cm_meta.pop("sessions", None)
        cm_meta["forked_from"] = {
            "path": s.path,
            "cell_id": up_to_cell_id or None,
            "at": dt.datetime.now().isoformat(timespec="seconds"),
        }
        meta_copy["cellmate"] = cm_meta
        forked = {
            "cells": cells,
            "metadata": meta_copy,
            "nbformat": nb_data.get("nbformat", 4),
            "nbformat_minor": nb_data.get("nbformat_minor", 5),
        }
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(json.dumps(forked, indent=1) + "\n", encoding="utf-8")
        self.broadcast({"type": "notebooks", "notebooks": self.list_project_notebooks()})
        return dest.resolve().relative_to(real_root).as_posix()

    def window_closed(self, w):
        if w in self.windows:
            self.windows.remove(w)
        for s in list(self.sessions.values()):
            if s.window is w:
                s.detach()
        for cs in list(self.chats.values()):
            if w in cs.windows:
                cs.detach(w)
        for fut in list(self._open_waits.values()):
            if not fut.done() and getattr(fut, "window", None) is w:
                fut.set_result(False)

    async def dispatch(self, w, msg: dict):
        t = msg.get("type")
        nbid = msg.get("nb")
        s = self.sessions.get(nbid) if nbid else None
        if t == "attach":
            path = msg.get("path", "")
            raw_sessions = dict(msg.get("sessions") or {})
            if s is None:
                stale = [x for x in self.sessions.values() if x.window is None and path and x.path == path]
                collided = []
                if path and raw_sessions:
                    in_use = {
                        (k, v)
                        for other in self.sessions.values()
                        if other.window is not None and other.path and other.path != path
                        for k, v in other.session_ids.items()
                        if v
                    }
                    for k, v in list(raw_sessions.items()):
                        if v and (k, v) in in_use:
                            raw_sessions.pop(k, None)
                            collided.append(k)
                # Register `self.sessions[nbid]` synchronously BEFORE any `await` so a
                # back-to-back `warm` or `prompt` message on the same socket never races `attach`.
                s = self.sessions[nbid] = NotebookSession(self, nbid, path, w, raw_sessions)
                for k in collided:
                    s.send({"type": "session", "agent": k, "id": None})
                if collided:
                    s.send({"type": "notice", "text": "Started a fresh conversation for this copy of the notebook."})
                if path:
                    s.send({"type": "checkpoints", "checkpoints": proj_state.list_checkpoints(self.root, path)})
                for old in stale:
                    await old.close()
            else:
                s.path = path or s.path
                s.attach(w, raw_sessions)
        elif t == "detach" and s is not None:
            await s.close()
        elif t == "path" and s is not None:
            old, new = s.path, msg.get("path", s.path)
            if old and new and old != new and str(new).endswith(".ipynb"):
                # renamed (the old file is gone) or saved as a new name (it isn't)
                renamed = not (Path(self.root) / old).exists()
                proj_state.move_checkpoints(self.root, old, new, keep_old=not renamed)
                if renamed and memory.rename_notebook(self.root, old, new):
                    self.broadcast(self.memory_payload())
            s.path = new
            if s.path:
                s.send({"type": "checkpoints", "checkpoints": proj_state.list_checkpoints(self.root, s.path)})
        elif t == "prompt" and s is not None:
            await s.run_turn(msg)
        elif t == "stop" and s is not None:
            await s.stop(msg.get("turn"))
        elif t == "reset" and s is not None:
            await s.reset(msg.get("agent"))
        elif t == "tool_result" and s is not None:
            s.tool_result(msg)
        elif t == "warm" and s is not None:
            await s.warm(msg.get("agent") or "claude")
        elif t == "files":
            w.send({"type": "files", "files": await self.list_project_files()})
        elif t == "modules":
            mods = proj_modules.index_project_modules(self.root)
            self._known_py_mtimes = {m["path"]: m["mtime"] for m in mods}
            w.send({
                "type": "modules",
                "modules": mods,
                "default_pkg": proj_modules.detect_default_package_dir(self.root),
            })
        elif t == "papers_get":
            w.send({"type": "papers", "papers": papers.listing(self.root)})
        elif t in ("paper_upload", "paper_arxiv"):
            req = msg.get("req")
            try:
                if t == "paper_upload":
                    import base64
                    data = base64.b64decode(str(msg.get("data") or "").split(",", 1)[-1])
                    rec = papers.add_pdf(self.root, str(msg.get("name") or "paper.pdf"), data)
                else:
                    rec = await asyncio.to_thread(papers.add_arxiv, self.root, str(msg.get("text") or ""))
            except Exception as e:  # noqa: BLE001 - network, bad file: tell the window
                log.info("adding a paper failed: %s", e)
                w.send({"type": "paper_error", "req": req, "error": str(e) or type(e).__name__})
            else:
                w.send({"type": "paper_added", "req": req, **rec})
                self.broadcast({"type": "papers", "papers": papers.listing(self.root)})
        elif t == "memory_get":
            w.send(self.memory_payload())
        elif t == "run_delete":
            if memory.delete_run(self.root, str(msg.get("id") or "")):
                self.broadcast_memory()
        elif t == "finding_delete":
            if memory.delete_finding(self.root, str(msg.get("id") or "")):
                self.broadcast_memory()
        elif t == "finding_status":
            ups = msg.get("updates")
            if isinstance(ups, dict) and memory.set_finding_status(self.root, ups):
                self.broadcast_memory()
        elif t == "flow" and s is not None:
            # live staleness: record a run (or a kernel restart), reply with the stale cells
            if msg.get("reset"):
                s.flow.reset()
            ran = msg.get("ran")
            if isinstance(ran, dict) and isinstance(ran.get("id"), str):
                s.flow.ran(ran["id"], str(ran.get("source") or ""), s.kernel_cwd)
            cells = [c for c in (msg.get("cells") or [])
                     if isinstance(c, dict) and isinstance(c.get("id"), str)]
            s.send({"type": "flow", "stale": s.flow.stale(cells, self.root)})
        elif t == "cell_imports" and s is not None:
            deps: dict[str, list[str]] = {}
            for item in (msg.get("cells") or []):
                if isinstance(item, dict) and item.get("id"):
                    imp = proj_modules.cell_local_module_imports(self.root, str(item.get("source") or ""))
                    if imp:
                        deps[str(item["id"])] = imp
            s.send({"type": "cell_imports_result", "deps": deps})
        elif t == "extract_module" and s is not None:
            try:
                dest = str(msg.get("dest_path") or "").strip() or proj_modules.companion_module_path(s.path)
                info = proj_modules.extract_cells_to_module(
                    self.root,
                    msg.get("cells") or [],
                    msg.get("target_ids") or [],
                    dest,
                )
                full_p = Path(self.root).resolve() / info["rel_path"]
                mtime = round(full_p.stat().st_mtime, 3)
                self._known_py_mtimes[info["rel_path"]] = mtime
                self.broadcast({
                    "type": "modules",
                    "modules": proj_modules.index_project_modules(self.root),
                    "default_pkg": proj_modules.detect_default_package_dir(self.root),
                })
                s.send({
                    "type": "module_extracted",
                    **info,
                    "mtime": mtime,
                    "generate_test": bool(msg.get("generate_test")),
                })
            except Exception as e:  # noqa: BLE001
                s.send({"type": "notice", "text": f"Extract to .py failed: {e}"})
        elif t == "module_revert":
            reverted_paths: list[str] = []
            reverted_mods: list[str] = []
            kept: list[str] = []
            for ed in reversed(msg.get("edits") or []):
                if not isinstance(ed, dict) or not ed.get("path"):
                    continue
                try:
                    full_p, norm_rel = proj_modules.safe_module_path(self.root, str(ed["path"]))
                except ValueError:
                    continue
                mod_name = proj_modules.rel_to_import_module(self.root, norm_rel)
                if isinstance(ed.get("after"), str) and full_p.is_file():
                    try:
                        current = full_p.read_text(encoding="utf-8", errors="replace")
                    except OSError:
                        current = None
                    if current is not None and current != ed["after"]:
                        # changed since the agent wrote it (by you, or a later turn): keep it
                        if norm_rel not in kept:
                            kept.append(norm_rel)
                        continue
                if ed.get("existed"):
                    full_p.parent.mkdir(parents=True, exist_ok=True)
                    full_p.write_text(str(ed.get("before") or ""), encoding="utf-8")
                    self._known_py_mtimes[norm_rel] = round(full_p.stat().st_mtime, 3)
                else:
                    if full_p.is_file():
                        full_p.unlink()
                    self._known_py_mtimes.pop(norm_rel, None)
                    # Clean up empty created helper dir if empty
                    if full_p.parent != Path(self.root).resolve():
                        try:
                            full_p.parent.rmdir()
                        except OSError:
                            pass
                proj_modules._SYMBOL_CACHE.pop(str(full_p), None)
                reverted_paths.append(norm_rel)
                reverted_mods.append(mod_name)
            self.broadcast({
                "type": "modules",
                "modules": proj_modules.index_project_modules(self.root),
                "default_pkg": proj_modules.detect_default_package_dir(self.root),
            })
            if s is not None:
                s.send({"type": "modules_reverted", "paths": reverted_paths, "modules": reverted_mods,
                        "kept": kept})
        elif t == "notebooks":
            w.send({"type": "notebooks", "notebooks": self.list_project_notebooks()})
        elif t == "notes_get":
            w.send({"type": "notes", **self.get_notes()})
        elif t == "notes_save":
            if isinstance(msg.get("text"), str):
                self.save_notes(msg["text"], msg.get("base"))
        elif t == "audit" and s is not None:
            rep = doctor.audit_cells(
                msg.get("cells") or [],
                kernel_vars=set(msg.get("kernel_vars") or []),
                stale_ids=set(msg.get("stale_ids") or []),
            )
            s.send({"type": "audit_result", **rep})
        elif t == "export" and s is not None:
            try:
                info = self.export_notebook(s, msg.get("format") or "md", msg.get("notebook"))
                s.send({"type": "exported", **info})
            except Exception as e:  # noqa: BLE001
                s.send({"type": "notice", "text": f"Export failed: {e}"})
        elif t == "fork" and s is not None:
            try:
                fork_rel = self.fork_notebook(s, msg.get("notebook"), msg.get("cell_id"), msg.get("name"))
                s.send({"type": "forked", "path": fork_rel})
            except Exception as e:  # noqa: BLE001
                s.send({"type": "notice", "text": f"Fork failed: {e}"})
        elif t in ("checkpoint_list", "checkpoint_save", "checkpoint_restore", "checkpoint_fork", "checkpoint_delete") and s is not None:
            if not s.path:
                return
            if t == "checkpoint_list":
                s.send({"type": "checkpoints", "checkpoints": proj_state.list_checkpoints(self.root, s.path)})
            elif t == "checkpoint_save":
                nb_payload = msg.get("notebook")
                if isinstance(nb_payload, dict):
                    saved, all_ckpts = proj_state.save_checkpoint(
                        self.root, s.path, nb_payload,
                        label=str(msg.get("label") or "Checkpoint"),
                        kind=str(msg.get("kind") or "manual"),
                    )
                    s.send({"type": "checkpoints", "saved": saved, "checkpoints": all_ckpts})
            elif t == "checkpoint_restore":
                ckpt = proj_state.get_checkpoint(self.root, s.path, str(msg.get("id") or ""))
                if ckpt is None:
                    s.send({"type": "notice", "text": "Checkpoint not found."})
                else:
                    cur_nb = msg.get("current_notebook")
                    if isinstance(cur_nb, dict):
                        proj_state.save_checkpoint(
                            self.root, s.path, cur_nb,
                            label="Before restore",
                            kind="before_restore",
                        )
                    s.send({
                        "type": "checkpoint_data",
                        "id": ckpt["id"],
                        "label": ckpt["label"],
                        "notebook": ckpt["notebook"],
                        "checkpoints": proj_state.list_checkpoints(self.root, s.path),
                    })
            elif t == "checkpoint_fork":
                ckpt = proj_state.get_checkpoint(self.root, s.path, str(msg.get("id") or ""))
                if ckpt is None:
                    s.send({"type": "notice", "text": "Checkpoint not found."})
                else:
                    stem = Path(s.path).stem
                    slug = re.sub(r"[^a-zA-Z0-9._-]+", "-", str(ckpt.get("label") or "ckpt").lower()).strip("-")[:20]
                    fork_rel = self.fork_notebook(s, ckpt["notebook"], None, msg.get("name") or f"{stem}-{slug}")
                    s.send({"type": "forked", "path": fork_rel})
            elif t == "checkpoint_delete":
                rem = proj_state.delete_checkpoint(self.root, s.path, str(msg.get("id") or ""))
                s.send({"type": "checkpoints", "checkpoints": rem})
        elif t == "usage_refresh":
            await self._refresh_hardware()
            await self.refresh_agy_quota()
        elif t in ("chat_attach", "chat_prompt", "chat_stop", "chat_reset", "chat_rewind", "chat_warm",
                   "chat_new", "chat_select", "chat_rename", "chat_close", "chat_promote"):
            cid = msg.get("chat") or self.active_chat_id or "main"
            if t == "chat_new":
                new_id = secrets.token_hex(4)
                n = len(self.chat_ids) + 1
                while any(self.chats[k].title == f"Chat {n}" for k in self.chat_ids if k in self.chats):
                    n += 1
                cs = self.chats[new_id] = ChatSession(self, new_id, w, title=f"Chat {n}")
                self.chat_ids.append(new_id)
                self.active_chat_id = new_id
                self.persist_chats()
                self.broadcast(self.chats_meta())
                cs.attach(w)
                return
            if t == "chat_select":
                if cid in self.chats:
                    self.active_chat_id = cid
                    self.persist_chats()
                    self.broadcast(self.chats_meta())
                    self.chats[cid].attach(w)
                return
            if t == "chat_rename":
                cs = self.chats.get(cid)
                new_title = str(msg.get("title") or "").strip()[:48]
                if cs is not None and new_title:
                    cs.title = new_title
                    self.persist_chats()
                    self.broadcast(self.chats_meta())
                return
            if t == "chat_close":
                cs = self.chats.get(cid)
                if cs is not None:
                    await cs.close()
                if cid in self.chat_ids:
                    self.chat_ids.remove(cid)
                if not self.chat_ids:
                    fresh_id = secrets.token_hex(4)
                    self.chats[fresh_id] = ChatSession(self, fresh_id, w, title="Chat 1")
                    self.chat_ids.append(fresh_id)
                if self.active_chat_id not in self.chats:
                    self.active_chat_id = self.chat_ids[-1]
                self.persist_chats()
                self.broadcast(self.chats_meta())
                self.chats[self.active_chat_id].attach(w)
                return
            cs = self.chats.get(cid)
            if cs is None:
                cs = self.chats[cid] = ChatSession(self, cid, w, title=f"Chat {len(self.chat_ids) + 1}")
                self.chat_ids.append(cid)
                self.persist_chats()
            if t == "chat_attach":
                w.send(self.chats_meta())
                cs.attach(w)
            elif t == "chat_prompt":
                cs.join(w)
                await cs.run_turn(msg)
            elif t == "chat_warm":
                cs.join(w)
                await cs.warm(msg.get("agent") or "claude")
            elif t == "chat_stop":
                await cs.stop(msg.get("turn"))
            elif t == "chat_reset":
                await cs.reset()
            elif t == "chat_rewind":
                await cs.rewind(str(msg.get("turn") or ""), edit=bool(msg.get("edit")))
            elif t == "chat_promote":
                try:
                    nb_Session = self.sessions.get(msg.get("nb")) if msg.get("nb") else None
                    rel = self.promote_chat(cs, nb_Session.path if nb_Session else "")
                    cs.send({"type": "chat_promoted", "path": rel})
                except Exception as e:  # noqa: BLE001
                    cs.send({"type": "chat_notice", "text": f"Couldn't promote chat: {e}"})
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
        fut = asyncio.get_running_loop().create_future()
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
        if self._hw_task is not None:
            self._hw_task.cancel()
        if self._mod_task is not None:
            self._mod_task.cancel()
        closing = [s.close() for s in list(self.sessions.values())]
        closing += [cs.close() for cs in list(self.chats.values())]
        await asyncio.gather(*closing, return_exceptions=True)
