"""Out-of-band per-project persistence under $XDG_STATE_HOME/cellmate/projects/<slug>/
for multi-tab Research Chat threads and rolling Notebook Checkpoints.

Keeping these outside the git working tree ensures scratch chats and base64 figure
checkpoints survive restarts without ever dirtying `git status` or bloating `.ipynb`
files committed to version control."""
from __future__ import annotations

import copy
import datetime as dt
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import secrets
import shutil
import time

log = logging.getLogger("cellmate")

_CHAT_STOPWORDS = {
    "a", "an", "the", "please", "can", "could", "would", "you", "help", "me",
    "explain", "tell", "show", "about", "what", "how", "why", "is", "are", "in",
    "of", "for", "to", "with", "from", "and", "or", "this", "that",
}


def project_state_dir(root: str) -> Path:
    real = os.path.realpath(os.path.expanduser(root))
    base_name = re.sub(r"[^a-zA-Z0-9._-]+", "-", os.path.basename(real) or "root").strip("-") or "root"
    digest = hashlib.sha1(real.encode("utf-8")).hexdigest()[:10]
    xdg = os.environ.get("XDG_STATE_HOME") or str(Path.home() / ".local" / "state")
    return Path(xdg) / "cellmate" / "projects" / f"{base_name}-{digest}"


def _atomic_write_json(path: Path, data: object) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(f".{path.name}.{secrets.token_hex(4)}.tmp")
        tmp.write_text(json.dumps(data, indent=1), encoding="utf-8")
        tmp.replace(path)
    except OSError as e:
        log.warning("cellmate: couldn't persist state %s: %s", path, e)


# ---- Multi-tab Research Chat persistence ---------------------------------------

def auto_chat_title(text: str, fallback: str = "Chat") -> str:
    clean = re.sub(r"\s+", " ", (text or "").strip())
    if not clean:
        return fallback
    first_line = clean.splitlines()[0].strip()
    # Strip leading @mentions or markdown punctuation for a clean tab title
    words = re.findall(r"[A-Za-z0-9_./+-]+", first_line)
    kept = [w.lstrip("@") for w in words if w.lower().lstrip("@") not in _CHAT_STOPWORDS]
    source = kept[:4] if kept else [w.lstrip("@") for w in words[:4]]
    if not source:
        return fallback
    title = " ".join(source)
    if len(title) > 28:
        title = title[:27].rstrip() + "…"
    return title[0].upper() + title[1:] if title else fallback


def _chats_path(root: str) -> Path:
    return project_state_dir(root) / "chats.json"


def load_chats(root: str) -> dict:
    p = _chats_path(root)
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
        tabs = [
            {
                "id": str(t["id"]),
                "title": str(t.get("title") or "Chat"),
                "session_ids": dict(t.get("session_ids") or {}),
                "history": list(t.get("history") or [])[-60:],
                "updated_at": float(t.get("updated_at") or time.time()),
            }
            for t in (raw.get("tabs") or [])
            if isinstance(t, dict) and t.get("id")
        ]
        if tabs:
            active = str(raw.get("active") or tabs[0]["id"])
            if not any(t["id"] == active for t in tabs):
                active = tabs[0]["id"]
            return {"active": active, "tabs": tabs}
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return {
        "active": "main",
        "tabs": [
            {
                "id": "main",
                "title": "Chat 1",
                "session_ids": {},
                "history": [],
                "updated_at": round(time.time(), 1),
            }
        ],
    }


def save_chats(root: str, active: str, tabs: list[dict]) -> None:
    serialized = []
    for t in tabs[:24]:
        hist = []
        for m in (t.get("history") or [])[-60:]:
            entry = dict(m)
            if "images" in entry and isinstance(entry["images"], list):
                entry["images"] = [
                    img for img in entry["images"][:4]
                    if isinstance(img, dict) and len(str(img.get("data") or "")) <= 2_500_000
                ]
            hist.append(entry)
        serialized.append({
            "id": t["id"],
            "title": t.get("title") or "Chat",
            "session_ids": {k: v for k, v in (t.get("session_ids") or {}).items() if v},
            "history": hist,
            "updated_at": round(float(t.get("updated_at") or time.time()), 1),
        })
    _atomic_write_json(_chats_path(root), {"active": active, "tabs": serialized})


# ---- Out-of-band Notebook Checkpoints ------------------------------------------

def _ckpt_path(root: str, nb_path: str) -> Path:
    norm = (nb_path or "untitled.ipynb").replace("\\", "/").lstrip("/")
    key = hashlib.sha1(norm.encode("utf-8")).hexdigest()[:16]
    stem = re.sub(r"[^a-zA-Z0-9._-]+", "-", Path(norm).stem or "nb").strip("-")[:32]
    return project_state_dir(root) / "checkpoints" / f"{stem}-{key}.json"


def move_checkpoints(root: str, old_nb: str, new_nb: str, *, keep_old: bool = False) -> bool:
    """A notebook was renamed (or saved under a new name, `keep_old`): its checkpoints go too."""
    src, dst = _ckpt_path(root, old_nb), _ckpt_path(root, new_nb)
    if src == dst or not src.exists() or dst.exists():
        return False
    try:
        if keep_old:
            shutil.copyfile(src, dst)
        else:
            src.replace(dst)
    except OSError:
        return False
    return True


def _ckpt_summary(item: dict) -> dict:
    return {
        "id": item["id"],
        "label": item.get("label") or "Checkpoint",
        "kind": item.get("kind") or "manual",
        "at": item.get("at") or "",
        "ts": item.get("ts") or 0,
        "cell_count": int(item.get("cell_count") or 0),
    }


def _cells_fingerprint(nb_data: dict) -> str:
    cells = nb_data.get("cells") or []
    parts = []
    for c in cells:
        src = c.get("source")
        s = "".join(src) if isinstance(src, list) else str(src or "")
        parts.append(f"{c.get('id', '')}:{c.get('cell_type', '')}:{s}")
    return hashlib.sha1("\n---\n".join(parts).encode("utf-8", errors="replace")).hexdigest()


def _load_ckpt_items(root: str, nb_path: str) -> list[dict]:
    p = _ckpt_path(root, nb_path)
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
        if isinstance(raw, dict) and isinstance(raw.get("items"), list):
            return [x for x in raw["items"] if isinstance(x, dict) and x.get("id") and isinstance(x.get("notebook"), dict)]
    except (OSError, ValueError):
        pass
    return []


def list_checkpoints(root: str, nb_path: str) -> list[dict]:
    items = _load_ckpt_items(root, nb_path)
    return [_ckpt_summary(x) for x in reversed(items)]


def save_checkpoint(
    root: str,
    nb_path: str,
    nb_data: dict,
    *,
    label: str = "Checkpoint",
    kind: str = "manual",
    max_keep: int = 20,
) -> tuple[dict, list[dict]]:
    if not isinstance(nb_data, dict):
        raise ValueError("notebook payload must be a JSON object")
    items = _load_ckpt_items(root, nb_path)
    fp = _cells_fingerprint(nb_data)
    # Avoid duplicate auto-checkpoints when nothing changed since the latest snapshot
    if kind == "auto" and items and items[-1].get("fingerprint") == fp:
        return _ckpt_summary(items[-1]), [_ckpt_summary(x) for x in reversed(items)]

    nb_copy = copy.deepcopy(nb_data)
    cells = nb_copy.get("cells") or []
    now = dt.datetime.now()
    entry = {
        "id": secrets.token_hex(5),
        "label": (label or "Checkpoint").strip()[:72],
        "kind": kind,
        "at": now.strftime("%H:%M:%S"),
        "ts": round(time.time(), 1),
        "cell_count": len(cells),
        "fingerprint": fp,
        "notebook": nb_copy,
    }
    items.append(entry)
    if len(items) > max_keep:
        items = items[-max_keep:]
    _atomic_write_json(_ckpt_path(root, nb_path), {"path": nb_path, "items": items})
    return _ckpt_summary(entry), [_ckpt_summary(x) for x in reversed(items)]


def get_checkpoint(root: str, nb_path: str, ckpt_id: str) -> dict | None:
    for item in _load_ckpt_items(root, nb_path):
        if item["id"] == ckpt_id:
            return item
    return None


def delete_checkpoint(root: str, nb_path: str, ckpt_id: str) -> list[dict]:
    items = [x for x in _load_ckpt_items(root, nb_path) if x["id"] != ckpt_id]
    _atomic_write_json(_ckpt_path(root, nb_path), {"path": nb_path, "items": items})
    return [_ckpt_summary(x) for x in reversed(items)]
