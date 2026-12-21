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


def parse_agy_usage(payload: dict) -> dict | None:
    """Normalize `agy usage --json` output into used/remaining fractions and reset times."""
    if not isinstance(payload, dict) or payload.get("status") not in (None, "SUCCESS"):
        return None
    data = ((payload.get("command") or {}).get("data")) or payload.get("data") or {}
    raw_groups = data.get("groups")
    if not isinstance(raw_groups, list) or not raw_groups:
        return None
    groups = []
    for g in raw_groups:
        if not isinstance(g, dict):
            continue
        buckets: dict[str, dict] = {}
        for b in g.get("buckets") or []:
            if not isinstance(b, dict):
                continue
            win = b.get("window")
            rem = b.get("remaining_fraction")
            if win in ("5h", "weekly") and isinstance(rem, (int, float)):
                rem_f = max(0.0, min(1.0, float(rem)))
                buckets[win] = {
                    "remaining": round(rem_f, 4),
                    "used": round(1.0 - rem_f, 4),
                    "reset_time": b.get("reset_time") or "",
                    "description": b.get("description") or "",
                }
        if buckets:
            groups.append({
                "name": g.get("name") or "Models",
                "description": g.get("description") or "",
                "five_hour": buckets.get("5h"),
                "weekly": buckets.get("weekly"),
            })
    if not groups:
        return None
    primary = groups[0]
    return {
        "agent": "agy_quota",
        "groups": groups,
        "five_hour": (primary.get("five_hour") or {}).get("used"),
        "weekly": (primary.get("weekly") or {}).get("used"),
        "resets_at": (primary.get("five_hour") or {}).get("reset_time") or "",
    }


async def agy_quota(timeout: float = 25) -> dict | None:
    """Query `agy usage --json` for Antigravity account quota buckets."""
    exe = shutil.which("agy")
    if not exe:
        return None
    proc = await asyncio.create_subprocess_exec(
        exe, "usage", "--json",
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
        env=child_env(),
        start_new_session=True,
    )
    try:
        raw, _ = await asyncio.wait_for(proc.communicate(), timeout)
    except (asyncio.TimeoutError, OSError) as e:
        log.warning("cellmate: couldn't read Antigravity usage: %r", e)
        if proc.returncode is None:
            proc.kill()
        await proc.wait()
        return None
    if proc.returncode != 0 or not raw:
        return None
    for line in raw.decode(errors="replace").splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            parsed = parse_agy_usage(json.loads(line))
            if parsed:
                return parsed
        except ValueError:
            continue
    return None
