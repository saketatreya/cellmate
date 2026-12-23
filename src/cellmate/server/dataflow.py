"""Live staleness: which cells' outputs no longer match the kernel's state or the data on disk.

The browser reports each cell run (`ran`) and asks for the stale set in notebook order
(`stale`). A cell is stale when, since it last ran:

  - `changed`: a cell above it redefined (or mutated) a name it reads,
  - `upstream`: a cell above it that it reads from is itself stale, or
  - `file`: a file it reads changed on disk.

Analysis is static (the same scope rules as the reproducibility doctor) plus file
fingerprints taken when the cell ran. Runs are what this session saw: a kernel restart
clears them (`reset`).
"""
from __future__ import annotations

import ast
import hashlib
import os
import time
from dataclasses import dataclass, field

from . import risk
from .doctor import _ScopeAnalyzer, _parse

MAX_READS = 20  # files fingerprinted per cell (size + mtime only: cheap for multi-GB data)


@dataclass
class Analysis:
    defs: set[str] = field(default_factory=set)
    uses: set[str] = field(default_factory=set)
    reads: list[str] = field(default_factory=list)  # absolute paths of existing files
    imports: dict[str, str] = field(default_factory=dict)  # names only bound by `import`


class _Mutations(ast.NodeVisitor):
    """Top-level names mutated in place: `df["x"] = ...`, `cfg.lr = ...`, `del d[k]`, `x += ...`."""

    def __init__(self):
        self.names: set[str] = set()
        self._depth = 0

    def _base(self, node: ast.AST) -> str | None:
        while isinstance(node, (ast.Subscript, ast.Attribute)):
            node = node.value
        return node.id if isinstance(node, ast.Name) else None

    def _target(self, t: ast.AST):
        if isinstance(t, (ast.Subscript, ast.Attribute)):
            name = self._base(t)
            if name:
                self.names.add(name)
        elif isinstance(t, (ast.Tuple, ast.List)):
            for e in t.elts:
                self._target(e)

    def visit_Assign(self, node: ast.Assign):
        if not self._depth:
            for t in node.targets:
                self._target(t)
        self.generic_visit(node)

    def visit_AugAssign(self, node: ast.AugAssign):
        if not self._depth:
            self._target(node.target)
        self.generic_visit(node)

    def visit_Delete(self, node: ast.Delete):
        if not self._depth:
            for t in node.targets:
                self._target(t)
        self.generic_visit(node)

    def _scope(self, node):
        self._depth += 1
        self.generic_visit(node)
        self._depth -= 1

    visit_FunctionDef = visit_AsyncFunctionDef = visit_Lambda = visit_ClassDef = _scope


def _string_literals(tree: ast.AST) -> list[str]:
    out = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            s = node.value.strip()
            if 0 < len(s) < 500 and "\n" not in s and "\0" not in s:
                out.append(s)
    return out


def analyze(source: str, cwd: str) -> Analysis:
    """Names a cell defines and reads from earlier cells, and existing files it reads."""
    try:
        tree = _parse(source)
    except (SyntaxError, ValueError):  # ValueError: NUL bytes
        return Analysis()
    sa = _ScopeAnalyzer()
    sa.visit(tree)
    mut = _Mutations()
    mut.visit(tree)
    # mutating a name the cell itself defined is not a read from an earlier cell
    a = Analysis(defs=set(sa.defined) | mut.names, uses=set(sa.used_before_def) | (mut.names - sa.defined))
    a.imports = {n: t for n, t in sa.imports.items() if n not in sa.assigned and n not in mut.names}
    try:
        _, written = risk.check(source, cwd)
    except Exception:  # noqa: BLE001 - analysis is best effort
        written = []
    written = {os.path.realpath(p) for p in written}
    seen = set()
    for s in _string_literals(tree):
        p = os.path.realpath(os.path.join(cwd, os.path.expanduser(s)))
        if p in seen or p in written:
            continue
        if os.path.isfile(p):
            seen.add(p)
            a.reads.append(p)
            if len(a.reads) >= MAX_READS:
                break
    return a


def stamp(path: str) -> tuple[int, int] | None:
    try:
        st = os.stat(path)
    except OSError:
        return None
    return (st.st_mtime_ns, st.st_size)


@dataclass
class Run:
    at: float
    digest: str
    analysis: Analysis
    stamps: dict[str, tuple[int, int] | None]
    since: dict[str, float] = field(default_factory=dict)  # imports unchanged since an earlier run


def _digest(source: str) -> str:
    return hashlib.sha1(source.strip().encode()).hexdigest()


class Tracker:
    """Per-notebook record of the runs this session saw."""

    def __init__(self):
        self.runs: dict[str, Run] = {}
        self._cache: dict[tuple[str, str], Analysis] = {}
        self._clock = 0.0

    def reset(self):
        self.runs.clear()

    def _analysis(self, source: str, cwd: str) -> Analysis:
        key = (_digest(source), cwd)
        a = self._cache.get(key)
        if a is None:
            if len(self._cache) > 2000:
                self._cache.clear()
            a = self._cache[key] = analyze(source, cwd)
        return a

    def ran(self, cell_id: str, source: str, cwd: str):
        # strictly increasing even if two runs land in the same clock tick
        self._clock = max(time.monotonic(), self._clock + 1e-6)
        a = self._analysis(source, cwd)
        # re-importing gives the same module, so it doesn't count as a change
        prev = self.runs.get(cell_id)
        since = {n: prev.since.get(n, prev.at) for n, t in a.imports.items()
                 if prev and prev.analysis.imports.get(n) == t}
        self.runs[cell_id] = Run(self._clock, _digest(source), a, {p: stamp(p) for p in a.reads}, since)

    def forget(self, cell_ids):
        for cid in cell_ids:
            self.runs.pop(cid, None)

    def stale(self, cells: list[dict], root: str = "") -> dict[str, dict]:
        """cells: the notebook's code cells in order, [{id, source}]. Returns {cell_id: why}
        where why = {kind: changed|upstream|file, names, by: [cell ids], files: [rel paths]}."""
        order = [c["id"] for c in cells if c.get("id") in self.runs]
        pos = {c["id"]: i for i, c in enumerate(cells)}
        current = {c["id"]: _digest(c.get("source") or "") for c in cells}
        out: dict[str, dict] = {}
        dirty: dict[str, str] = {}  # name -> id of the stale cell that defines it
        for cid in sorted(order, key=lambda x: pos[x]):
            r = self.runs[cid]
            if current.get(cid) != r.digest:
                continue  # edited since it ran: the frontend already shows "Edited since [N]"
            names, by = [], []
            for n in sorted(r.analysis.uses):
                for other in order:
                    o = self.runs[other]
                    if other != cid and pos[other] < pos[cid] and n in o.analysis.defs and o.since.get(n, o.at) > r.at:
                        names.append(n)
                        if other not in by:
                            by.append(other)
                        break
            files = [p for p, s in r.stamps.items() if stamp(p) != s]
            up = {n: dirty[n] for n in r.analysis.uses if n in dirty and n not in names}
            why = None
            if names:
                why = {"kind": "changed", "names": names, "by": by}
            elif files:
                why = {"kind": "file", "names": [], "by": []}
            elif up:
                why = {"kind": "upstream", "names": sorted(up), "by": sorted(set(up.values()), key=pos.get)}
            if why is None:
                continue
            if files:
                why["files"] = [os.path.relpath(p, root) if root else p for p in files]
            out[cid] = why
            for n in r.analysis.defs - r.analysis.imports.keys():
                dirty.setdefault(n, cid)
        return out
