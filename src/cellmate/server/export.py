"""Distill a notebook into a clean Markdown research report (with saved figures)
or a standalone runnable Python script (`# %%` cells)."""
from __future__ import annotations

import base64
import json
from pathlib import Path
import re

from . import outputs as out



_VERDICT = {"held": "Prediction held", "failed": "Prediction failed", "inconclusive": "Inconclusive"}


def plan_markdown(plan: dict) -> str:
    """A request's approved plan, its prediction and (once resolved) the outcome, as markdown."""
    lines = ["**Plan**" + (f": {plan['goal']}" if plan.get("goal") else "")]
    lines += [f"{i}. {step}" for i, step in enumerate(plan.get("steps") or [], 1)]
    if plan.get("estimate"):
        lines.append(f"\n*Estimate:* {plan['estimate']}")
    lines.append(f"\n*Prediction:* {plan.get('prediction', '')}")
    v = plan.get("verdict")
    if isinstance(v, dict) and v.get("outcome"):
        lines.append(f"\n*{_VERDICT.get(v['outcome'], v['outcome'])}:* {v.get('evidence', '')}")
    else:
        lines.append("\n*Outcome:* not resolved")
    return "\n".join(lines)

def _join(x) -> str:
    return "".join(x) if isinstance(x, list) else (x or "")


def export_markdown(nb_data: dict, dest_md: Path, *, title: str | None = None,
                    skip_folded: bool = True) -> dict:
    """Write `<dest_md>` and any extracted images under `<dest_md.stem>_figures/`."""
    cells = nb_data.get("cells") or []
    folded_ids: set[str] = set()
    if skip_folded:
        for c in cells:
            cm = ((c.get("metadata") or {}).get("cellmate") or {})
            if cm.get("role") == "prompt" and cm.get("folded"):
                turn_cells = list(cm.get("cells") or [])
                if len(turn_cells) > 1:
                    # Keep concluding markdown note if present
                    last_id = turn_cells[-1]
                    last_cell = next((x for x in cells if x.get("id") == last_id), None)
                    last_cm = ((last_cell or {}).get("metadata") or {}).get("cellmate") or {}
                    to_hide = turn_cells[:-1] if last_cm.get("note") else turn_cells
                    folded_ids.update(to_hide)

    fig_dir_name = f"{dest_md.stem}_figures"
    fig_dir = dest_md.parent / fig_dir_name
    fig_count = 0
    sections: list[str] = []
    helper_appendix: list[str] = []
    if title:
        sections.append(f"# {title}\n")

    for c in cells:
        cid = c.get("id") or ""
        if cid in folded_ids:
            continue
        cm = ((c.get("metadata") or {}).get("cellmate") or {})
        if cm.get("status") == "undone":
            continue
        ctype = c.get("cell_type", "code")
        src = _join(c.get("source")).strip()
        role = cm.get("role")

        if ctype == "markdown":
            if not src:
                continue
            # Extract any embedded nbformat cell attachments so links work outside Jupyter
            att = c.get("attachments") or {}
            rendered_src = src
            for att_name, bundle in att.items():
                if not isinstance(bundle, dict):
                    continue
                for mime, ext in (("image/png", "png"), ("image/jpeg", "jpg"), ("image/webp", "webp")):
                    if mime in bundle:
                        fig_count += 1
                        fig_dir.mkdir(parents=True, exist_ok=True)
                        fname = f"fig-{fig_count}.{ext}"
                        (fig_dir / fname).write_bytes(base64.b64decode(_join(bundle[mime]).strip()))
                        rendered_src = rendered_src.replace(f"attachment:{att_name}", f"{fig_dir_name}/{fname}")
                        break
            if role == "prompt":
                who = cm.get("model") or cm.get("agent") or "agent"
                q_lines = "\n".join(f"> {ln}" if ln else ">" for ln in rendered_src.splitlines())
                sections.append(f"> **Request ({who}):**\n{q_lines}")
                plan = cm.get("plan")
                if isinstance(plan, dict) and plan.get("status") == "approved":
                    sections.append(plan_markdown(plan))
            else:
                sections.append(rendered_src)
            continue

        # Code cell
        outputs = c.get("outputs") or []
        if not src and not outputs:
            continue
        is_helper = bool(cm.get("helper")) and skip_folded
        block_parts: list[str] = []
        if src:
            if is_helper:
                helper_appendix.append(f"```python\n{src}\n```")
            else:
                block_parts.append(f"```python\n{src}\n```")

        out_chunks: list[str] = []
        fig_refs: list[str] = []
        for o in outputs:
            ot = o.get("output_type")
            if ot == "stream":
                txt = out.clean_text(_join(o.get("text")), 4000).strip()
                if txt:
                    out_chunks.append(txt)
            elif ot in ("display_data", "execute_result"):
                data = o.get("data") or {}
                saved_img = False
                for mime, ext in (("image/png", "png"), ("image/jpeg", "jpg"), ("image/webp", "webp")):
                    if mime in data:
                        fig_count += 1
                        fig_dir.mkdir(parents=True, exist_ok=True)
                        fname = f"fig-{fig_count}.{ext}"
                        raw_b64 = _join(data[mime]).replace("\n", "").strip()
                        (fig_dir / fname).write_bytes(base64.b64decode(raw_b64))
                        fig_refs.append(f"![Figure {fig_count}]({fig_dir_name}/{fname})")
                        saved_img = True
                        break
                if saved_img:
                    continue
                if "image/svg+xml" in data:
                    fig_count += 1
                    fig_dir.mkdir(parents=True, exist_ok=True)
                    fname = f"fig-{fig_count}.svg"
                    (fig_dir / fname).write_text(_join(data["image/svg+xml"]), encoding="utf-8")
                    fig_refs.append(f"![Figure {fig_count}]({fig_dir_name}/{fname})")
                    continue
                txt, _ = out.outputs_to_text([o], images=False, limit=4000)
                if txt:
                    out_chunks.append(txt)
            elif ot == "error":
                txt, _ = out.outputs_to_text([o], images=False, limit=2000)
                if txt:
                    out_chunks.append(txt)

        if out_chunks:
            combined = "\n".join(out_chunks).strip()
            block_parts.append(f"```text\n{combined}\n```")
        if fig_refs:
            block_parts.extend(fig_refs)
        if block_parts:
            sections.append("\n\n".join(block_parts))

    if helper_appendix:
        appendix_body = "\n\n".join(helper_appendix)
        sections.append(
            "<details>\n<summary><strong>Appendix: Helper Definitions</strong></summary>\n\n"
            f"{appendix_body}\n\n</details>"
        )

    dest_md.parent.mkdir(parents=True, exist_ok=True)
    content = "\n\n".join(sections).rstrip() + "\n"
    dest_md.write_text(content, encoding="utf-8")
    return {"path": str(dest_md), "figures": fig_count}


_MAGIC_LINE = re.compile(r"^\s*(?:%[a-zA-Z_]\w*|![^\n]+)")


def _comment_out_magics(code: str) -> str:
    lines = []
    in_cell_magic = False
    for ln in code.splitlines():
        if ln.lstrip().startswith("%%"):
            in_cell_magic = True
        if in_cell_magic or _MAGIC_LINE.match(ln):
            lines.append(f"# [ipython] {ln}")
        else:
            lines.append(ln)
    return "\n".join(lines)


def export_python(nb_data: dict, dest_py: Path, *, source_name: str = "") -> dict:
    """Write a clean, runnable `# %%` Python script from a notebook."""
    header = [f'"""Generated from {source_name or dest_py.with_suffix(".ipynb").name}."""']
    blocks: list[str] = ["\n".join(header)]
    cells = nb_data.get("cells") or []
    code_cells = 0

    for c in cells:
        cm = ((c.get("metadata") or {}).get("cellmate") or {})
        if cm.get("status") == "undone":
            continue
        ctype = c.get("cell_type", "code")
        src = _join(c.get("source")).strip()
        if not src:
            continue
        role = cm.get("role")
        if ctype == "markdown":
            prefix = "Request: " if role == "prompt" else ""
            commented = "\n".join(
                f"# {prefix if i == 0 else ''}{ln}".rstrip()
                for i, ln in enumerate(src.splitlines())
            )
            blocks.append(f"# %% [markdown]\n{commented}")
        else:
            code_cells += 1
            blocks.append(f"# %%\n{_comment_out_magics(src)}")

    dest_py.parent.mkdir(parents=True, exist_ok=True)
    dest_py.write_text("\n\n\n".join(blocks).rstrip() + "\n", encoding="utf-8")
    return {"path": str(dest_py), "code_cells": code_cells}


def script_dest(nb_path: Path) -> Path:
    """Where a notebook's script export goes: `<stem>.py`, unless that is a file of the
    researcher's own (not an earlier export), which is never overwritten."""
    dest = nb_path.with_suffix(".py")
    n = 1
    while dest.exists():
        try:
            with open(dest, encoding="utf-8", errors="replace") as f:
                if f.readline().startswith('"""Generated from '):
                    return dest
        except OSError:
            pass
        dest = nb_path.with_name(f"{nb_path.stem}-script{'' if n == 1 else f'-{n}'}.py")
        n += 1
    return dest


def export_notebook_file(nb_path: Path, fmt: str, out_path: Path | None = None) -> dict:
    data = json.loads(nb_path.read_text(encoding="utf-8"))
    if fmt in ("md", "markdown"):
        dest = out_path or nb_path.with_name(f"{nb_path.stem}-report.md")
        return export_markdown(data, dest, title=nb_path.stem)
    if fmt in ("py", "python"):
        dest = out_path or script_dest(nb_path)
        return export_python(data, dest, source_name=nb_path.name)
    raise ValueError(f"unsupported export format {fmt!r} (expected 'md' or 'py')")


_FENCED_BLOCK_RE = re.compile(r"```([a-zA-Z0-9_+-]*)[ \t]*\n([\s\S]*?)```")
_PYTHON_FENCE_LANGS = {"", "py", "python", "python3", "ipython"}


def promote_chat_to_notebook(title: str, messages: list[dict]) -> dict:
    """Convert a Research Chat thread into a clean nbformat 4.5 notebook with
    alternating Markdown derivations and runnable Python code cells."""
    import secrets

    cells: list[dict] = []
    clean_title = (title or "Research Chat").strip()
    cells.append({
        "id": secrets.token_hex(6),
        "cell_type": "markdown",
        "metadata": {},
        "source": f"# {clean_title}\n\n*Promoted from Cellmate Research Chat.*",
    })

    for msg in messages or []:
        if not isinstance(msg, dict):
            continue
        role = msg.get("role")
        text = str(msg.get("text") or "").strip()
        images = msg.get("images") or []
        if role == "user":
            if not text and not images:
                continue
            attachments: dict[str, dict[str, str]] = {}
            refs: list[str] = []
            for idx, img in enumerate(images[:4]):
                if not isinstance(img, dict) or not img.get("data"):
                    continue
                mime = str(img.get("media_type") or "image/png")
                ext = "jpg" if "jpeg" in mime else "webp" if "webp" in mime else "png"
                raw_name = re.sub(r"[^a-zA-Z0-9._-]+", "_", str(img.get("name") or f"image-{idx + 1}.{ext}"))
                key = f"{idx + 1}-{raw_name}" if raw_name in attachments else raw_name
                attachments[key] = {mime: str(img["data"]).strip()}
                refs.append(f"![{key}](attachment:{key})")
            lines = text.splitlines() if text else ["Attached image"]
            heading = lines[0].strip()[:96]
            body_lines = lines[1:]
            md_parts = [f"## {heading}"]
            if body_lines:
                md_parts.append("\n".join(body_lines).strip())
            if refs:
                md_parts.append(" ".join(refs))
            cell_spec: dict = {
                "id": secrets.token_hex(6),
                "cell_type": "markdown",
                "metadata": {},
                "source": "\n\n".join(p for p in md_parts if p),
            }
            if attachments:
                cell_spec["attachments"] = attachments
            cells.append(cell_spec)
        elif role == "assistant" and text:
            pos = 0
            for m in _FENCED_BLOCK_RE.finditer(text):
                before = text[pos:m.start()].strip()
                lang = (m.group(1) or "").strip().lower()
                code = m.group(2).rstrip()
                if lang in _PYTHON_FENCE_LANGS and code.strip():
                    if before:
                        cells.append({
                            "id": secrets.token_hex(6),
                            "cell_type": "markdown",
                            "metadata": {},
                            "source": before,
                        })
                    cells.append({
                        "id": secrets.token_hex(6),
                        "cell_type": "code",
                        "execution_count": None,
                        "metadata": {},
                        "outputs": [],
                        "source": code,
                    })
                    pos = m.end()
                else:
                    # Keep non-Python fenced blocks (bash, json, sql) inside markdown prose
                    continue
            tail = text[pos:].strip()
            if tail:
                cells.append({
                    "id": secrets.token_hex(6),
                    "cell_type": "markdown",
                    "metadata": {},
                    "source": tail,
                })

    if not any(c["cell_type"] == "code" for c in cells):
        cells.append({
            "id": secrets.token_hex(6),
            "cell_type": "code",
            "execution_count": None,
            "metadata": {},
            "outputs": [],
            "source": "",
        })

    return {
        "cells": cells,
        "metadata": {
            "kernelspec": {"display_name": "Python 3", "language": "python", "name": "python3"},
            "language_info": {"name": "python"},
        },
        "nbformat": 4,
        "nbformat_minor": 5,
    }
