"""Papers as sources: PDFs in the project's `papers/` folder, fetched from arXiv or dropped
on the ask line, indexed in `.cellmate/papers.json`, @-mentionable down to the page.

When a request mentions a paper (`@papers/x.pdf`, `@papers/x.pdf#p5`, `#p5-7`), the context
names it with its title and page count, tells the agent to read it with its file tools, and
includes the text of the mentioned pages (or the opening pages) when `pdftotext` (poppler)
or `pypdf` is available to extract it.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import re
import shutil
import subprocess
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

FOLDER = "papers"
INDEX = ".cellmate/papers.json"
MAX_BYTES = 60 * 1024 * 1024
ARXIV = os.environ.get("CELLMATE_ARXIV_URL", "https://arxiv.org")
ARXIV_API = os.environ.get("CELLMATE_ARXIV_API", "https://export.arxiv.org/api/query")
_ARXIV_ID = re.compile(r"(?:arxiv\.org/(?:abs|pdf)/|arxiv:)?(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?/\d{7}(?:v\d+)?)",
                       re.I)
MENTION = re.compile(r"(?:^|(?<=\s))@([\w./-]+\.pdf)(?:#p(\d+)(?:-(\d+))?)?", re.I)
PER_PAPER_CHARS = 12_000


# ---- index -----------------------------------------------------------------------

def index(root: str) -> dict:
    try:
        data = json.loads(Path(root, INDEX).read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_index(root: str, data: dict):
    p = Path(root, INDEX)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_text(json.dumps(data, indent=1, ensure_ascii=False), encoding="utf-8")
    tmp.replace(p)


def listing(root: str) -> list[dict]:
    """Every PDF under papers/, with what the index knows about it."""
    idx = index(root)
    out = []
    folder = Path(root, FOLDER)
    if folder.is_dir():
        for p in sorted(folder.rglob("*.pdf")):
            rel = p.relative_to(root).as_posix()
            info = dict(idx.get(rel) or {})
            info["path"] = rel
            info.setdefault("title", p.stem)
            out.append(info)
    return out


def slug(text: str, limit: int = 60) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return s[:limit].rstrip("-") or "paper"


# ---- reading PDFs ----------------------------------------------------------------

def _pdfinfo(path: str) -> dict:
    exe = shutil.which("pdfinfo")
    if exe:
        try:
            r = subprocess.run([exe, path], capture_output=True, text=True, timeout=10)
            info = {}
            for line in r.stdout.splitlines():
                k, _, v = line.partition(":")
                info[k.strip().lower()] = v.strip()
            return {"pages": int(info.get("pages", "0") or 0), "title": info.get("title", ""),
                    "authors": info.get("author", "")}
        except (OSError, subprocess.SubprocessError, ValueError):
            pass
    try:
        from pypdf import PdfReader  # optional
        rd = PdfReader(path)
        meta = rd.metadata or {}
        return {"pages": len(rd.pages), "title": str(meta.get("/Title") or ""),
                "authors": str(meta.get("/Author") or "")}
    except Exception:  # noqa: BLE001 - not installed or not a readable PDF
        return {}


def pdf_text(path: str, first: int = 1, last: int | None = None) -> str | None:
    """Text of pages first..last (1-based), or None if nothing can extract it."""
    exe = shutil.which("pdftotext")
    if exe:
        args = [exe, "-enc", "UTF-8", "-f", str(first)]
        if last:
            args += ["-l", str(last)]
        try:
            r = subprocess.run(args + [path, "-"], capture_output=True, timeout=30)
            if r.returncode == 0:
                return r.stdout.decode("utf-8", "replace")
        except (OSError, subprocess.SubprocessError):
            pass
    try:
        from pypdf import PdfReader  # optional
        rd = PdfReader(path)
        pages = rd.pages[first - 1:last] if last else rd.pages[first - 1:]
        return "\n\f".join((p.extract_text() or "") for p in pages)
    except Exception:  # noqa: BLE001
        return None


# ---- adding papers ---------------------------------------------------------------

def _unique(root: str, name: str) -> Path:
    folder = Path(root, FOLDER)
    folder.mkdir(parents=True, exist_ok=True)
    stem, ext = os.path.splitext(name)
    p = folder / f"{stem}{ext}"
    n = 2
    while p.exists():
        p = folder / f"{stem}-{n}{ext}"
        n += 1
    return p


def _register(root: str, p: Path, meta: dict) -> dict:
    rel = p.relative_to(root).as_posix()
    info = _pdfinfo(str(p))
    rec = {k: v for k, v in {**{"title": info.get("title") or p.stem, "authors": info.get("authors", "")},
                             **{k: v for k, v in meta.items() if v}}.items() if v}
    rec["pages"] = info.get("pages") or meta.get("pages") or 0
    rec["added"] = dt.date.today().isoformat()
    idx = index(root)
    idx[rel] = rec
    _save_index(root, idx)
    return {"path": rel, **rec}


def add_pdf(root: str, filename: str, data: bytes) -> dict:
    if len(data) > MAX_BYTES:
        raise ValueError(f"the PDF is larger than {MAX_BYTES // (1024 * 1024)} MB")
    if not data.startswith(b"%PDF"):
        raise ValueError("that file isn't a PDF")
    base = slug(os.path.splitext(os.path.basename(filename or "paper"))[0]) + ".pdf"
    p = _unique(root, base)
    p.write_bytes(data)
    return _register(root, p, {})


def arxiv_id(text: str) -> str | None:
    m = _ARXIV_ID.search((text or "").strip())
    return m.group(1) if m else None


def _get(url: str, timeout: int = 30) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "cellmate (research notebook)"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = r.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("the PDF is too large")
    return data


def arxiv_meta(aid: str) -> dict:
    """Title, authors and year from the arXiv API (empty if unreachable)."""
    try:
        xml = _get(f"{ARXIV_API}?id_list={urllib.parse.quote(aid)}", timeout=15)
        ns = {"a": "http://www.w3.org/2005/Atom"}
        entry = ET.fromstring(xml).find("a:entry", ns)
        if entry is None:
            return {}
        title = " ".join((entry.findtext("a:title", "", ns) or "").split())
        authors = [" ".join((a.findtext("a:name", "", ns) or "").split()) for a in entry.findall("a:author", ns)]
        year = (entry.findtext("a:published", "", ns) or "")[:4]
        return {"title": title, "authors": ", ".join(authors[:8]) + (" et al." if len(authors) > 8 else ""),
                "year": year}
    except Exception:  # noqa: BLE001 - metadata is a nicety
        return {}


def add_arxiv(root: str, text: str) -> dict:
    aid = arxiv_id(text)
    if not aid:
        raise ValueError(f"no arXiv id in {text!r}")
    idx = index(root)
    for rel, rec in idx.items():
        if rec.get("arxiv") == aid and Path(root, rel).is_file():
            return {"path": rel, **rec, "existing": True}
    meta = arxiv_meta(aid)
    data = _get(f"{ARXIV}/pdf/{aid}")
    if not data.startswith(b"%PDF"):
        raise ValueError(f"arXiv didn't return a PDF for {aid}")
    name = f"{aid.replace('/', '-')}" + (f"-{slug(meta['title'], 40)}" if meta.get("title") else "") + ".pdf"
    p = _unique(root, name)
    p.write_bytes(data)
    return _register(root, p, {**meta, "arxiv": aid, "url": f"https://arxiv.org/abs/{aid}"})


# ---- what a mention adds to the context ------------------------------------------

def mentioned(prompt_text: str, root: str) -> list[tuple[str, int | None, int | None]]:
    """[(project-relative path, first page, last page)] for existing PDFs @-mentioned in the request."""
    real_root = os.path.realpath(root)
    found, seen = [], set()
    for m in MENTION.finditer(prompt_text or ""):
        rel = m.group(1)
        full = os.path.realpath(os.path.join(real_root, rel))
        if not full.startswith(real_root + os.sep) or not os.path.isfile(full):
            continue
        first = int(m.group(2)) if m.group(2) else None
        last = int(m.group(3)) if m.group(3) else first
        key = (rel, first, last)
        if key in seen:
            continue
        seen.add(key)
        found.append((os.path.relpath(full, real_root).replace(os.sep, "/"), first, last))
        if len(found) >= 3:
            break
    return found


def context_for(prompt_text: str, root: str) -> list[str]:
    from .outputs import attr, neutralize  # outputs imports this module

    blocks = []
    idx = index(root)
    for rel, first, last in mentioned(prompt_text, root):
        full = os.path.join(root, rel)
        rec = idx.get(rel) or {}
        pages = rec.get("pages") or _pdfinfo(full).get("pages") or 0
        title = rec.get("title") or Path(rel).stem
        who = ", ".join(x for x in (rec.get("authors"), rec.get("year")) if x)
        head = (f'<paper path="{attr(rel)}" title="{attr(title)}"' + (f' by="{attr(who)}"' if who else "")
                + (f' pages="{attr(pages)}"' if pages else "") + ">")
        focus = (f"The researcher points at page {first}." if first and first == last
                 else f"The researcher points at pages {first}-{last}." if first else "")
        cite = f"[{title}{', p. N' if pages else ''}]({rel}#page=N)"
        body = [x for x in (focus, f"Read it with your file tools when you need more than what is "
                            f"below. Cite it in notes as {cite}.") if x]
        if first:
            text = pdf_text(full, first, last)
        else:
            text = pdf_text(full, 1, min(pages, 4) if pages else 4)
        if text and text.strip():
            text = re.sub(r"[ \t]+\n", "\n", text).strip()
            if len(text) > PER_PAPER_CHARS:
                text = text[:PER_PAPER_CHARS] + "\n[... truncated: read the file for the rest]"
            span = (f"page {first}" if first == last else f"pages {first}-{last}") if first else "the opening pages"
            body.append(f"Text of {span}:\n{text}")
        blocks.append(head + "\n" + neutralize("\n".join(body)) + "\n</paper>")
    return blocks


def references_markdown(nb_data: dict, root: str) -> str:
    """A References section for an exported report: papers the notebook mentions or links."""
    texts = []
    for c in nb_data.get("cells") or []:
        src = c.get("source")
        texts.append("".join(src) if isinstance(src, list) else (src or ""))
    blob = "\n".join(texts)
    rels = []
    for m in re.finditer(r"@?((?:[\w.-]+/)*[\w.-]+\.pdf)", blob, re.I):
        rel = m.group(1)
        if rel not in rels and Path(root, rel).is_file():
            rels.append(rel)
    if not rels:
        return ""
    idx = index(root)
    lines = ["## References", ""]
    for i, rel in enumerate(rels, 1):
        rec = idx.get(rel) or {}
        parts = [rec.get("authors"), f"*{rec.get('title') or Path(rel).stem}*", rec.get("year")]
        entry = ". ".join(p for p in parts if p)
        link = rec.get("url") or rel
        lines.append(f"{i}. {entry}. [{link}]({link})")
    return "\n".join(lines)
