"""Best-effort static check of agent code for things the researcher wants to
approve first: shell commands, deleting files, installing packages, and
overwriting existing files. Not a sandbox: obfuscated code gets through.

check(code, cwd, created, *, allow_append=True) -> (risks, new_files)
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
    "git": {"status", "log", "diff", "show", "rev-parse", "ls-files", "blame", "describe"},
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

_WRAPPER_OPT_ARGS = {
    "sudo": {"-u", "-g", "-C", "-D", "-R", "-T", "-p", "--user", "--group"},
    "env": {"-u", "-C", "-S", "--unset", "--chdir"},
    "xargs": {"-n", "-L", "-I", "-P", "-s", "-d", "-a", "-E", "--max-args", "--max-procs"},
    "nice": {"-n", "--adjustment"},
    "timeout": {"-k", "-s", "--kill-after", "--signal"},
    "stdbuf": {"-i", "-o", "-e"},
}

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
_MOVE_FUNCS = {"shutil.move", "os.rename", "os.replace", "os.renames", "os.truncate"}
_DELETE_METHODS = {"unlink", "rmdir"}  # pathlib
_SHELL_MAGICS = {"system", "sx", "sc", "bash", "sh", "script", "perl", "ruby", "rm", "mv",
                 "rmdir", "cp"}
_INSTALL_MAGICS = {"pip", "conda", "mamba", "uv"}
# magics that run the Python given to them: name -> options that take a value
_PYTHON_MAGICS = {"time": set(), "timeit": {"-n", "-r", "-p", "-v"},
                  "prun": {"-l", "-s", "-D", "-T"}, "capture": set()}
_PATH_CLASSES = {"Path", "pathlib.Path", "PosixPath", "pathlib.PosixPath"}
_PATH_METHODS = {"joinpath", "with_name", "with_stem", "with_suffix", "resolve", "absolute",
                 "expanduser"}  # pathlib methods returning another path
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


def _strip_wrappers(words: list[str]) -> list[str]:
    """Strip leading VAR=val assignments and wrapper commands (with their flags)."""
    wrappers = {"sudo", "nohup", "time", "env", "exec", "xargs", "command", "nice", "stdbuf", "timeout"}
    while words:
        if "=" in words[0] and not words[0].startswith("-"):
            words = words[1:]
            continue
        prog = os.path.basename(words[0])
        if prog not in wrappers:
            break
        opt_args = _WRAPPER_OPT_ARGS.get(prog, set())
        i = 1
        while i < len(words):
            w = words[i]
            if w == "--":
                i += 1
                break
            if prog == "env" and "=" in w and not w.startswith("-"):
                i += 1
                continue
            if not w.startswith("-"):
                break
            if w in opt_args and i + 1 < len(words):
                i += 2
            else:
                i += 1
        if prog == "timeout" and i < len(words):
            i += 1  # skip the duration argument
        words = words[i:]
    return words


def _git_readonly(sub: str, args: list[str]) -> bool:
    """True when `git <sub> <args...>` only inspects repository state."""
    if sub in _READONLY_SUB["git"]:
        return True
    if sub == "branch":
        safe = {"-a", "--all", "-r", "--remotes", "-l", "--list", "-v", "-vv", "--verbose", "--show-current"}
        prefixes = ("--contains", "--merged", "--no-merged", "--format", "--sort", "--points-at", "--color")
        return all(a in safe or a.startswith(prefixes) for a in args)
    if sub == "tag":
        if not args:
            return True
        if args[0] in ("-l", "--list"):
            bad = {"-d", "--delete", "-a", "--annotate", "-s", "--sign", "-f", "--force", "-m"}
            return not any(a in bad for a in args)
        safe = {"-l", "--list", "-n"}
        prefixes = ("--contains", "--points-at", "--merged", "--no-merged", "--sort", "--format")
        return all(a in safe or a.startswith(prefixes) for a in args)
    if sub == "remote":
        if not args or args in (["-v"], ["--verbose"]):
            return True
        return args[0] in ("get-url", "show")
    return False


def _unquoted(cmd: str) -> str:
    """cmd with comments, escapes and quoted text blanked, so a quoted '>' isn't
    taken for a redirect. Double quotes holding a command substitution are kept."""
    def blank(m):
        s = m.group(0)
        if s.startswith("#"):
            return ""
        return s if s.startswith('"') and ("$(" in s or "`" in s) else "_"
    return re.sub(r"""\\.|'[^']*'|"(?:\\.|[^"\\])*"|(?<![^\s;|&])#[^\n]*""", blank, cmd)


def shell_risks(cmd: str) -> list:
    """Classify a shell command line. [] if every command in it only reads."""
    risks = []
    # drop redirects that write no file (2>&1, >/dev/null), then spell &> >& >| as >
    plain = re.sub(r"""\d*>&\s*[\d-](?![^\s;|&)`])|(?:&|\d+)?>>?[|&]?\s*(["']?)/dev/null\1(?![^\s;|&)`"'])""",
                   " ", cmd)
    plain = re.sub(r"&>|>&|>\|", ">", plain)
    if re.search(r">\s*[^&\s>]", _unquoted(plain)):
        risks.append({"kind": "overwrite", "detail": f"shell redirect: {_shorten(cmd)}"})
    for part in re.split(r"\|\||&&|[;|&\n]|\$\(|`", plain):
        try:
            words = shlex.split(part, comments=True)
        except ValueError:
            words = part.split()
        words = _strip_wrappers(words)
        if not words:
            continue
        prog = os.path.basename(words[0])
        sub = words[1] if len(words) > 1 else ""
        rest = words[2:]
        # the installer's verb, past any flags; also `python -m pip install`
        tool, args = prog, words[1:]
        if re.fullmatch(r"python[\d.]*|\{sys\.executable\}", prog) and "-m" in args:
            tool, args = (args[args.index("-m") + 1:] or [""])[0], args[args.index("-m") + 2:]
        args = [a for a in args if not a.startswith("-")]
        if tool == "uv" and args[:1] == ["pip"]:
            args = args[1:]
        if prog in _DELETE_CMDS:
            risks.append({"kind": "delete", "detail": _shorten(part)})
        elif prog in _MOVE_CMDS:
            risks.append({"kind": "delete", "detail": f"moves/overwrites files: {_shorten(part)}"})
        elif tool in _INSTALLERS and args and args[0] in _INSTALL_VERBS:
            risks.append({"kind": "install", "detail": _shorten(part)})
        elif prog == "find" and any(w in ("-delete", "-exec", "-execdir") for w in words):
            risks.append({"kind": "delete", "detail": _shorten(part)})
        elif prog == "sort" and any(w == "-o" or w.startswith("-o") or w == "--output" or w.startswith("--output=")
                                    for w in words[1:]):
            risks.append({"kind": "overwrite", "detail": _shorten(part)})
        elif prog == "git":
            if not _git_readonly(sub, rest):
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


class _Visitor(ast.NodeVisitor):
    def __init__(self, cwd: str, created: set, allow_append: bool = True):
        self.cwd, self.created, self.allow_append = cwd, created, allow_append
        self.aliases: dict = {"np": "numpy", "plt": "matplotlib.pyplot"}
        self.consts: dict[str, str] = {}
        self.mem_buffers: set[str] = set()
        self.paths: set[str] = set()  # variables holding a pathlib path
        self.risks: list = []
        self.new_files: list = []

    def _str(self, node) -> str | None:
        if node is None:
            return None
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            return node.value
        if isinstance(node, ast.Name) and node.id in self.consts:
            return self.consts[node.id]
        if isinstance(node, ast.Call):
            fn = _dotted(node.func, self.aliases)
            if fn in ("Path", "pathlib.Path", "os.path.join") and node.args:
                parts = [self._str(a) for a in node.args]
                if all(p is not None for p in parts):
                    return os.path.join(*parts)
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Div):
            left, right = self._str(node.left), self._str(node.right)
            if left is not None and right is not None:
                return os.path.join(left, right)
        return None

    def _is_path(self, node) -> bool:
        if isinstance(node, ast.Name):
            return node.id in self.paths
        if isinstance(node, ast.Attribute):
            return node.attr == "parent" and self._is_path(node.value)
        if isinstance(node, ast.Call):
            fn = _dotted(node.func, self.aliases) or ""
            if fn in _PATH_CLASSES or fn.rsplit(".", 1)[0] in _PATH_CLASSES:  # Path(), Path.home()
                return True
            return (isinstance(node.func, ast.Attribute) and node.func.attr in _PATH_METHODS
                    and self._is_path(node.func.value))
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Div):
            # `D / 'x.csv'` is a path even when D comes from an earlier cell
            return any(self._is_path(n) or isinstance(n, ast.JoinedStr)
                       or (isinstance(n, ast.Constant) and isinstance(n.value, str))
                       for n in (node.left, node.right))
        return False

    def _is_mem_buffer(self, node) -> bool:
        if isinstance(node, ast.Name) and node.id in self.mem_buffers:
            return True
        if isinstance(node, ast.Call):
            fn = _dotted(node.func, self.aliases) or ""
            return fn in ("BytesIO", "StringIO", "io.BytesIO", "io.StringIO")
        return False

    def _cmd_text(self, node) -> str | None:
        s = self._str(node)
        if s is not None:
            return s
        if isinstance(node, (ast.List, ast.Tuple)):
            items = [self._str(e) for e in node.elts]
            if all(i is not None for i in items):
                return " ".join(shlex.quote(i) for i in items)
        return None

    def visit_Import(self, node):
        for a in node.names:
            self.aliases[a.asname or a.name.split(".")[0]] = a.name if a.asname else a.name.split(".")[0]

    def visit_ImportFrom(self, node):
        for a in node.names:
            if node.module:
                self.aliases[a.asname or a.name] = f"{node.module}.{a.name}"

    def visit_Assign(self, node):
        self.visit(node.value)
        if len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            var = node.targets[0].id
            s = self._str(node.value)
            if self._is_path(node.value):
                self.paths.add(var)
            else:
                self.paths.discard(var)
            if s is not None:
                self.consts[var] = s
                self.mem_buffers.discard(var)
            elif self._is_mem_buffer(node.value):
                self.mem_buffers.add(var)
                self.consts.pop(var, None)
            else:
                self.consts.pop(var, None)
                self.mem_buffers.discard(var)
        for t in node.targets:
            self.visit(t)

    def _write(self, path_node, how: str):
        if path_node is None or (isinstance(path_node, ast.Constant) and path_node.value is None):
            return
        if self._is_mem_buffer(path_node):
            return
        path = self._str(path_node)
        if path is None:
            self.risks.append({"kind": "overwrite",
                               "detail": f"{how} writes to computed path {_shorten(ast.unparse(path_node), 40)}"})
            return
        full = os.path.normpath(os.path.join(self.cwd, os.path.expanduser(path)))
        if os.path.exists(full) and full not in self.created:
            self.risks.append({"kind": "overwrite", "detail": f"{how} overwrites {path}"})
        elif not os.path.exists(full):
            self.new_files.append(full)

    def _touch_new(self, path_node, how: str):
        """Non-destructive create/append (`'a'` or `'x'`): safe in run_cell on
        existing files, tracked if creating a new file, and refused in peek."""
        if path_node is None or self._is_mem_buffer(path_node):
            return
        path = self._str(path_node)
        if path is None:
            if not self.allow_append:
                self.risks.append({"kind": "overwrite",
                                   "detail": f"{how} writes to computed path {_shorten(ast.unparse(path_node), 40)}"})
            return
        full = os.path.normpath(os.path.join(self.cwd, os.path.expanduser(path)))
        if not self.allow_append and os.path.exists(full) and full not in self.created:
            self.risks.append({"kind": "overwrite", "detail": f"{how} modifies {path}"})
        elif not os.path.exists(full):
            self.new_files.append(full)

    def visit_Call(self, node):
        name = _dotted(node.func, self.aliases) or ""
        attr = node.func.attr if isinstance(node.func, ast.Attribute) else None
        args = node.args
        if name.startswith("get_ipython()."):
            self._ipython(name.split(".", 1)[1], args)
        elif name in _SHELL_FUNCS:
            cmd = self._cmd_text(args[0]) if args else None
            found = shell_risks(cmd) if cmd is not None else [
                {"kind": "shell", "detail": f"{name}(...) with a computed command"}]
            self.risks.extend(found)
        elif name in _DELETE_FUNCS:
            self.risks.append({"kind": "delete", "detail": f"{name}({_shorten(ast.unparse(args[0]) if args else '', 60)})"})
        elif name in _MOVE_FUNCS:
            self.risks.append({"kind": "delete", "detail": f"{name}(...) moves/renames files"})
        elif attr in _DELETE_METHODS and not name.startswith(("numpy", "pandas")):
            self.risks.append({"kind": "delete", "detail": f"{_shorten(ast.unparse(node.func), 60)}()"})
        elif name in ("open", "io.open", "builtins.open") or (attr == "open" and (
                name.endswith("Path.open") or self._is_path(node.func.value))):
            is_path_open = attr == "open" and name not in ("io.open", "builtins.open")
            target = node.func.value if is_path_open else (
                args[0] if args else next((k.value for k in node.keywords if k.arg == "file"), None))
            mode_arg = (args[0] if args else None) if is_path_open else (args[1] if len(args) > 1 else None)
            mode_node = mode_arg or next((k.value for k in node.keywords if k.arg == "mode"), None)
            mode = "r" if mode_node is None else self._str(mode_node)
            if mode is None or "w" in mode or ("+" in mode and "a" not in mode):
                label = f"open(..., {mode!r})" if mode else "open(...)"
                self._write(target, label)
            elif "a" in mode or "x" in mode:
                self._touch_new(target, f"open(..., {mode!r})")
        elif name in _WRITER_FUNCS:
            i = _WRITER_FUNCS[name]
            if i is not None:
                kw = next((k.value for k in node.keywords if k.arg in ("file", "fname", "f", "dst")), None)
                target = args[i] if len(args) > i else kw
                self._write(target, name.rsplit(".", 1)[-1])
            elif name == "pickle.dump":
                target = args[1] if len(args) > 1 else next((k.value for k in node.keywords if k.arg == "file"), None)
                if target is not None and not self._is_mem_buffer(target):
                    # pickle.dump takes an open file object (whose open(..., 'wb') was already checked)
                    pass
        elif attr in _WRITERS:
            i = _WRITERS[attr]
            if i is None:  # Path("x").write_text(...)
                self._write(node.func.value, attr)
            elif args:
                self._write(args[i], attr)
            else:
                kw = next((k.value for k in node.keywords
                           if k.arg in ("path", "path_or_buf", "fname", "excel_writer", "buf")), None)
                self._write(kw, attr)
        self.generic_visit(node)

    def _magic_code(self, magic: str, line: str) -> str:
        """The code on a %time/%timeit/%prun line, after the magic's options."""
        line = line.strip()
        while m := re.match(r"(--?[A-Za-z][\w-]*)(?:\s+|$)", line):
            opt, line = m.group(1), line[m.end():]
            flag = opt[:2]
            if flag in _PYTHON_MAGICS[magic]:
                value = opt[2:]
                if not value:
                    value, _, line = line.partition(" ")
                    line = line.lstrip()
                if flag in ("-D", "-T"):  # %prun saves its report to this file
                    self._write(ast.Constant(value), f"%prun {flag}")
        return line

    def _python(self, code: str):
        """Analyse code a magic runs, in the same namespace as the rest of the cell."""
        try:
            tree = ast.parse(_to_python(code.strip("\n")))
        except SyntaxError:
            return
        self.visit(tree)

    def _ipython(self, meth: str, args):
        lit = [self._str(a) for a in args]
        if meth in ("system", "getoutput"):
            cmd = lit[0] if lit else None
            self.risks.extend(shell_risks(cmd) if cmd is not None else
                              [{"kind": "shell", "detail": "shell command"}])
        elif meth == "run_line_magic" and lit and lit[0]:
            magic, line = lit[0], lit[1] if len(lit) > 1 and lit[1] is not None else ""
            if magic in _PYTHON_MAGICS:
                self._python(self._magic_code(magic, line))
            elif magic in _INSTALL_MAGICS:
                args = [w for w in line.split() if not w.startswith("-")]
                if any(w in _INSTALL_VERBS for w in args):
                    self.risks.append({"kind": "install", "detail": f"%{magic} {_shorten(line)}"})
            elif magic in _SHELL_MAGICS:
                found = shell_risks(f"{magic} {line}" if magic in ("rm", "mv", "rmdir", "cp") else line)
                self.risks.extend(found)
            elif magic == "run":
                self.risks.append({"kind": "shell", "detail": f"%run {_shorten(line)}"})
        elif meth == "run_cell_magic" and lit and lit[0]:
            magic, line, body = lit[0], lit[1] or "", lit[2] if len(lit) > 2 and lit[2] else ""
            if magic in _PYTHON_MAGICS:
                # %%timeit/%%prun also run the code on the magic line; %%capture's is a name
                if magic != "capture":
                    self._python(self._magic_code(magic, line))
                self._python(body)
            elif magic in _SHELL_MAGICS:
                self.risks.extend(shell_risks(body) or [])
            elif magic in ("writefile", "file"):
                path = line.split()[-1] if line.split() else ""
                if path:
                    self._write(ast.Constant(path), "%%writefile")
            elif magic in _INSTALL_MAGICS:
                self.risks.append({"kind": "install", "detail": f"%%{magic}"})
            elif body:
                sub = _Visitor(self.cwd, self.created, allow_append=self.allow_append)
                sub.aliases = dict(self.aliases)
                sub.consts = dict(self.consts)
                sub.paths = set(self.paths)
                try:
                    sub.visit(ast.parse(body))
                except SyntaxError:
                    pass
                self.risks.extend(sub.risks)
                self.new_files.extend(sub.new_files)


def _to_python(code: str) -> str:
    """Turn IPython syntax (%magic, !cmd) into the Python calls it stands for."""
    try:
        from IPython.core.inputtransformer2 import TransformerManager
        return TransformerManager().transform_cell(code)
    except Exception:
        return code


def check(code: str, cwd: str, created: set | None = None, *, allow_append: bool = True):
    created = created or set()
    try:
        tree = ast.parse(_to_python(code))
    except SyntaxError:
        return [], []
    v = _Visitor(cwd, created, allow_append=allow_append)
    v.visit(tree)
    seen, risks = set(), []
    for r in v.risks:
        key = (r["kind"], r["detail"])
        if key not in seen:
            seen.add(key)
            risks.append(r)
    return risks, v.new_files
