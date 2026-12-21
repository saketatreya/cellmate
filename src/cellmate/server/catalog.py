"""Which models each agent offers, asked from the CLIs themselves (so new models
show up without a cellmate release) and kept on disk, so the menu is filled
the moment a notebook opens.

Shape, per agent:
  {"models": [{"id", "label", "description", "efforts": [...], "more": bool}],
   "default": {"model": id, "effort": level or ""}, "effort_label": str}

`effort` is Claude Code's --effort, or Antigravity's thinking level.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import shutil
import tempfile
from pathlib import Path

from .agents import child_env

log = logging.getLogger("cellmate")


def _cache_path() -> Path:
    base = os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state"
    return Path(base) / "cellmate" / "catalog.json"


def load() -> dict:
    try:
        return json.loads(_cache_path().read_text())
    except (OSError, ValueError):
        return {}


def save(catalog: dict) -> None:
    p = _cache_path()
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(catalog, indent=1))
        tmp.replace(p)
    except OSError as e:
        log.warning("cellmate: couldn't save the model list: %s", e)


# ---- Claude Code -----------------------------------------------------------------

def claude_from_initialize(models: list) -> dict:
    """From the `initialize` control response of `claude -p` stream-json."""
    by_resolved = {m.get("resolvedModel"): m for m in models if m.get("value") != "default"}
    out = []
    for m in models:
        label = m.get("displayName") or m["value"]
        if m.get("value") == "default":
            same = by_resolved.get(m.get("resolvedModel"))
            label = f"Default ({same['displayName']})" if same else "Default"
        out.append({"id": m["value"], "label": label, "description": m.get("description") or "",
                    "efforts": list(m.get("supportedEffortLevels") or []),
                    "more": bool(m.get("overflow")), "resolved": m.get("resolvedModel")})
    return {"models": out, "default": {"model": "default", "effort": ""}, "effort_label": "Effort"}


async def claude_models(timeout: float = 30) -> dict | None:
    exe = shutil.which("claude")
    if not exe:
        return None
    with tempfile.TemporaryDirectory(prefix="cellmate-") as cwd:
        proc = await asyncio.create_subprocess_exec(
            exe, "-p", "--input-format", "stream-json", "--output-format", "stream-json",
            "--verbose", "--tools", "", stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL, cwd=cwd,
            env=child_env(), limit=16 * 1024 * 1024, start_new_session=True)
        try:
            req = {"type": "control_request", "request_id": "models",
                   "request": {"subtype": "initialize"}}
            proc.stdin.write((json.dumps(req) + "\n").encode())
            await proc.stdin.drain()

            async def read():
                while True:
                    line = await proc.stdout.readline()
                    if not line:
                        return None
                    try:
                        m = json.loads(line)
                    except ValueError:
                        continue
                    if m.get("type") == "control_response":
                        return (m.get("response") or {}).get("response") or {}

            resp = await asyncio.wait_for(read(), timeout)
        except (asyncio.TimeoutError, OSError) as e:
            log.warning("cellmate: couldn't list Claude models: %r", e)
            resp = None
        finally:
            if proc.returncode is None:
                proc.kill()
            await proc.wait()
    if not resp or not resp.get("models"):
        return None
    return claude_from_initialize(resp["models"])


# ---- Antigravity -------------------------------------------------------------------

def agy_from_session(r: dict) -> dict | None:
    """From an ACP session/new or session/load result: model families from the
    `model` config option, each with the thinking levels it has in `models`."""
    opts = {o.get("id"): o for o in r.get("configOptions") or []}
    fam, lvl = opts.get("model"), opts.get("thought_level")
    flat = [m.get("modelId") for m in (r.get("models") or {}).get("availableModels") or []]
    if fam and fam.get("options"):
        levels = [v["value"] for v in (lvl or {}).get("options") or []]
        models = []
        for f in fam["options"]:
            fid = f["value"]
            own = [x for x in levels if f"{fid}-{x}" in flat]
            efforts = own if (own or fid in flat) else levels
            models.append({"id": fid, "label": f.get("name") or fid,
                           "description": f.get("description") or "",
                           "efforts": efforts, "more": False})
        return {"models": models,
                "default": {"model": fam.get("currentValue") or models[0]["id"],
                            "effort": (lvl or {}).get("currentValue") or ""},
                "effort_label": "Thinking"}
    if flat:  # an agy without config options: the flat model list, no levels
        names = {m["modelId"]: m.get("name") or m["modelId"]
                 for m in r["models"]["availableModels"]}
        return {"models": [{"id": i, "label": names[i], "description": "", "efforts": [],
                            "more": False} for i in flat],
                "default": {"model": r["models"].get("currentModelId") or flat[0], "effort": ""},
                "effort_label": "Thinking"}
    return None
