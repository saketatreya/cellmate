"""Notebook reproducibility & hidden-state doctor.

Static AST + execution-count + live kernel-variable audit of a notebook's cells
in top-to-bottom order. Catches the classic notebook traps before a paper plot,
ablation claim, or overnight script depends on hidden state:

  - `ghost_var`: a variable used in cell i that no cell <= i defines, while it
    currently lingers in the live kernel namespace from a deleted or later cell
  - `undefined_Order`: a variable used in cell i that is only defined in a later
    cell j > i (runs today only because j was executed before i)
  - `out_of_order`: execution counts decrease moving down the notebook
  - `unexecuted`: a non-empty code cell above executed cells has never been run
  - `stale_edit`: a code cell was edited after its last execution (displayed
    output and kernel state reflect an older version of the cell)
  - `missing_seed`: stochastic ML/sampling calls (`torch`, `numpy.random`,
    `random`) appear without any seed call in the notebook
"""
from __future__ import annotations

import ast
import builtins
import json
import re
from pathlib import Path

_BUILTINS = set(dir(builtins)) | {
    "__name__", "__file__", "__doc__", "__package__", "get_ipython", "display",
    "In", "Out", "_", "__", "___",
}

_STOCHASTIC_PREFIXES = (
    "torch.randn", "torch.rand", "torch.randint", "torch.normal", "torch.bernoulli",
    "torch.multinomial", "torch.nn.", "nn.", "DataLoader", "torch.utils.data.DataLoader",
    "np.random.", "numpy.random.", "random.random", "random.randint", "random.choice",
    "random.shuffle", "random.sample", "random.gauss",
)
_SEED_MARKERS = (
    "manual_seed", "random.seed", "np.random.seed", "numpy.random.seed",
    "default_rng(", "seed_everything", "set_seed", "PRNGKey", "jax.random.key",
)


def _join(x) -> str:
    return "".join(x) if isinstance(x, list) else (x or "")


# cell magics whose body is ordinary Python, and `%time stmt` / `x = %time expr`
_BODY_MAGIC = re.compile(r"\A\s*%%(time|timeit|capture)(?!\w)([^\n]*)")
_LINE_TIME = re.compile(r"(?m)^([ \t]*(?:[A-Za-z_][\w.\[\], \t]*=[ \t]*)?)%time[ \t]+(?=\S)")
_TIMEIT_OPTS = re.compile(r"\A(?:\s*(?:-[nrpv]\s*\d+|-[tcqo])(?!\S))*\s*")


def _unwrap_magics(code: str) -> tuple[str, bool]:
    """Replace timing/capture magics with the Python they run, keeping line numbers.
    The flag is set for `%%timeit`, whose names don't reach the notebook's namespace."""
    head, timeit = "", False
    while m := _BODY_MAGIC.match(code):
        magic, args = m[1], m[2].strip()
        line = "pass"
        if magic == "timeit":
            timeit = True
            line = _TIMEIT_OPTS.sub("", args) or line  # what's left is the setup statement
        elif magic == "capture":
            out = next((a for a in args.split() if a.isidentifier()), None)
            line = f"{out} = None" if out else line
        head += "\n" * m[0].count("\n") + line
        code = code[m.end():]
    return _LINE_TIME.sub(r"\1", head + code), timeit


def _parse(code: str) -> ast.Module:
    """AST of a cell. Raises SyntaxError or ValueError (e.g. NUL bytes) if it can't be parsed."""
    tree = ast.parse(_transform(code))
    if _unwrap_magics(code)[1]:
        fn = ast.parse("def _(): pass").body[0]  # a scope of its own: uses count, defs don't
        fn.body = tree.body or fn.body
        tree.body = [fn]
    return tree


def _transform(code: str) -> str:
    code = _unwrap_magics(code)[0]
    try:
        from IPython.core.inputtransformer2 import TransformerManager
        return TransformerManager().transform_cell(code)
    except Exception:
        return code


class _ScopeAnalyzer(ast.NodeVisitor):
    """Collect top-level names defined and free names read before definition in one cell."""

    def __init__(self):
        self.defined: set[str] = set()
        self.used_before_def: set[str] = set()
        self.assigned: set[str] = set()  # top-level names bound other than by `import`
        self.imports: dict[str, str] = {}  # top-level name -> what it was imported from
        self._local_scopes: list[set[str]] = []

    def _in_local(self, name: str) -> bool:
        return any(name in s for s in self._local_scopes)

    def _define(self, name: str):
        if name == "_":
            return
        if self._local_scopes:
            self._local_scopes[-1].add(name)
        else:
            self.defined.add(name)
            self.assigned.add(name)

    def _import(self, name: str, target: str):
        if self._local_scopes:
            self._local_scopes[-1].add(name)
        else:
            self.defined.add(name)
            self.imports[name] = target

    def _bind_target(self, target: ast.AST):
        if isinstance(target, ast.Name):
            self._define(target.id)
        elif isinstance(target, (ast.Tuple, ast.List)):
            for elt in target.elts:
                self._bind_target(elt)
        elif isinstance(target, ast.Starred):
            self._bind_target(target.value)
        else:
            # Attribute / Subscript mutation: e.g. df['x'] = 1 reads df
            self.visit(target)

    def visit_Name(self, node: ast.Name):
        if isinstance(node.ctx, ast.Load):
            name = node.id
            if name not in _BUILTINS and not self._in_local(name) and name not in self.defined:
                self.used_before_def.add(name)
        elif isinstance(node.ctx, (ast.Store, ast.Del)):
            self._define(node.id)

    def visit_Import(self, node: ast.Import):
        for alias in node.names:
            top = alias.name.split(".")[0]
            self._import(alias.asname or top, alias.name if alias.asname else top)

    def visit_ImportFrom(self, node: ast.ImportFrom):
        for alias in node.names:
            if alias.name != "*":
                self._import(alias.asname or alias.name,
                             f"{'.' * node.level}{node.module or ''}:{alias.name}")

    def visit_Assign(self, node: ast.Assign):
        self.visit(node.value)
        for t in node.targets:
            self._bind_target(t)

    def visit_AnnAssign(self, node: ast.AnnAssign):
        if node.value:
            self.visit(node.value)
        self.visit(node.annotation)
        if node.value is not None or not isinstance(node.target, ast.Name):
            self._bind_target(node.target)

    def visit_AugAssign(self, node: ast.AugAssign):
        if isinstance(node.target, ast.Name):
            name = node.target.id
            if name not in _BUILTINS and not self._in_local(name) and name not in self.defined:
                self.used_before_def.add(name)
            self._define(name)
        else:
            self.visit(node.target)
        self.visit(node.value)

    def visit_NamedExpr(self, node: ast.NamedExpr):
        self.visit(node.value)
        self._bind_target(node.target)

    def visit_For(self, node: ast.For):
        self.visit(node.iter)
        self._bind_target(node.target)
        for stmt in node.body:
            self.visit(stmt)
        for stmt in node.orelse:
            self.visit(stmt)

    def visit_AsyncFor(self, node: ast.AsyncFor):
        self.visit_For(node)  # type: ignore[arg-type]

    def visit_With(self, node: ast.With):
        for item in node.items:
            self.visit(item.context_expr)
            if item.optional_vars:
                self._bind_target(item.optional_vars)
        for stmt in node.body:
            self.visit(stmt)

    def visit_AsyncWith(self, node: ast.AsyncWith):
        self.visit_With(node)  # type: ignore[arg-type]

    def visit_ExceptHandler(self, node: ast.ExceptHandler):
        if node.type:
            self.visit(node.type)
        if node.name:
            self._define(node.name)
        for stmt in node.body:
            self.visit(stmt)

    def _visit_function(self, node: ast.FunctionDef | ast.AsyncFunctionDef):
        for dec in node.decorator_list:
            self.visit(dec)
        for d in node.args.defaults + [x for x in node.args.kw_defaults if x is not None]:
            self.visit(d)
        if node.returns:
            self.visit(node.returns)
        # Define function name in enclosing scope before inspecting body (supports recursion)
        self._define(node.name)
        params: set[str] = set()
        for arg in node.args.posonlyargs + node.args.args + node.args.kwonlyargs:
            params.add(arg.arg)
        if node.args.vararg:
            params.add(node.args.vararg.arg)
        if node.args.kwarg:
            params.add(node.args.kwarg.arg)
        # Note: a function body may reference globals defined later in the notebook
        # before the function is *called*, so we bind its locals and visit body conservatively.
        self._local_scopes.append(params)
        for stmt in node.body:
            self.visit(stmt)
        self._local_scopes.pop()

    def visit_FunctionDef(self, node: ast.FunctionDef):
        self._visit_function(node)

    def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef):
        self._visit_function(node)

    def visit_Lambda(self, node: ast.Lambda):
        for d in node.args.defaults + [x for x in node.args.kw_defaults if x is not None]:
            self.visit(d)
        params = {a.arg for a in node.args.posonlyargs + node.args.args + node.args.kwonlyargs}
        if node.args.vararg:
            params.add(node.args.vararg.arg)
        if node.args.kwarg:
            params.add(node.args.kwarg.arg)
        self._local_scopes.append(params)
        self.visit(node.body)
        self._local_scopes.pop()

    def visit_ClassDef(self, node: ast.ClassDef):
        for dec in node.decorator_list:
            self.visit(dec)
        for base in node.bases:
            self.visit(base)
        for kw in node.keywords:
            self.visit(kw.value)
        self._define(node.name)
        self._local_scopes.append(set())
        for stmt in node.body:
            self.visit(stmt)
        self._local_scopes.pop()

    def _visit_comp(self, generators: list[ast.comprehension], *exprs: ast.AST):
        self._local_scopes.append(set())
        for gen in generators:
            self.visit(gen.iter)
            self._bind_target(gen.target)
            for cond in gen.ifs:
                self.visit(cond)
        for e in exprs:
            self.visit(e)
        self._local_scopes.pop()

    def visit_ListComp(self, node: ast.ListComp):
        self._visit_comp(node.generators, node.elt)

    def visit_SetComp(self, node: ast.SetComp):
        self._visit_comp(node.generators, node.elt)

    def visit_GeneratorExp(self, node: ast.GeneratorExp):
        self._visit_comp(node.generators, node.elt)

    def visit_DictComp(self, node: ast.DictComp):
        self._visit_comp(node.generators, node.key, node.value)


def audit_cells(
    cells: list[dict],
    *,
    kernel_vars: set[str] | None = None,
    stale_ids: set[str] | None = None,
) -> dict:
    """Audit notebook cells in top-to-bottom order.

    Returns:
      {
        "clean": bool,
        "issues": [{"kind", "severity": "error"|"warn", "cell_id", "cell_num", "message"}],
        "summary": str
      }
    """
    kernel_vars = kernel_vars or set()
    stale_ids = stale_ids or set()
    issues: list[dict] = []

    # First pass: locate every cell that defines each variable
    defs_by_cell: list[tuple[int, dict, set[str], set[str], bool]] = []
    all_defs: dict[str, int] = {}  # var -> earliest 1-based cell position
    has_star_import = False
    uses_stochastic = False
    has_seed = False

    for idx, c in enumerate(cells, 1):
        if c.get("cell_type") != "code":
            continue
        src = _join(c.get("source")).strip()
        if not src:
            continue
        if any(s in src for s in _SEED_MARKERS):
            has_seed = True
        if any(p in src for p in _STOCHASTIC_PREFIXES):
            uses_stochastic = True
        py = _transform(src)
        if "import *" in py:
            has_star_import = True
        try:
            tree = _parse(src)
        except (SyntaxError, ValueError) as e:
            issues.append({
                "kind": "syntax_error",
                "severity": "error",
                "cell_id": c.get("id", ""),
                "cell_num": idx,
                "message": f"Cell {idx} has a syntax error on line {getattr(e, 'lineno', None) or '?'}: "
                           f"{getattr(e, 'msg', e)}",
            })
            continue
        sa = _ScopeAnalyzer()
        sa.visit(tree)
        for name in sa.defined:
            all_defs.setdefault(name, idx)
        defs_by_cell.append((idx, c, sa.defined, sa.used_before_def, True))

    # Execution order & stale edits
    last_exec: tuple[int, int] | None = None  # (cell_pos, execution_count)
    last_executed_pos = max(
        (idx for idx, c, *_ in defs_by_cell if isinstance(c.get("execution_count"), int)),
        default=0,
    )

    defined_so_far: set[str] = set()
    first_stochastic_cell: tuple[int, str] | None = None

    for idx, c, defined, used_before, _ in defs_by_cell:
        cid = c.get("id", "")
        ec = c.get("execution_count")
        src = _join(c.get("source"))
        if first_stochastic_cell is None and any(p in src for p in _STOCHASTIC_PREFIXES):
            first_stochastic_cell = (idx, cid)

        if cid and cid in stale_ids:
            issues.append({
                "kind": "stale_edit",
                "severity": "warn",
                "cell_id": cid,
                "cell_num": idx,
                "message": f"Cell {idx} (run [{ec}]) was edited since its last execution; re-run it.",
            })

        if isinstance(ec, int):
            if last_exec is not None and ec < last_exec[1]:
                issues.append({
                    "kind": "out_of_order",
                    "severity": "warn",
                    "cell_id": cid,
                    "cell_num": idx,
                    "message": (f"Cell {idx} (run [{ec}]) ran before cell {last_exec[0]} "
                                f"(run [{last_exec[1]}]) above it."),
                })
            last_exec = (idx, ec)
        elif idx < last_executed_pos:
            issues.append({
                "kind": "unexecuted",
                "severity": "warn",
                "cell_id": cid,
                "cell_num": idx,
                "message": f"Cell {idx} has not been run, while cells below it have.",
            })

        if not has_star_import:
            missing = sorted(u for u in used_before if u not in defined_so_far)
            for var in missing:
                later = all_defs.get(var)
                if later and later > idx:
                    issues.append({
                        "kind": "defined_later",
                        "severity": "error",
                        "cell_id": cid,
                        "cell_num": idx,
                        "message": (f"Cell {idx} uses `{var}` before it is defined in cell {later} "
                                    "(will fail on a fresh top-to-bottom run)."),
                    })
                elif var in kernel_vars:
                    issues.append({
                        "kind": "ghost_var",
                        "severity": "error",
                        "cell_id": cid,
                        "cell_num": idx,
                        "message": (f"Cell {idx} depends on ghost variable `{var}` in kernel memory "
                                    "(not defined in any cell above it)."),
                    })
                else:
                    issues.append({
                        "kind": "undefined_var",
                        "severity": "error",
                        "cell_id": cid,
                        "cell_num": idx,
                        "message": f"Cell {idx} uses `{var}`, which is not defined in any cell above it.",
                    })

        defined_so_far.update(defined)

    if uses_stochastic and not has_seed and first_stochastic_cell is not None:
        s_idx, s_cid = first_stochastic_cell
        issues.append({
            "kind": "missing_seed",
            "severity": "warn",
            "cell_id": s_cid,
            "cell_num": s_idx,
            "message": f"Cell {s_idx} uses stochastic/ML ops without setting a random seed in the notebook.",
        })

    clean = len(issues) == 0
    if clean:
        n_code = len(defs_by_cell)
        summary = f"Clean top-to-bottom ({n_code} code cell{'s' if n_code != 1 else ''}, no hidden-state issues)."
    else:
        errs = sum(1 for x in issues if x["severity"] == "error")
        warns = len(issues) - errs
        parts = []
        if errs:
            parts.append(f"{errs} reproducibility error{'s' if errs != 1 else ''}")
        if warns:
            parts.append(f"{warns} warning{'s' if warns != 1 else ''}")
        summary = ", ".join(parts) + "."
    return {"clean": clean, "issues": issues, "summary": summary}


def audit_notebook_file(path: Path) -> dict:
    data = json.loads(path.read_text(encoding="utf-8"))
    raw_cells = []
    for i, c in enumerate(data.get("cells") or [], 1):
        raw_cells.append({
            "id": c.get("id") or f"cell-{i}",
            "cell_type": c.get("cell_type", "code"),
            "source": c.get("source", []),
            "execution_count": c.get("execution_count"),
        })
    return audit_cells(raw_cells)
