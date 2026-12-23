"""Turning notebook cells and outputs (nbformat JSON from the frontend) into
what the agent reads, and the per-turn context block."""
from __future__ import annotations

from html.parser import HTMLParser
import json
import os
import re

from . import memory
from . import papers

MAX_TEXT = 20_000     # chars of one cell's output sent to the agent
MAX_IMAGES = 4        # figures sent per tool result
MAX_CONTEXT = 24_000  # chars of the since-last-turn digest

_ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
_OPAQUE_REPR = re.compile(
    r"^<(?:[\w.]+ (?:object )?at 0x[0-9a-fA-F]+|IPython\.core\.display\.\w+ object|Figure size [^>]+)>$"
)
_IMAGE_MIMES = ("image/png", "image/jpeg", "image/webp")


# the tags cellmate wraps context in; text from files, papers and outputs mustn't open or close them
_WRAPPER_TAG = re.compile(
    r"<(?=/?(?:notebook_context|paper|project_memory|project_research_notes|referenced_notebook|"
    r"referenced_symbol|prior_chat_transcript)(?![\w-]))", re.I)


def neutralize(text) -> str:
    return _WRAPPER_TAG.sub("‹", str(text))


def attr(value) -> str:
    """An untrusted value for a double-quoted attribute of a wrapper tag."""
    return neutralize(value).replace('"', "&quot;").replace("\n", " ").replace("\r", " ")


def _join(x) -> str:
    return "".join(x) if isinstance(x, list) else (x or "")


def image_mime(b64: str) -> str:
    if b64.startswith("/9j/"):
        return "image/jpeg"
    if b64.startswith("UklGR"):
        return "image/webp"
    return "image/png"


class _HTMLText(HTMLParser):
    _SKIP = {"style", "script", "head"}
    _BLOCK = {"p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre"}
    _CELL = {"td", "th"}

    def __init__(self):
        super().__init__()
        self._skip = 0
        self._parts: list[str] = []
        self._in_row = False
        self._first_cell = True

    def handle_starttag(self, tag, attrs):
        t = tag.lower()
        if t in self._SKIP:
            self._skip += 1
            return
        if self._skip:
            return
        if t == "tr":
            self._in_row = True
            self._first_cell = True
            if self._parts and not self._parts[-1].endswith("\n"):
                self._parts.append("\n")
        elif t in self._CELL and self._in_row:
            if not self._first_cell:
                self._parts.append("\t")
            self._first_cell = False
        elif t in self._BLOCK:
            if self._parts and not self._parts[-1].endswith("\n"):
                self._parts.append("\n")

    def handle_endtag(self, tag):
        t = tag.lower()
        if t in self._SKIP and self._skip > 0:
            self._skip -= 1
            return
        if self._skip:
            return
        if t == "tr":
            self._in_row = False
            self._parts.append("\n")
        elif t in self._BLOCK and t != "br":
            if self._parts and not self._parts[-1].endswith("\n"):
                self._parts.append("\n")

    def handle_data(self, data):
        if self._skip:
            return
        text = re.sub(r"[ \t\r\n]+", " ", data) if self._in_row else data
        if self._in_row:
            text = text.strip()
        if text:
            self._parts.append(text)

    def text(self) -> str:
        raw = "".join(self._parts)
        lines = [ln.rstrip() for ln in raw.splitlines()]
        out: list[str] = []
        for ln in lines:
            if ln or (out and out[-1]):
                out.append(ln)
        return "\n".join(out).strip()


def html_to_text(html: str) -> str:
    p = _HTMLText()
    try:
        p.feed(html)
        p.close()
    except Exception:
        return ""
    return p.text()


def _svg_summary(svg: str) -> str:
    texts = []
    seen = set()
    for m in re.finditer(r"<text\b[^>]*>(.*?)</text>", svg, re.S | re.I):
        inner = re.sub(r"<[^>]+>", "", m.group(1)).strip()
        if inner and inner not in seen:
            seen.add(inner)
            texts.append(inner)
            if len(texts) >= 20:
                break
    return f"[svg figure: {', '.join(texts)}]" if texts else "[svg figure]"


def _plotly_summary(spec) -> str:
    if not isinstance(spec, dict):
        return "[plotly figure]"
    layout = spec.get("layout") or {}
    title = layout.get("title")
    if isinstance(title, dict):
        title = title.get("text")
    parts = [f"title={title!r}" for _ in (1,) if title]
    for ax in ("xaxis", "yaxis"):
        at = (layout.get(ax) or {}).get("title")
        if isinstance(at, dict):
            at = at.get("text")
        if at:
            parts.append(f"{ax[0]}={at!r}")
    traces = spec.get("data") or []
    tdesc = []
    for tr in traces[:6]:
        if isinstance(tr, dict):
            tt = tr.get("type", "scatter")
            nm = tr.get("name")
            xs = tr.get("x") or tr.get("values") or tr.get("y")
            n = f", n={len(xs)}" if isinstance(xs, list) else ""
            tdesc.append(f"{tt}" + (f"({nm!r}{n})" if nm else f"({n.lstrip(', ')})" if n else ""))
    if tdesc:
        more = f" +{len(traces) - 6} more" if len(traces) > 6 else ""
        parts.append("traces=" + ", ".join(tdesc) + more)
    return f"[plotly figure: {'; '.join(parts)}]" if parts else "[plotly figure]"


def clean_text(s: str, limit: int = MAX_TEXT) -> str:
    s = _ANSI.sub("", s)
    s = re.sub(r"[^\n]*\r(?!\n)", "", s)  # progress bars: keep each line's final state
    if len(s) <= limit:
        return s
    half = limit // 2
    return f"{s[:half]}\n... [{len(s) - limit} chars truncated] ...\n{s[-half:]}"


def _traceback(o: dict) -> str:
    lines = _ANSI.sub("", "\n".join(o.get("traceback") or [])).splitlines()
    if not lines:
        return f"{o.get('ename')}: {o.get('evalue')}"
    return "\n".join(lines[-40:])


def outputs_to_text(outputs: list, images: bool = True, max_images: int = MAX_IMAGES,
                    limit: int = MAX_TEXT):
    """nbformat outputs -> (text, [base64 image]). Text keeps the order of
    outputs, with [figure N] markers where images were."""
    chunks, pngs, last = [], [], None
    for o in outputs or []:
        t = o.get("output_type")
        if t == "stream":
            name = o.get("name")
            if name == "stderr" and last != "stderr":
                chunks.append("[stderr]\n")
            chunks.append(_join(o.get("text")))
            last = name
            continue
        last = None
        if t in ("display_data", "execute_result"):
            data = o.get("data") or {}
            pre = "[result] " if t == "execute_result" else ""
            img_mime = next((m for m in _IMAGE_MIMES if m in data), None)
            if img_mime:
                if images and len(pngs) < max_images:
                    pngs.append(_join(data[img_mime]).replace("\n", "").strip())
                    chunks.append(f"\n[figure {len(pngs)}]\n")
                else:
                    chunks.append("\n[figure]\n")
                continue
            plain = _join(data["text/plain"]).strip() if "text/plain" in data else ""
            opaque = not plain or bool(_OPAQUE_REPR.match(plain))
            if "text/markdown" in data and opaque:
                chunks.append(pre + _join(data["text/markdown"]) + "\n")
            elif "text/latex" in data and opaque:
                chunks.append(pre + _join(data["text/latex"]) + "\n")
            elif "application/vnd.plotly.v1+json" in data:
                chunks.append(pre + _plotly_summary(data["application/vnd.plotly.v1+json"]) + "\n")
            elif "image/svg+xml" in data and opaque:
                chunks.append(pre + _svg_summary(_join(data["image/svg+xml"])) + "\n")
            elif "text/html" in data and opaque:
                parsed = html_to_text(_join(data["text/html"]))
                chunks.append(pre + (parsed or plain or "[text/html output]") + "\n")
            elif "text/plain" in data:
                chunks.append(pre + _join(data["text/plain"]) + "\n")
            elif data:
                chunks.append(f"[{next(iter(data))} output]\n")
        elif t == "error":
            chunks.append("\n[traceback]\n" + _traceback(o) + "\n")
    return clean_text("".join(chunks).strip(), limit), pngs


def error_of(outputs: list):
    for o in outputs or []:
        if o.get("output_type") == "error":
            return o.get("ename"), o.get("evalue")
    return None


def _cell_line(c: dict) -> str:
    who = {"prompt": "the researcher's request to an agent", "agent": f"by {c.get('agent') or 'an agent'}"}
    tag = who.get(c.get("role") or "", "theirs")
    n = c.get("execution_count")
    run = f", run [{n}]" if n else ""
    return f"[cell {c.get('id', '?')[:8]}] {c.get('cell_type', 'code')}{run} ({tag})"


def cell_to_text(c: dict, outputs: bool = True, limit: int = 4000) -> str:
    src = _join(c.get("source"))
    fence = "```" + ("python" if c.get("cell_type") == "code" else "")
    out = f"{_cell_line(c)}\n{fence}\n{src.rstrip()}\n```"
    if outputs and c.get("outputs"):
        text, _ = outputs_to_text(c["outputs"], images=False, limit=limit)
        out += f"\noutput:\n{text}" if text else ""
    return out


def outline(cells: list) -> str:
    lines = []
    for c in cells:
        src = _join(c.get("source")).strip().splitlines()
        first = (src[0][:100] + (" ..." if len(src) > 1 else "")) if src else "(empty)"
        err = error_of(c.get("outputs"))
        lines.append(f"{_cell_line(c)}: {first}" + (f"  -> {err[0]}" if err else ""))
    return "\n".join(lines)


def notes_path(root: str) -> str:
    """Use RESEARCH.md at the project root if it already exists, else .cellmate/notes.md."""
    top = os.path.join(root, "RESEARCH.md")
    if os.path.isfile(top):
        return top
    return os.path.join(root, ".cellmate", "notes.md")


NOTES_LIMIT = 4000


def notes_excerpt(text: str, rel: str, limit: int = NOTES_LIMIT) -> str:
    """Long lab notes: the start (usually what the project is) and the end (the latest entries),
    with a pointer to the full file instead of a silent cut."""
    if len(text) <= limit:
        return text
    head, tail = text[: limit * 2 // 5], text[-(limit * 3 // 5):]
    head = head.rsplit("\n", 1)[0]
    tail = tail.split("\n", 1)[-1]
    omitted = len(text) - len(head) - len(tail)
    return (f"{head}\n\n[... {omitted} characters of older notes omitted here. The full notes are in "
            f"{rel}: read that file when earlier entries could matter.]\n\n{tail}")


def read_notes(root: str) -> tuple[str, str]:
    full = notes_path(root)
    rel = os.path.relpath(full, root).replace(os.sep, "/")
    try:
        return rel, memory.read_text(full)
    except OSError:
        return rel, ""


def notebook_digest(full_path: str, limit: int = 6000) -> str | None:
    """Compact summary of another .ipynb file (requests, markdown notes, and code outline)."""
    try:
        with open(full_path, encoding="utf-8") as f:
            nb = json.load(f)
    except (OSError, ValueError):
        return None
    items = []
    for i, raw in enumerate(nb.get("cells") or [], 1):
        meta = (raw.get("metadata") or {}).get("cellmate") or {}
        role = meta.get("role")
        ctype = raw.get("cell_type", "code")
        src = _join(raw.get("source")).strip()
        if not src and not raw.get("outputs"):
            continue
        if role == "prompt":
            items.append(f"[{i}] Request ({meta.get('agent') or 'agent'}): {src[:500]}")
        elif ctype == "markdown":
            tag = "Agent note" if role == "agent" else "Markdown"
            items.append(f"[{i}] {tag}:\n{src[:800]}")
        else:
            first = src.splitlines()[0][:120] if src else "(empty)"
            text, _ = outputs_to_text(raw.get("outputs") or [], images=False, limit=600)
            line = f"[{i}] Code: {first}" + (f" ({len(src.splitlines())} lines)" if "\n" in src else "")
            if text:
                line += f"\n  output: {text}"
            items.append(line)
    return clean_text("\n\n".join(items) or "(empty notebook)", limit)


_NB_MENTION = re.compile(r"(?:^|(?<=\s))@([\w./-]+\.ipynb)\b")


def referenced_notebooks(prompt_text: str, root: str, current_path: str) -> list[tuple[str, str]]:
    if not prompt_text or "@" not in prompt_text:
        return []
    real_root = os.path.realpath(root)
    cur_norm = os.path.normpath(os.path.join(real_root, current_path)) if current_path else ""
    seen = set()
    found = []
    for m in _NB_MENTION.finditer(prompt_text):
        rel = m.group(1)
        if rel in seen:
            continue
        seen.add(rel)
        full = os.path.realpath(os.path.join(real_root, rel))
        if not (full == real_root or full.startswith(real_root + os.sep)) or full == cur_norm:
            continue
        digest = notebook_digest(full)
        if digest:
            found.append((os.path.relpath(full, real_root).replace(os.sep, "/"), digest))
        if len(found) >= 3:
            break
    return found


def context_block(ctx: dict, *, path: str, kernel_cwd: str, root: str, first_turn: bool,
                  prompt_text: str = "") -> str:
    """The <notebook_context> block prepended to each request."""
    parts = [neutralize(f"Notebook: {path}  (kernel working directory: {kernel_cwd}; project root: {root})")]
    if ctx.get("kernel"):
        parts.append(f"Kernel: {neutralize(ctx['kernel'])}")
    if ctx.get("gpu"):
        parts.append(f"GPU: {neutralize(ctx['gpu'])}")
    if first_turn and ctx.get("forked_from"):
        ff = ctx["forked_from"]
        src_p = ff.get("path") if isinstance(ff, dict) else str(ff)
        if src_p:
            parts.append(f"Branch lineage: forked from {neutralize(src_p)}")
    if first_turn and ctx.get("rewound"):
        parts.append("The researcher rewound the notebook to here: later turns were deleted to clear "
                     "context, and this is a fresh conversation. The cells now in the notebook are the "
                     "record. Variables made only by deleted cells may linger in the kernel until it "
                     "restarts; don't build on them.")
    elif first_turn and ctx.get("cleaned"):
        parts.append("The researcher cleaned up this notebook: dead ends, scratch cells and their "
                     "requests were removed and the rest reorganized, and this is a fresh "
                     "conversation. The cells now in the notebook are the record. Variables made "
                     "only by removed cells may linger in the kernel until it restarts; don't build "
                     "on them.")
    if ctx.get("restarted"):
        parts.append("The kernel was restarted since your last turn: variables from before are "
                     "gone (cells are still in the notebook; re-run what you need).")
    if ctx.get("stale"):
        parts.append("Note: these cells were edited after their last run (their displayed outputs "
                     "and kernel variables reflect the older code): " + neutralize(", ".join(ctx["stale"])))
    if ctx.get("out_of_date"):
        parts.append("Out of date: these cells ran before something they depend on changed, so their "
                     "outputs and the variables they made may not match the notebook. Re-run them (or "
                     "say so) before relying on their results:\n"
                     + "\n".join(f"- {neutralize(line)}" for line in ctx["out_of_date"][:20]))
    if ctx.get("variables") is not None:
        parts.append("Variables in the kernel:\n" + (neutralize(ctx["variables"].strip()) or "(none)"))
    elif ctx.get("busy"):
        parts.append("The kernel is busy running a cell, so variables aren't listed; your code "
                     "will queue behind it.")
    if first_turn:
        rel_notes, notes_text = read_notes(root)
        if notes_text.strip():
            parts.append(f"<project_research_notes path={rel_notes!r}>\n"
                         f"{neutralize(notes_excerpt(notes_text.strip(), rel_notes))}\n</project_research_notes>")
        mem = memory.digest(root)
        if mem:
            parts.append("<project_memory>\nWhat this project has established so far (findings and "
                         "logged runs, from .cellmate/; search_project finds more):\n"
                         f"{neutralize(mem)}\n</project_memory>")
    parts.extend(papers.context_for(prompt_text, root))
    cells = ctx.get("cells") or []
    if first_turn and cells:
        parts.append("Notebook outline (read_notebook for full cells):\n" + neutralize(outline(cells)))
    for rel_nb, digest in referenced_notebooks(prompt_text, root, path):
        parts.append(f"<referenced_notebook path={rel_nb!r}>\n{neutralize(digest)}\n</referenced_notebook>")
    from . import modules as proj_modules
    for sym in proj_modules.referenced_symbols(prompt_text, root):
        parts.append(
            f"<referenced_symbol path={sym['path']!r} symbol={sym['symbol']!r} "
            f"lines='{sym['start_line']}-{sym['end_line']}'>\n```python\n{sym['source']}\n```\n</referenced_symbol>"
        )
    budget = MAX_CONTEXT
    ran = ctx.get("ran") or []
    if ran:
        shown = []
        for c in ran[-12:]:
            t = neutralize(cell_to_text(c))
            if budget - len(t) < 0:
                shown.append(f"{neutralize(_cell_line(c))} (not shown: context full; use read_notebook)")
                continue
            budget -= len(t)
            shown.append(t)
        parts.append("Since your last turn the researcher ran:\n\n" + "\n\n".join(shown))
    attached = ctx.get("attached") or []
    if len(attached) > 1:
        body = "\n\n".join(neutralize(cell_to_text(c, limit=6000)) for c in attached)
        parts.append(f"The researcher selected these {len(attached)} cells to ask about:\n\n" + body)
    elif len(attached) == 1:
        parts.append("The researcher is asking about this cell:\n" + neutralize(cell_to_text(attached[0], limit=8000)))
    return "<notebook_context>\n" + "\n\n".join(parts) + "\n</notebook_context>"
