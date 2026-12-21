"""Turning notebook cells and outputs (nbformat JSON from the frontend) into
what the agent reads, and the per-turn context block."""
from __future__ import annotations

import re

MAX_TEXT = 20_000     # chars of one cell's output sent to the agent
MAX_IMAGES = 4        # figures sent per tool result
MAX_CONTEXT = 24_000  # chars of the since-last-turn digest

_ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")


def _join(x) -> str:
    return "".join(x) if isinstance(x, list) else (x or "")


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
    """nbformat outputs -> (text, [base64 png]). Text keeps the order of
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
            if "image/png" in data:
                if images and len(pngs) < max_images:
                    pngs.append(_join(data["image/png"]).replace("\n", ""))
                    chunks.append(f"\n[figure {len(pngs)}]\n")
                else:
                    chunks.append("\n[figure]\n")
            elif "text/plain" in data:
                pre = "[result] " if t == "execute_result" else ""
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


def context_block(ctx: dict, *, path: str, kernel_cwd: str, root: str, first_turn: bool) -> str:
    """The <notebook_context> block prepended to each request."""
    parts = [f"Notebook: {path}  (kernel working directory: {kernel_cwd}; project root: {root})"]
    if ctx.get("kernel"):
        parts.append(f"Kernel: {ctx['kernel']}")
    if ctx.get("restarted"):
        parts.append("The kernel was restarted since your last turn: variables from before are "
                     "gone (cells are still in the notebook; re-run what you need).")
    if ctx.get("variables") is not None:
        parts.append("Variables in the kernel:\n" + (ctx["variables"].strip() or "(none)"))
    elif ctx.get("busy"):
        parts.append("The kernel is busy running a cell, so variables aren't listed; your code "
                     "will queue behind it.")
    cells = ctx.get("cells") or []
    if first_turn and cells:
        parts.append("Notebook outline (read_notebook for full cells):\n" + outline(cells))
    budget = MAX_CONTEXT
    ran = ctx.get("ran") or []
    if ran:
        shown = []
        for c in ran[-12:]:
            t = cell_to_text(c)
            if budget - len(t) < 0:
                shown.append(f"{_cell_line(c)} (not shown: context full; use read_notebook)")
                continue
            budget -= len(t)
            shown.append(t)
        parts.append("Since your last turn the researcher ran:\n\n" + "\n\n".join(shown))
    for c in ctx.get("attached") or []:
        parts.append("The researcher is asking about this cell:\n" + cell_to_text(c, limit=8000))
    return "<notebook_context>\n" + "\n\n".join(parts) + "\n</notebook_context>"
