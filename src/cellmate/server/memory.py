"""Project memory: the run registry, findings tied to their evidence, the digest an agent
sees at the start of a conversation, and search across notebooks, runs, findings and notes.

Runs and findings are JSON Lines files in the project (`.cellmate/runs.jsonl`,
`.cellmate/findings.jsonl`), next to the lab notes, so they travel with the work and can be
committed. Findings are also appended to the lab notes as a readable bullet.

A finding's evidence is a set of cells, each with a fingerprint of its outputs when the
finding was logged. The browser compares fingerprints when the notebook is open and reports
`current`, `changed` (the output is different now) or `gone` (the cell was deleted).
"""
from __future__ import annotations

import codecs
import datetime as dt
import json
import os
import re
import secrets
import subprocess
from pathlib import Path

RUNS = ".cellmate/runs.jsonl"
FINDINGS = ".cellmate/findings.jsonl"
KINDS = ("result", "ruled_out", "open_question")
KIND_LABEL = {"result": "Results", "ruled_out": "Ruled out", "open_question": "Open questions"}
_SKIP_DIRS = {".git", ".venv", "venv", "env", "node_modules", "__pycache__", ".ipynb_checkpoints",
              ".cellmate", "dist", "build", ".tox", ".mypy_cache", ".pytest_cache", "site-packages"}


# ---- storage ---------------------------------------------------------------------

def _as_latin1(e: UnicodeDecodeError):
    return e.object[e.start:e.end].decode("latin-1"), e.end


# These files are edited and merged by hand. Bytes that aren't UTF-8 are read as latin-1
# rather than replaced, so that writing the text back doesn't lose characters.
codecs.register_error("cellmate_latin1", _as_latin1)


def read_text(path) -> str:
    with open(path, encoding="utf-8", errors="cellmate_latin1") as f:
        return f.read()


def _record(line: str) -> dict | None:
    try:
        rec = json.loads(line)
    except ValueError:
        return None
    return rec if isinstance(rec, dict) else None


def _read(root: str, rel: str) -> list[dict]:
    try:
        text = read_text(os.path.join(root, rel))
    except OSError:
        return []
    return [r for r in map(_record, text.split("\n")) if r is not None]


def _strings(rec: dict, **defaults: str) -> dict:
    return {k: rec[k] if isinstance(rec.get(k), str) else v for k, v in defaults.items()}


def _rewrite(root: str, rel: str, change) -> bool:
    """Apply `change(record)` (-> the same record, a new one, or None to delete) to a JSONL
    file. Lines it leaves alone, including ones that don't parse, are kept as they are."""
    path = os.path.join(root, rel)
    try:
        lines = read_text(path).split("\n")
    except OSError:
        return False
    out, changed = [], False
    for line in lines:
        rec = _record(line)
        new = None if rec is None else change(rec)
        if rec is not None and new != rec:
            changed = True
            if new is None:
                continue
            line = json.dumps(new, ensure_ascii=False)
        out.append(line)
    if changed:
        tmp = f"{path}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write("\n".join(out))
        os.replace(tmp, path)
    return changed


def rename_notebook(root: str, old: str, new: str) -> bool:
    """A notebook was renamed or moved: its runs and findings follow it."""
    def follow(rec):
        return {**rec, "notebook": new} if rec.get("notebook") == old else rec
    changed_runs = _rewrite(root, RUNS, follow)
    changed_findings = _rewrite(root, FINDINGS, follow)
    return changed_runs or changed_findings


def _append(root: str, rel: str, record: dict):
    path = os.path.join(root, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(record, ensure_ascii=False) + "\n")


def _now() -> str:
    return dt.datetime.now().isoformat(timespec="seconds")


def _git(root: str) -> dict | None:
    try:
        head = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=root, capture_output=True,
                              text=True, timeout=3)
        if head.returncode != 0:
            return None
        dirty = subprocess.run(["git", "status", "--porcelain", "--untracked-files=no"], cwd=root,
                               capture_output=True, text=True, timeout=3)
        return {"commit": head.stdout.strip(), "dirty": bool(dirty.stdout.strip())}
    except (OSError, subprocess.SubprocessError):
        return None


def _scalar(v):
    """JSON-safe scalar for configs and metrics: numbers stay numbers, the rest become short strings."""
    if isinstance(v, bool) or v is None:
        return v
    if isinstance(v, (int, float)):
        return v
    if isinstance(v, str):
        return v[:200]
    return json.dumps(v, ensure_ascii=False, default=str)[:200]


def _flat(d, prefix="") -> dict:
    """{'opt': {'lr': 1e-3}} -> {'opt.lr': 0.001}"""
    out = {}
    if not isinstance(d, dict):
        return out
    for k, v in d.items():
        key = f"{prefix}{k}"
        if isinstance(v, dict) and len(out) < 200:
            out.update(_flat(v, key + "."))
        else:
            out[key] = _scalar(v)
    return out


# ---- runs ------------------------------------------------------------------------

def runs(root: str) -> list[dict]:
    return [{**r, **_strings(r, id="", at="", name="?", notes="", notebook=""),
             **{k: r[k] if isinstance(r.get(k), dict) else {} for k in ("metrics", "config")}}
            for r in _read(root, RUNS)]


def add_run(root: str, *, name: str, metrics: dict, config: dict | None = None, notes: str = "",
            notebook: str = "", cell_id: str = "", agent: str = "") -> dict:
    rec = {
        "id": secrets.token_hex(4),
        "at": _now(),
        "name": name.strip()[:120],
        "metrics": _flat(metrics),
        "config": _flat(config or {}),
        "notes": (notes or "").strip()[:1000],
        "notebook": notebook,
        "cell_id": cell_id,
        "agent": agent,
    }
    git = _git(root)
    if git:
        rec["git"] = git
    _append(root, RUNS, rec)
    return rec


def delete_run(root: str, run_id: str) -> bool:
    return _rewrite(root, RUNS, lambda r: None if r.get("id") == run_id else r)


def _numeric_metrics(rs: list[dict]) -> list[str]:
    """Metric names in the order they first appear, most used first."""
    count: dict[str, int] = {}
    for r in rs:
        for k, v in (r.get("metrics") or {}).items():
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                count[k] = count.get(k, 0) + 1
    return sorted(count, key=lambda k: -count[k])


_LOWER_TOKENS = {"loss", "losses", "err", "errs", "error", "errors", "rmse", "mse", "mae",
                 "perplexity", "ppl", "wer", "cer", "fid", "time", "times", "runtime", "walltime",
                 "latency"}
# also as the end of a run-together word (`logloss`, `valerror`); the short ones would
# match `cancer`, `answer` and the like
_LOWER_SUFFIXES = ("loss", "error", "rmse", "mse", "mae", "perplexity", "latency")
_WORD = re.compile(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+")


def lower_is_better(metric: str) -> bool:
    words = (w.lower() for w in _WORD.findall(metric))
    return any(w in _LOWER_TOKENS or w.endswith(_LOWER_SUFFIXES) for w in words)


def best_runs(rs: list[dict], metric: str, n: int = 3) -> list[dict]:
    have = [r for r in rs if isinstance((r.get("metrics") or {}).get(metric), (int, float))]
    return sorted(have, key=lambda r: r["metrics"][metric], reverse=not lower_is_better(metric))[:n]


# ---- findings --------------------------------------------------------------------

def findings(root: str) -> list[dict]:
    """Findings that have a note; other fields that are missing or mistyped get defaults."""
    out = []
    for f in _read(root, FINDINGS):
        if not isinstance(f.get("note"), str) or not f["note"].strip():
            continue
        ev = f.get("evidence")
        rec = {**f, **_strings(f, id="", at="", kind="result", notebook="", status="current")}
        rec["kind"] = rec["kind"] if rec["kind"] in KINDS else "result"
        rec["evidence"] = [e for e in ev if isinstance(e, dict)] if isinstance(ev, list) else []
        out.append(rec)
    return out


def add_finding(root: str, *, note: str, kind: str = "result", notebook: str = "",
                evidence: list[dict] | None = None, agent: str = "") -> dict:
    rec = {
        "id": secrets.token_hex(4),
        "at": _now(),
        "kind": kind if kind in KINDS else "result",
        "note": note.strip()[:2000],
        "notebook": notebook,
        "evidence": [
            {"cell_id": str(e.get("cell_id", "")), "count": e.get("count"), "hash": str(e.get("hash", "")),
             "num": e.get("num")}
            for e in (evidence or []) if isinstance(e, dict) and e.get("cell_id")
        ],
        "status": "current",
        "agent": agent,
    }
    _append(root, FINDINGS, rec)
    return rec


def set_finding_status(root: str, updates: dict) -> bool:
    """updates: {finding id: current|changed|gone}. Returns whether anything changed."""
    def change(f: dict) -> dict:
        st = updates.get(f.get("id")) if isinstance(f.get("id"), str) else None
        return {**f, "status": st} if st in ("current", "changed", "gone") else f

    return _rewrite(root, FINDINGS, change)


def delete_finding(root: str, finding_id: str) -> bool:
    return _rewrite(root, FINDINGS, lambda f: None if f.get("id") == finding_id else f)


def finding_bullet(f: dict) -> str:
    """The lab-notes line for a finding."""
    tag = {"ruled_out": "Ruled out: ", "open_question": "Open question: "}.get(f.get("kind"), "")
    note = f.get("note", "")
    ev = f.get("evidence") or []
    where = ""
    if f.get("notebook"):
        cells = ", ".join(f"[{e['count']}]" if e.get("count") is not None else f"cell {e.get('num') or '?'}"
                          for e in ev)
        where = f" (evidence: {f['notebook']}{' ' + cells if cells else ''})"
    stamp = f.get("at", "")[:16].replace("T", " ")
    return f"- {tag}{note}{where}  *[{stamp}]*"


# ---- the digest an agent sees ----------------------------------------------------

def _fmt(v) -> str:
    if isinstance(v, float):
        return f"{v:.4g}"
    return str(v)


def digest(root: str, limit: int = 3500) -> str:
    """What the project has established so far, compactly: findings by kind (newest first,
    with stale evidence flagged), the best runs per main metric, and the latest runs."""
    fs, rs = findings(root), runs(root)
    if not fs and not rs:
        return ""
    parts = []
    if fs:
        for kind in KINDS:
            items = [f for f in reversed(fs) if f.get("kind", "result") == kind][:8]
            if not items:
                continue
            lines = []
            for f in items:
                flag = {"changed": " [evidence has changed since: re-check]",
                        "gone": " [evidence cell was deleted]"}.get(f.get("status"), "")
                src = f" ({f['notebook']})" if f.get("notebook") else ""
                lines.append(f"- {f['note']}{src}{flag}")
            parts.append(f"{KIND_LABEL[kind]}:\n" + "\n".join(lines))
    if rs:
        mets = _numeric_metrics(rs)[:3]
        for m in mets:
            best = best_runs(rs, m)
            arrow = "lowest" if lower_is_better(m) else "highest"
            parts.append(f"Best runs by {m} ({arrow} first): " + "; ".join(
                f"{r['name']} = {_fmt(r['metrics'][m])} [run {r['id']}]" for r in best))
        recent = rs[-5:][::-1]
        lines = []
        for r in recent:
            ms = ", ".join(f"{k}={_fmt(v)}" for k, v in list((r.get("metrics") or {}).items())[:4])
            lines.append(f"- {r['name']} [run {r['id']}, {r.get('at', '')[:10]}, {r.get('notebook') or '?'}]: {ms}")
        parts.append(f"Latest runs ({len(rs)} logged in all):\n" + "\n".join(lines))
    text = "\n\n".join(parts)
    if len(text) > limit:
        text = text[:limit].rsplit("\n", 1)[0] + "\n... (more in .cellmate/; use search_project)"
    return text


# ---- search ----------------------------------------------------------------------

def _join(x) -> str:
    return "".join(x) if isinstance(x, list) else (x or "")


def iter_notebooks(root: str, limit: int = 400):
    n = 0
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in _SKIP_DIRS and not d.startswith(".")]
        for fn in sorted(filenames):
            if fn.endswith(".ipynb"):
                yield os.path.join(dirpath, fn)
                n += 1
                if n >= limit:
                    return


def _snippet(text: str, terms: list[str], width: int = 160) -> str:
    low = text.lower()
    i = min((low.find(t) for t in terms if t in low), default=0)
    start = max(0, i - width // 3)
    s = text[start:start + width].replace("\n", " ⏎ ").strip()
    return ("…" if start else "") + s + ("…" if start + width < len(text) else "")


def search(root: str, query: str, limit: int = 20) -> list[dict]:
    """Every term must appear. Returns [{kind, where, text}] ranked by how often the terms occur,
    with requests, notes and findings ahead of code and outputs on ties."""
    terms = [t for t in re.split(r"\s+", query.lower().strip()) if t]
    if not terms:
        return []
    hits: list[tuple[float, dict]] = []

    def consider(kind: str, where: str, text: str, weight: float = 1.0):
        low = text.lower()
        if all(t in low for t in terms):
            score = sum(low.count(t) for t in terms) * weight
            hits.append((score, {"kind": kind, "where": where, "text": _snippet(text, terms)}))

    for f in findings(root):
        consider("finding", f"finding {f.get('id')} ({f.get('notebook') or 'project'})", f.get("note", ""), 3)
    for r in runs(root):
        blob = " ".join([r.get("name", ""), r.get("notes", ""),
                         " ".join(f"{k}={v}" for k, v in (r.get("config") or {}).items()),
                         " ".join(f"{k}={v}" for k, v in (r.get("metrics") or {}).items())])
        consider("run", f"run {r.get('id')} ({r.get('notebook') or '?'})", blob, 2)
    for rel in ("RESEARCH.md", ".cellmate/notes.md"):
        try:
            text = read_text(Path(root, rel))
        except OSError:
            continue
        for i, para in enumerate(re.split(r"\n\s*\n", text)):
            consider("notes", rel, para, 2)
    for path in iter_notebooks(root):
        rel = os.path.relpath(path, root)
        try:
            nb = json.loads(Path(path).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        for i, c in enumerate(nb.get("cells") or [], 1):
            cm = (c.get("metadata") or {}).get("cellmate") or {}
            if cm.get("status") == "undone":
                continue
            src = _join(c.get("source"))
            role = cm.get("role")
            kind = ("request" if role == "prompt" else "note" if c.get("cell_type") == "markdown" else "code")
            where = f"{rel} cell {i} [id {str(c.get('id', ''))[:8]}]"
            consider(kind, where, src, 2 if kind in ("request", "note") else 1)
            texts = []
            for o in c.get("outputs") or []:
                t = _join(o.get("text")) or _join((o.get("data") or {}).get("text/plain"))
                if t:
                    texts.append(t)
            if texts:
                consider("output", where, "\n".join(texts)[:20000], 0.8)
    hits.sort(key=lambda h: -h[0])
    return [h for _, h in hits[:limit]]


def search_text(root: str, query: str, limit: int = 20) -> str:
    found = search(root, query, limit)
    if not found:
        return f"Nothing in the project matches {query!r}."
    return "\n".join(f"- [{h['kind']}] {h['where']}: {h['text']}" for h in found)
