"""Best-effort static check of agent code for things the researcher wants to
approve first: shell commands, deleting files, installing packages, and
overwriting existing files. Not a sandbox: obfuscated code gets through.

check(code, cwd, created) -> (risks, new_files)
  risks: [{"kind": "shell"|"delete"|"install"|"overwrite", "detail": str}]
  new_files: absolute paths the code writes that don't exist yet (so a later
  overwrite of a file the agent itself made isn't flagged).
"""
from __future__ import annotations

import ast
import os
import re
import shlex

# Shell commands that only read: running them needs no approval.
_READONLY_CMDS = {
    "ls", "ll", "cat", "head", "tail", "less", "wc", "du", "df", "pwd", "nvidia-smi", "which",
    "whereis", "echo", "grep", "rg", "egrep", "fgrep", "file", "stat", "tree", "nproc", "free",
    "uname", "hostname", "date", "env", "printenv", "whoami", "id", "lscpu", "lsblk", "uptime",
    "top", "ps", "md5sum", "sha256sum", "sort", "uniq", "cut", "column", "jq", "diff", "cmp",
    "realpath", "basename", "dirname", "readlink", "type", "true", "zcat", "zless", "nl", "od",
    "xxd", "hexdump", "sleep",
}
_READONLY_SUB = {
    "git": {"status", "log", "diff", "show", "branch", "remote", "rev-parse", "ls-files", "blame",
            "describe", "tag"},
    "pip": {"list", "show", "freeze", "--version", "-V"},
    "pip3": {"list", "show", "freeze", "--version", "-V"},
    "conda": {"list", "info", "--version"},
    "uv": {"--version"},
    "python": {"--version", "-V"},
    "python3": {"--version", "-V"},
    "nvcc": {"--version"},
}
_INSTALLERS = {"pip", "pip3", "conda", "mamba", "micromamba", "uv", "apt", "apt-get", "dnf",
               "yum", "brew", "npm", "pnpm", "yarn", "cargo"}
_INSTALL_VERBS = {"install", "add", "remove", "uninstall", "upgrade", "update", "sync"}
_DELETE_CMDS = {"rm", "rmdir", "shred", "unlink", "trash", "trash-put"}
_MOVE_CMDS = {"mv", "dd", "truncate"}

_SHELL_FUNCS = {
    "os.system", "os.popen", "os.execv", "os.execve", "os.execvp", "os.execvpe", "os.execl",
    "os.execlp", "os.spawnl", "os.spawnlp", "os.spawnv", "os.spawnvp", "os.posix_spawn",
    "pty.spawn", "subprocess.run", "subprocess.call", "subprocess.check_call",
    "subprocess.check_output", "subprocess.Popen", "subprocess.getoutput",
    "subprocess.getstatusoutput", "asyncio.create_subprocess_shell",
    "asyncio.create_subprocess_exec",
}
_DELETE_FUNCS = {"os.remove", "os.unlink", "os.rmdir", "os.removedirs", "shutil.rmtree",
                 "send2trash.send2trash"}
_MOVE_FUNCS = {"shutil.move", "os.rename", "os.replace", "os.renames"}
_DELETE_METHODS = {"unlink", "rmdir"}  # pathlib
_SHELL_MAGICS = {"system", "sx", "sc", "bash", "sh", "script", "perl", "ruby", "rm", "mv",
                 "rmdir", "cp"}
_INSTALL_MAGICS = {"pip", "conda", "mamba", "uv"}
# write calls: name -> index of the path argument
_WRITERS = {"to_csv": 0, "to_parquet": 0, "to_excel": 0, "to_json": 0, "to_pickle": 0,
            "to_feather": 0, "to_hdf": 0, "to_stata": 0, "to_netcdf": 0, "to_zarr": 0,
            "savefig": 0, "write_text": None, "write_bytes": None}
_WRITER_FUNCS = {"numpy.save": 0, "numpy.savez": 0, "numpy.savez_compressed": 0,
                 "numpy.savetxt": 0, "torch.save": 1, "joblib.dump": 1, "pickle.dump": None,
                 "shutil.copy": 1, "shutil.copy2": 1, "shutil.copyfile": 1, "shutil.copytree": 1,
                 "matplotlib.pyplot.savefig": 0}


def _shorten(s: str, n: int = 120) -> str:
    s = " ".join(s.split())
    return s if len(s) <= n else s[: n - 1] + "…"


def shell_risks(cmd: str) -> list:
    """Classify a shell command line. [] if every command in it only reads."""
    risks = []
    if re.search(r"(?<![0-9&>])>(?!>)\s*[^&\s]", cmd) and not re.search(r">\s*/dev/null", cmd):
        risks.append({"kind": "overwrite", "detail": f"shell redirect: {_shorten(cmd)}"})
    for part in re.split(r"\|\||&&|[;|&\n]|\$\(|`", cmd):
        try:
            words = shlex.split(part, comments=True)
        except ValueError:
            words = part.split()
        while words and ("=" in words[0] and not words[0].startswith("-")):
            words = words[1:]  # VAR=value prefixes
        while words and words[0] in ("sudo", "nohup", "time", "env", "exec", "xargs", "command"):
            words = words[1:]
        if not words:
            continue
        prog = os.path.basename(words[0])
        sub = words[1] if len(words) > 1 else ""
        if prog in _DELETE_CMDS:
            risks.append({"kind": "delete", "detail": _shorten(part)})
        elif prog in _MOVE_CMDS:
            risks.append({"kind": "delete", "detail": f"moves/overwrites files: {_shorten(part)}"})
        elif prog in _INSTALLERS and (sub in _INSTALL_VERBS or (prog == "uv" and sub == "pip"
                                                                and len(words) > 2
                                                                and words[2] in _INSTALL_VERBS)):
            risks.append({"kind": "install", "detail": _shorten(part)})
        elif prog == "find" and any(w in ("-delete", "-exec", "-execdir") for w in words):
            risks.append({"kind": "delete", "detail": _shorten(part)})
        elif prog == "git" and sub in ("reset", "clean", "checkout", "restore", "push", "rebase"):
            risks.append({"kind": "shell", "detail": f"changes the repository: {_shorten(part)}"})
        elif prog in _READONLY_CMDS:
            continue
        elif prog in _READONLY_SUB and sub in _READONLY_SUB[prog]:
            continue
        else:
            risks.append({"kind": "shell", "detail": _shorten(part)})
    return risks


def _dotted(node, aliases: dict):
    """'os.path.join' for an expression like os.path.join, resolving import aliases."""
    parts = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if isinstance(node, ast.Name):
        parts.append(aliases.get(node.id, node.id))
    elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "get_ipython":
        parts.append("get_ipython()")
    else:
        return None
    return ".".join(reversed(parts))


def _str(node):
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.Call) and _dotted(node.func, {}) in ("Path", "pathlib.Path") and node.args:
        return _str(node.args[0])
    return None


def _cmd_text(node):
    """Literal command from a subprocess-style first argument."""
    s = _str(node)
    if s is not None:
        return s
    if isinstance(node, (ast.List, ast.Tuple)):
        items = [_str(e) for e in node.elts]
        if all(i is not None for i in items):
            return " ".join(shlex.quote(i) for i in items)
    return None


class _Visitor(ast.NodeVisitor):
    def __init__(self, cwd: str, created: set):
        self.cwd, self.created = cwd, created
        self.aliases: dict = {"np": "numpy", "plt": "matplotlib.pyplot"}
        self.risks: list = []
        self.new_files: list = []

    def visit_Import(self, node):
        for a in node.names:
            self.aliases[a.asname or a.name.split(".")[0]] = a.name if a.asname else a.name.split(".")[0]

    def visit_ImportFrom(self, node):
        for a in node.names:
            if node.module:
                self.aliases[a.asname or a.name] = f"{node.module}.{a.name}"

    def _write(self, path_node, how: str):
        path = _str(path_node) if path_node is not None else None
        if path is None:
            return
        full = os.path.normpath(os.path.join(self.cwd, os.path.expanduser(path)))
        if os.path.exists(full) and full not in self.created:
            self.risks.append({"kind": "overwrite", "detail": f"{how} overwrites {path}"})
        elif not os.path.exists(full):
            self.new_files.append(full)

    def visit_Call(self, node):
        name = _dotted(node.func, self.aliases) or ""
        attr = node.func.attr if isinstance(node.func, ast.Attribute) else None
        args = node.args
        if name.startswith("get_ipython()."):
            self._ipython(name.split(".", 1)[1], args)
        elif name in _SHELL_FUNCS:
            cmd = _cmd_text(args[0]) if args else None
            found = shell_risks(cmd) if cmd is not None else [
                {"kind": "shell", "detail": f"{name}(...) with a computed command"}]
            self.risks.extend(found)
        elif name in _DELETE_FUNCS:
            self.risks.append({"kind": "delete", "detail": f"{name}({_shorten(ast.unparse(args[0]) if args else '', 60)})"})
        elif name in _MOVE_FUNCS:
            self.risks.append({"kind": "delete", "detail": f"{name}(...) moves/renames files"})
        elif attr in _DELETE_METHODS and not name.startswith(("numpy", "pandas")):
            self.risks.append({"kind": "delete", "detail": f"{_shorten(ast.unparse(node.func), 60)}()"})
        elif name in ("open", "io.open", "builtins.open") or attr == "open" and name.endswith("Path.open"):
            mode = _str(args[1]) if len(args) > 1 else next(
                (_str(k.value) for k in node.keywords if k.arg == "mode"), "r")
            if mode and "w" in mode:
                self._write(args[0] if args else None, "open(..., 'w')")
        elif name in _WRITER_FUNCS:
            i = _WRITER_FUNCS[name]
            if i is not None and len(args) > i:
                self._write(args[i], name.rsplit(".", 1)[-1])
        elif attr in _WRITERS:
            i = _WRITERS[attr]
            if i is None:  # Path("x").write_text(...)
                self._write(node.func.value, attr)
            elif args:
                self._write(args[i], attr)
            else:
                kw = next((k.value for k in node.keywords if k.arg in ("path", "path_or_buf", "fname")), None)
                self._write(kw, attr)
        self.generic_visit(node)

    def _ipython(self, meth: str, args):
        lit = [_str(a) for a in args]
        if meth in ("system", "getoutput"):
            cmd = lit[0] if lit else None
            self.risks.extend(shell_risks(cmd) if cmd is not None else
                              [{"kind": "shell", "detail": "shell command"}])
        elif meth == "run_line_magic" and lit and lit[0]:
            magic, line = lit[0], lit[1] if len(lit) > 1 and lit[1] is not None else ""
            if magic in _INSTALL_MAGICS:
                words = line.split()
                if words and words[0] in _INSTALL_VERBS | {"pip"}:
                    self.risks.append({"kind": "install", "detail": f"%{magic} {_shorten(line)}"})
            elif magic in _SHELL_MAGICS:
                found = shell_risks(f"{magic} {line}" if magic in ("rm", "mv", "rmdir", "cp") else line)
                self.risks.extend(found)
            elif magic == "run":
                self.risks.append({"kind": "shell", "detail": f"%run {_shorten(line)}"})
        elif meth == "run_cell_magic" and lit and lit[0]:
            magic, line, body = lit[0], lit[1] or "", lit[2] if len(lit) > 2 and lit[2] else ""
            if magic in _SHELL_MAGICS:
                self.risks.extend(shell_risks(body) or [])
            elif magic in ("writefile", "file"):
                path = line.split()[-1] if line.split() else ""
                self._write(ast.Constant(path), "%%writefile")
            elif magic in _INSTALL_MAGICS:
                self.risks.append({"kind": "install", "detail": f"%%{magic}"})
            elif body:
                sub = _Visitor(self.cwd, self.created)
                sub.aliases = dict(self.aliases)
                try:
                    sub.visit(ast.parse(body))
                except SyntaxError:
                    pass
                self.risks.extend(sub.risks)
                self.new_files.extend(sub.new_files)


def check(code: str, cwd: str, created: set | None = None):
    created = created or set()
    try:
        from IPython.core.inputtransformer2 import TransformerManager
        py = TransformerManager().transform_cell(code)
    except Exception:
        py = code
    try:
        tree = ast.parse(py)
    except SyntaxError:
        return [], []
    v = _Visitor(cwd, created)
    v.visit(tree)
    seen, risks = set(), []
    for r in v.risks:
        key = (r["kind"], r["detail"])
        if key not in seen:
            seen.add(key)
            risks.append(r)
    return risks, v.new_files
