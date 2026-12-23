"""Project `.py` module & AST symbol indexing, `@file.py:Symbol` source context
injection, AST dependency-closed cell-to-module extraction, and cell-to-module
import dependency mapping for hot-reload & stale-instance alerts."""
from __future__ import annotations

import ast
import os
from pathlib import Path
import re
from typing import Any

from .outputs import neutralize

_SKIP_DIRS = {
    ".git", ".venv", "venv", "env", "node_modules", "__pycache__", ".ipynb_checkpoints",
    ".pytest_cache", ".mypy_cache", ".ruff_cache", "dist", "build", "target", ".cellmate",
}

# Cache of (abs_path) -> (mtime, parsed_module_entry)
_SYMBOL_CACHE: dict[str, tuple[float, dict]] = {}


def _join(x: Any) -> str:
    return "".join(x) if isinstance(x, list) else str(x or "")


def _clean_ipython_source(code: str) -> str:
    """Comment out IPython magic/shell lines so Python's `ast.parse` succeeds."""
    lines = []
    for ln in code.splitlines():
        s = ln.lstrip()
        if s.startswith(("%", "!")):
            lines.append(f"# {ln}")
        else:
            lines.append(ln)
    return "\n".join(lines)


def companion_module_path(nb_rel_path: str) -> str:
    """Build a valid, importable Python companion module path for any notebook
    (including dated notebooks like `2026-12-22.ipynb` -> `helpers/nb_2026_12_22_helpers.py`)."""
    stem = Path(nb_rel_path or "notebook.ipynb").stem
    ident = re.sub(r"[^a-zA-Z0-9_]+", "_", stem).strip("_") or "notebook"
    if ident[0].isdigit():
        ident = f"nb_{ident}"
    if not ident.endswith("_helpers"):
        ident = f"{ident}_helpers"
    return f"helpers/{ident}.py"


def detect_default_package_dir(root: str) -> str:
    """Detect the project's primary Python source folder (`src/<pkg>`, `src`, or `<pkg>`)."""
    r = Path(root).resolve()
    src = r / "src"
    if src.is_dir():
        pkgs = sorted(
            p.name for p in src.iterdir()
            if p.is_dir() and p.name not in _SKIP_DIRS and not p.name.endswith(".egg-info")
            and (p / "__init__.py").is_file()
        )
        if len(pkgs) == 1:
            return f"src/{pkgs[0]}"
        return "src"
    top_pkgs = sorted(
        p.name for p in r.iterdir()
        if p.is_dir() and p.name not in _SKIP_DIRS and p.name != "tests"
        and not p.name.startswith(".") and (p / "__init__.py").is_file()
    )
    if len(top_pkgs) == 1:
        return top_pkgs[0]
    return "src"


def safe_module_path(root: str, rel_path: str) -> tuple[Path, str]:
    """Validate and normalize a project-relative `.py` file path strictly inside `root`."""
    raw = (rel_path or "").strip().replace("\\", "/").lstrip("/")
    if not raw:
        raise ValueError("module path cannot be empty")
    if not raw.endswith(".py"):
        raw += ".py"
    parts = [p for p in raw.split("/") if p and p != "."]
    if not parts or any(p == ".." or p in _SKIP_DIRS for p in parts):
        raise ValueError(f"disallowed module path: {rel_path!r}")
    real_root = Path(root).resolve()
    # An existing file is used under its own name (e.g. `train-model.py`)
    exact = (real_root / "/".join(parts)).resolve()
    if real_root in exact.parents and exact.is_file():
        return exact, exact.relative_to(real_root).as_posix()
    # Sanitize leaf module filename if user passed hyphens or leading digits
    stem = Path(parts[-1]).stem
    if stem != "__init__":
        clean_stem = re.sub(r"[^a-zA-Z0-9_]+", "_", stem).strip("_") or "helpers"
        if clean_stem[0].isdigit():
            clean_stem = f"mod_{clean_stem}"
        parts[-1] = f"{clean_stem}.py"
    full = (real_root / "/".join(parts)).resolve()
    if full == real_root or real_root not in full.parents:
        raise ValueError(f"path escapes project root: {rel_path!r}")
    norm_rel = full.relative_to(real_root).as_posix()
    return full, norm_rel


def rel_to_import_module(root: str, rel_path: str) -> str:
    """Convert a project-relative `.py` path to its canonical dotted Python module name."""
    r = Path(root).resolve()
    norm = rel_path.replace("\\", "/").lstrip("/")
    if norm.endswith(".py"):
        norm = norm[:-3]
    parts = [p for p in norm.split("/") if p]
    if parts and parts[-1] == "__init__":
        parts = parts[:-1]
    # Standard `src/<pkg>/...` layout when `src/` itself has no `__init__.py`
    if (
        len(parts) >= 2
        and parts[0] == "src"
        and not (r / "src" / "__init__.py").is_file()
        and (r / "src" / parts[1] / "__init__.py").is_file()
    ):
        parts = parts[1:]
    return ".".join(parts)


# ---- AST Symbol Indexing & @file.py:Symbol Extraction --------------------------

def _format_signature(node: ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef) -> str:
    if isinstance(node, ast.ClassDef):
        bases = [ast.unparse(b) for b in node.bases[:3]] if hasattr(ast, "unparse") else []
        return f"class {node.name}" + (f"({', '.join(bases)})" if bases else "")
    args = []
    for a in node.args.posonlyargs + node.args.args:
        if a.arg != "self":
            args.append(a.arg)
    if node.args.vararg:
        args.append(f"*{node.args.vararg.arg}")
    for a in node.args.kwonlyargs:
        args.append(a.arg)
    if node.args.kwarg:
        args.append(f"**{node.args.kwarg.arg}")
    shown = ", ".join(args[:5]) + (", …" if len(args) > 5 else "")
    prefix = "async def" if isinstance(node, ast.AsyncFunctionDef) else "def"
    return f"{prefix} {node.name}({shown})"


def parse_file_symbols(full_path: Path, rel_path: str, root: str) -> dict | None:
    try:
        st = full_path.stat()
    except OSError:
        return None
    key = str(full_path)
    cached = _SYMBOL_CACHE.get(key)
    if cached and cached[0] == st.st_mtime:
        return cached[1]
    try:
        src = full_path.read_text(encoding="utf-8", errors="replace")
        tree = ast.parse(src, filename=rel_path)
    except (OSError, SyntaxError):
        return None
    symbols = []
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            if node.name.startswith("_") and not node.name.startswith("__"):
                # Still include private helpers? Keep public + non-dunder or include all non-dunder:
                pass
            kind = "class" if isinstance(node, ast.ClassDef) else "function"
            symbols.append({
                "name": node.name,
                "kind": kind,
                "signature": _format_signature(node),
                "line": node.lineno,
                "end_line": getattr(node, "end_lineno", node.lineno),
            })
    entry = {
        "path": rel_path,
        "module": rel_to_import_module(root, rel_path),
        "mtime": round(st.st_mtime, 3),
        "lines": len(src.splitlines()),
        "symbols": symbols,
    }
    _SYMBOL_CACHE[key] = (st.st_mtime, entry)
    return entry


def index_project_modules(root: str, limit_files: int = 120) -> list[dict]:
    """Scan project `.py` modules (excluding tests/hidden/venv) and index their AST symbols."""
    real_root = Path(root).resolve()
    candidates: list[tuple[float, Path, str]] = []
    for dirpath, dirnames, filenames in os.walk(real_root):
        dirnames[:] = sorted(
            d for d in dirnames
            if d not in _SKIP_DIRS and not d.startswith(".") and not d.endswith(".egg-info")
        )
        for fn in filenames:
            if not fn.endswith(".py") or fn.startswith("."):
                continue
            full = Path(dirpath) / fn
            rel = full.relative_to(real_root).as_posix()
            try:
                mtime = full.stat().st_mtime
            except OSError:
                continue
            candidates.append((mtime, full, rel))
    # Prefer non-test modules first, sorted by recency
    candidates.sort(key=lambda item: (item[2].startswith("tests/") or "/test_" in f"/{item[2]}", -item[0]))
    out = []
    for _, full, rel in candidates[:limit_files]:
        parsed = parse_file_symbols(full, rel, str(real_root))
        if parsed is not None:
            out.append(parsed)
    return out


_SYM_MENTION_RE = re.compile(r"(?:^|(?<=[\s([{\"'`]))@([\w./-]+\.py):([A-Za-z_]\w*)\b")


def referenced_symbols(prompt_text: str, root: str) -> list[dict]:
    """Extract exact AST source definitions for any `@path/to/file.py:Symbol` mentions."""
    if not prompt_text or "@" not in prompt_text or ".py:" not in prompt_text:
        return []
    real_root = Path(root).resolve()
    seen: set[tuple[str, str]] = set()
    found: list[dict] = []
    for m in _SYM_MENTION_RE.finditer(prompt_text):
        rel, sym_name = m.group(1), m.group(2)
        if (rel, sym_name) in seen:
            continue
        seen.add((rel, sym_name))
        full = (real_root / rel).resolve()
        if full == real_root or real_root not in full.parents or not full.is_file():
            continue
        try:
            src = full.read_text(encoding="utf-8", errors="replace")
            tree = ast.parse(src, filename=rel)
        except (OSError, SyntaxError):
            continue
        lines = src.splitlines()
        for node in tree.body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node.name == sym_name:
                start = max(1, node.lineno)
                if getattr(node, "decorator_list", None):
                    start = min(start, *(d.lineno for d in node.decorator_list))
                end = min(len(lines), getattr(node, "end_lineno", node.lineno))
                snippet = "\n".join(lines[start - 1 : end])
                if len(snippet) > 6000:
                    snippet = snippet[:6000] + "\n# ... [truncated]"
                found.append({
                    "path": full.relative_to(real_root).as_posix(),
                    "symbol": sym_name,
                    "start_line": start,
                    "end_line": end,
                    "source": neutralize(snippet),
                })
                break
        if len(found) >= 5:
            break
    return found


# ---- AST Dependency-Closed Cell Extraction (`Extract to .py`) ------------------

def _collect_free_names(nodes: list[ast.AST]) -> set[str]:
    used: set[str] = set()
    for n in nodes:
        for sub in ast.walk(n):
            if isinstance(sub, ast.Name) and isinstance(sub.ctx, ast.Load):
                used.add(sub.id)
    return used


def _import_bindings(node: ast.Import | ast.ImportFrom) -> dict[str, str]:
    """Map local bound identifier -> canonical single-binding import statement."""
    out: dict[str, str] = {}
    if isinstance(node, ast.Import):
        for alias in node.names:
            bound = alias.asname or alias.name.split(".")[0]
            stmt = f"import {alias.name}" + (f" as {alias.asname}" if alias.asname else "")
            out[bound] = stmt
    elif isinstance(node, ast.ImportFrom):
        dots = "." * (node.level or 0)
        mod = f"{dots}{node.module or ''}"
        for alias in node.names:
            if alias.name == "*":
                continue
            bound = alias.asname or alias.name
            stmt = f"from {mod} import {alias.name}" + (f" as {alias.asname}" if alias.asname else "")
            out[bound] = stmt
    return out


def _is_constant_assign(node: ast.stmt) -> tuple[str, str] | None:
    """Detect simple module-level constant assignments like `EPS = 1e-6` or `DEFAULT_COLS = (...)`."""
    if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
        name = node.targets[0].id
        if re.match(r"^[A-Z][A-Z0-9_]*$", name):
            return name, name
    if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) and node.value is not None:
        name = node.target.id
        if re.match(r"^[A-Z][A-Z0-9_]*$", name):
            return name, name
    return None


def extract_cells_to_module(
    root: str,
    all_cells: list[dict],
    target_cell_ids: list[str],
    dest_rel_path: str,
) -> dict:
    """Extract definitions from `target_cell_ids` into `dest_rel_path` with AST
    import & constant closure from earlier cells, returning replacement cell code
    and undo snapshot info."""
    full_dest, norm_rel = safe_module_path(root, dest_rel_path)
    if not full_dest.stem.isidentifier():
        raise ValueError(f"{norm_rel} can't be imported (not a valid module name); choose another file")
    target_set = {str(cid) for cid in target_cell_ids if cid}

    # Locate target cells in notebook order
    matched_indices: list[int] = []
    for idx, c in enumerate(all_cells):
        if c.get("cell_type") != "code":
            continue
        cid = str(c.get("id") or "")
        if cid in target_set or any(cid.startswith(t) for t in target_set):
            matched_indices.append(idx)
    if not matched_indices:
        raise ValueError("no matching code cell found to extract")

    max_idx = max(matched_indices)

    # 1. Gather available imports and UPPER_CASE constants from cells `0..max_idx`
    avail_imports: dict[str, str] = {}
    avail_consts: dict[str, str] = {}
    for idx in range(0, max_idx + 1):
        c = all_cells[idx]
        if c.get("cell_type") != "code":
            continue
        raw = _clean_ipython_source(_join(c.get("source")))
        try:
            tree = ast.parse(raw)
        except (SyntaxError, ValueError):
            continue
        src_lines = raw.splitlines()
        for stmt in tree.body:
            if isinstance(stmt, (ast.Import, ast.ImportFrom)):
                avail_imports.update(_import_bindings(stmt))
            elif idx not in matched_indices:
                ca = _is_constant_assign(stmt)
                if ca:
                    end_ln = getattr(stmt, "end_lineno", stmt.lineno)
                    avail_consts[ca[0]] = "\n".join(src_lines[stmt.lineno - 1 : end_ln])

    # 2. Split target cell(s) into extracted definitions vs remaining driver statements
    extracted_blocks: list[tuple[str, str]] = []  # (symbol_name, source_text)
    extracted_nodes: list[ast.AST] = []
    local_imports: dict[str, set[str]] = {}  # import statement in a target cell -> names it binds
    driver_Remainder_by_cell: dict[str, list[str]] = {}

    for idx in matched_indices:
        c = all_cells[idx]
        cid = str(c.get("id") or idx)
        raw = _join(c.get("source"))
        cleaned = _clean_ipython_source(raw)
        try:
            tree = ast.parse(cleaned)
        except SyntaxError as e:
            raise ValueError(f"syntax error in cell: {e.msg} (line {e.lineno})") from e
        for stmt in tree.body:
            if isinstance(stmt, (ast.Import, ast.ImportFrom)):
                bound = _import_bindings(stmt)
                # a star import binds unknown names, marked "*" so that it is always kept
                local_imports[ast.unparse(stmt)] = set(bound) | ({"*"} if any(
                    a.name == "*" for a in stmt.names) else set())
        orig_lines = raw.splitlines()
        rem_chunks: list[str] = []
        for stmt in tree.body:
            start = stmt.lineno
            if getattr(stmt, "decorator_list", None):
                start = min(start, *(d.lineno for d in stmt.decorator_list))
            end = getattr(stmt, "end_lineno", stmt.lineno)
            chunk = "\n".join(orig_lines[start - 1 : end]).rstrip()

            if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                extracted_blocks.append((stmt.name, chunk))
                extracted_nodes.append(stmt)
            elif _is_constant_assign(stmt):
                cname = _is_constant_assign(stmt)[0]
                extracted_blocks.append((cname, chunk))
                extracted_nodes.append(stmt)
            elif not isinstance(stmt, (ast.Import, ast.ImportFrom)):
                rem_chunks.append(chunk)
        driver_Remainder_by_cell[cid] = rem_chunks

    # If the cell had no `def`/`class`/`CONST` (e.g. user extracted a general setup block),
    # wrap or extract top-level assignments!
    if not extracted_blocks:
        for idx in matched_indices:
            c = all_cells[idx]
            cid = str(c.get("id") or idx)
            raw = _join(c.get("source"))
            cleaned = _clean_ipython_source(raw)
            tree = ast.parse(cleaned)
            orig_lines = raw.splitlines()
            driver_Remainder_by_cell[cid] = []
            for stmt in tree.body:
                end = getattr(stmt, "end_lineno", stmt.lineno)
                chunk = "\n".join(orig_lines[stmt.lineno - 1 : end]).rstrip()
                if isinstance(stmt, ast.Assign) and len(stmt.targets) == 1 and isinstance(stmt.targets[0], ast.Name):
                    nm = stmt.targets[0].id
                    extracted_blocks.append((nm, chunk))
                    extracted_nodes.append(stmt)
                elif not isinstance(stmt, (ast.Import, ast.ImportFrom)):
                    driver_Remainder_by_cell[cid].append(chunk)

    if not extracted_blocks:
        raise ValueError("no functions, classes, or named definitions found in cell to extract")

    defined_names = [name for name, _ in extracted_blocks]
    free_names = _collect_free_names(extracted_nodes) - set(defined_names)

    needed_imports: list[str] = []
    needed_consts: list[str] = []
    for nm in sorted(free_names):
        if nm in avail_imports and avail_imports[nm] not in needed_imports:
            needed_imports.append(avail_imports[nm])
        elif nm in avail_consts:
            const_src = avail_consts[nm]
            needed_consts.append(const_src)
            # Also check imports needed by that constant expression!
            try:
                c_tree = ast.parse(const_src)
                for sub_nm in sorted(_collect_free_names([c_tree])):
                    if sub_nm in avail_imports and avail_imports[sub_nm] not in needed_imports:
                        needed_imports.append(avail_imports[sub_nm])
            except SyntaxError:
                pass

    # 3. Merge cleanly with existing destination `.py` file (if any)
    existed = full_dest.is_file()
    before_content = full_dest.read_text(encoding="utf-8") if existed else ""

    existing_imports: set[str] = set()
    kept_existing_body: str = before_content.rstrip()
    if existed and before_content.strip():
        try:
            ex_tree = ast.parse(before_content)
            for stmt in ex_tree.body:
                if isinstance(stmt, (ast.Import, ast.ImportFrom)):
                    existing_imports.update(_import_bindings(stmt).values())
            # Remove any old definition with the exact same name so re-extracting updates cleanly!
            ex_lines = before_content.splitlines()
            drop_ranges: list[tuple[int, int]] = []
            for stmt in ex_tree.body:
                if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and stmt.name in defined_names:
                    s_ln = stmt.lineno
                    if getattr(stmt, "decorator_list", None):
                        s_ln = min(s_ln, *(d.lineno for d in stmt.decorator_list))
                    e_ln = getattr(stmt, "end_lineno", stmt.lineno)
                    drop_ranges.append((s_ln, e_ln))
            if drop_ranges:
                filtered_lines = [
                    ln for i, ln in enumerate(ex_lines, 1)
                    if not any(s <= i <= e for s, e in drop_ranges)
                ]
                kept_existing_body = "\n".join(filtered_lines).rstrip()
        except SyntaxError:
            pass

    new_imports = [imp for imp in needed_imports if imp not in existing_imports]
    head, body = "", kept_existing_body
    if new_imports and body:
        # new imports go below the module docstring and `from __future__` imports
        try:
            stmts = ast.parse(body).body
        except (SyntaxError, ValueError):
            stmts = []
        end = 0
        for i, stmt in enumerate(stmts):
            docstring = (i == 0 and isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Constant)
                         and isinstance(stmt.value.value, str))
            if not (docstring or isinstance(stmt, ast.ImportFrom) and stmt.module == "__future__"):
                break
            end = stmt.end_lineno
        body_lines = body.splitlines()
        head, body = "\n".join(body_lines[:end]), "\n".join(body_lines[end:])
    pieces: list[str] = [head, "\n".join(new_imports), body]
    if needed_consts:
        pieces.append("\n".join(needed_consts))
    pieces.append("\n\n\n".join(block for _, block in extracted_blocks))

    after_content = "\n\n\n".join(p.strip() for p in pieces if p.strip()) + "\n"
    full_dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = full_dest.with_name(f".{full_dest.name}.tmp")
    tmp.write_text(after_content, encoding="utf-8")
    tmp.replace(full_dest)
    _SYMBOL_CACHE.pop(str(full_dest), None)

    mod_name = rel_to_import_module(root, norm_rel)
    public_exports = [n for n in dict.fromkeys(defined_names) if not n.startswith("_")] or list(dict.fromkeys(defined_names))
    import_stmt = f"from {mod_name} import {', '.join(public_exports)}"

    # Build replacement code for the primary target cell (keeping non-import driver statements)
    first_cid = str(all_cells[matched_indices[0]].get("id") or matched_indices[0])
    trailing_driver: list[str] = []
    for idx in matched_indices:
        cid = str(all_cells[idx].get("id") or idx)
        trailing_driver.extend(driver_Remainder_by_cell.get(cid, []))
    # Keep the imports that the remaining statements or later cells still use
    later = trailing_driver + [
        _join(c.get("source")) for i, c in enumerate(all_cells)
        if i > matched_indices[0] and i not in matched_indices and c.get("cell_type") == "code"
    ]
    still_used: set[str] = {"*"}
    for code in later:
        try:
            still_used |= _collect_free_names([ast.parse(_clean_ipython_source(code))])
        except (SyntaxError, ValueError):
            continue
    kept_imports = [stmt for stmt, names in local_imports.items() if names & still_used]
    replacement_code = "\n".join(kept_imports + [import_stmt]) + (
        "\n\n" + "\n".join(trailing_driver) if trailing_driver else "")

    return {
        "rel_path": norm_rel,
        "module": mod_name,
        "exported": public_exports,
        "replacement_code": replacement_code,
        "primary_cell_id": first_cid,
        "removed_cell_ids": [str(all_cells[i].get("id")) for i in matched_indices[1:] if all_cells[i].get("id")],
        "existed": existed,
        "before": before_content,
        "after": after_content,
    }


def cell_local_module_imports(root: str, code: str) -> list[str]:
    """Return project-relative `.py` paths imported by a cell's Python source."""
    cleaned = _clean_ipython_source(code or "")
    try:
        tree = ast.parse(cleaned)
    except (SyntaxError, ValueError):
        return []
    known = {m["module"]: m["path"] for m in index_project_modules(root)}
    matched: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name in known and known[alias.name] not in matched:
                    matched.append(known[alias.name])
        elif isinstance(node, ast.ImportFrom) and node.module:
            if node.module in known and known[node.module] not in matched:
                matched.append(known[node.module])
            else:
                for alias in node.names:
                    cand = f"{node.module}.{alias.name}"
                    if cand in known and known[cand] not in matched:
                        matched.append(known[cand])
    return matched
