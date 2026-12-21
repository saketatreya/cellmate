"""cnb: create a claude-cell notebook in the current project and open it.

    cnb                    scratch-YYYY-MM-DD.ipynb here, opened in JupyterLab
    cnb eda                eda.ipynb (opens it if it already exists)
    cnb eda --code         open in VS Code instead
    cnb eda --no-open      just create it
    cnb --kernel-only      only (re)register this project's kernel
    cnb --list             kernels cnb has registered
    cnb --prune            remove kernels whose project or Python is gone

The notebook gets a kernel that runs in the project's own Python environment
(an active venv, the project's .venv, or an active conda env), with %%claude
and %%agy loaded automatically. Nothing is installed into the project's
environment: if it lacks ipykernel, cnb builds a small overlay venv (under
~/.local/share/claude-cell/overlays) with ipykernel that sees the project's packages.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import webbrowser
from pathlib import Path

SRC = Path(__file__).resolve().parent.parent  # .../src: put on the kernel's PYTHONPATH
HOME_ENV_PY = Path(sys.executable)            # claude-cell's own env: the fallback
KERNEL_PREFIX = "cnb-"


def _project_root(start: Path) -> Path:
    try:
        out = subprocess.run(["git", "-C", str(start), "rev-parse", "--show-toplevel"],
                             capture_output=True, text=True, timeout=5)
        if out.returncode == 0 and out.stdout.strip():
            return Path(out.stdout.strip())
    except (OSError, subprocess.TimeoutExpired):
        pass
    return start


def _find_python(root: Path, explicit: str | None):
    """(python path, why) for the project, or (None, reason) if none found."""
    if explicit:
        p = Path(explicit).expanduser()
        if p.is_dir():
            p = p / "bin" / "python"
        return p, "--python"
    venv = os.environ.get("VIRTUAL_ENV")
    if venv and (Path(venv) / "bin" / "python").exists():
        return Path(venv) / "bin" / "python", f"active venv {venv}"
    for name in (".venv", "venv", "env"):
        p = root / name / "bin" / "python"
        if p.exists():
            return p, f"{name}/ in the project"
    conda = os.environ.get("CONDA_PREFIX")
    if conda and os.environ.get("CONDA_DEFAULT_ENV") not in (None, "base"):
        return Path(conda) / "bin" / "python", f"active conda env {conda}"
    return None, "no project environment found"


def _probe(py: Path):
    """(python version string, has_ipykernel) or None if it doesn't run."""
    try:
        out = subprocess.run(
            [str(py), "-c", "import sys, importlib.util as u; "
                            "print('%d.%d' % sys.version_info[:2], bool(u.find_spec('ipykernel')))"],
            capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if out.returncode != 0:
        return None
    ver, has = out.stdout.split()
    return ver, has == "True"


def _kernel_dir() -> Path:
    from jupyter_client.kernelspec import KernelSpecManager
    return Path(KernelSpecManager().user_kernel_dir)


def _kernel_name(root: Path) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", root.name.lower()).strip("-") or "project"
    return f"{KERNEL_PREFIX}{slug}-{hashlib.sha1(str(root).encode()).hexdigest()[:6]}"


def _overlay_dir() -> Path:
    base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    return base / "claude-cell" / "overlays"


def _make_overlay(py: Path, name: str) -> Path:
    """A small venv with ipykernel whose sys.path also includes the project
    environment's site-packages (via site.addsitedir, so the project's own .pth
    files, e.g. editable installs, still work). The project env is untouched.

    (`uv run --with ipykernel` would do the same on the fly, but uv stays in the
    process tree and forwards SIGINT, so every interrupt arrives twice.)"""
    uv = shutil.which("uv")
    if not uv:
        sys.exit(f"cnb: {py} has no ipykernel and uv isn't on PATH to build an overlay. "
                 f"Install ipykernel there, or pass --python.")
    info = json.loads(subprocess.run(
        [str(py), "-c", "import json, site, sys; print(json.dumps({'sp': site.getsitepackages(), "
                        "'ver': '%d.%d' % sys.version_info[:2]}))"],
        capture_output=True, text=True, check=True).stdout)
    d = _overlay_dir() / name
    opy = d / "bin" / "python"
    if not opy.exists():
        subprocess.run([uv, "venv", "-q", "--python", str(py), str(d)], check=True)
    ver = subprocess.run([str(opy), "-c", "import sys; print('%d.%d' % sys.version_info[:2])"],
                         capture_output=True, text=True).stdout.strip()
    if ver != info["ver"]:  # project env was rebuilt on another Python
        shutil.rmtree(d)
        subprocess.run([uv, "venv", "-q", "--python", str(py), str(d)], check=True)
    subprocess.run([uv, "pip", "install", "-q", "--python", str(opy), "ipykernel"], check=True)
    sp = subprocess.run([str(opy), "-c", "import site; print(site.getsitepackages()[0])"],
                        capture_output=True, text=True, check=True).stdout.strip()
    lines = [f"import site; site.addsitedir({p!r})" for p in info["sp"]]
    (Path(sp) / "_claude_cell_project.pth").write_text("\n".join(lines) + "\n")
    return opy


def register_kernel(root: Path, py: Path, has_ipykernel: bool, note: str) -> tuple:
    name = _kernel_name(root)
    launch = ["-m", "ipykernel_launcher", "-f", "{connection_file}", "--ext=claude_cell"]
    if has_ipykernel:
        argv = [str(py)] + launch
    else:
        argv = [str(_make_overlay(py, name))] + launch
    display = f"{root.name} (claude-cell)" + ("" if note != "fallback" else " · general env")
    spec = {
        "argv": argv,
        "display_name": display,
        "language": "python",
        # project root on the path too: `import models` works from notebooks/ in repos
        # that aren't installed as packages
        "env": {"PYTHONPATH": os.pathsep.join([str(SRC), str(root)]), "CLAUDE_CELL_ROOT": str(root)},
        "metadata": {"claude_cell": {"root": str(root), "python": str(py), "created_by": "cnb"}},
    }
    d = _kernel_dir() / name
    d.mkdir(parents=True, exist_ok=True)
    (d / "kernel.json").write_text(json.dumps(spec, indent=1))
    return name, display


def _new_notebook(path: Path, kernel: str, display: str):
    cheat = ("`%%claude` → Claude Code · `%%agy` → Antigravity · options go before the request: "
             "`-c` copy its code into a new cell, `-m MODEL`, `-e EFFORT` (claude), `--ask` confirm "
             "each run · `%claude_reset` · `%claude_code`")
    nb = {
        "cells": [
            {"cell_type": "markdown", "metadata": {}, "source": [f"# {path.stem}\n", f"<sub>{cheat}</sub>"]},
            {"cell_type": "code", "execution_count": None, "metadata": {}, "outputs": [],
             "source": ["%%claude\n"]},
        ],
        "metadata": {
            "kernelspec": {"name": kernel, "display_name": display, "language": "python"},
            "language_info": {"name": "python"},
        },
        "nbformat": 4, "nbformat_minor": 5,
    }
    for c in nb["cells"]:
        c["id"] = hashlib.sha1(os.urandom(8)).hexdigest()[:8]
    path.write_text(json.dumps(nb, indent=1) + "\n")


def _default_name(where: Path) -> Path:
    base = f"scratch-{dt.date.today().isoformat()}"
    p, i = where / f"{base}.ipynb", 2
    while p.exists():
        p, i = where / f"{base}-{i}.ipynb", i + 1
    return p


def _open_in_lab(nb: Path, root: Path):
    """Open in an already-running Jupyter server that can see the file, else start one."""
    try:
        from jupyter_server.serverapp import list_running_servers
        servers = list(list_running_servers())
    except Exception:
        servers = []
    for s in servers:
        sroot = Path(s.get("root_dir") or s.get("notebook_dir") or "/").resolve()
        try:
            rel = nb.resolve().relative_to(sroot)
        except ValueError:
            continue
        url = f"{s['url'].rstrip('/')}/lab/tree/{rel.as_posix()}"
        if s.get("token"):
            url += f"?token={s['token']}"
        print(f"cnb: opening in the running Jupyter server at {s['url']}")
        webbrowser.open(url)
        return
    lab_root = root if nb.resolve().is_relative_to(root.resolve()) else nb.parent
    print(f"cnb: starting JupyterLab in {lab_root} (Ctrl-C to stop)")
    os.chdir(lab_root)
    os.execv(sys.executable, [sys.executable, "-m", "jupyterlab",
                              str(nb.resolve().relative_to(lab_root.resolve()))])


def _list(prune: bool):
    kd = _kernel_dir()
    found = False
    for spec in sorted(kd.glob(f"{KERNEL_PREFIX}*/kernel.json")):
        meta = json.loads(spec.read_text()).get("metadata", {}).get("claude_cell", {})
        root, py = Path(meta.get("root", "?")), Path(meta.get("python", "?"))
        gone = not root.is_dir() or not py.exists()
        found = True
        if prune and gone:
            shutil.rmtree(spec.parent)
            shutil.rmtree(_overlay_dir() / spec.parent.name, ignore_errors=True)
            print(f"removed  {spec.parent.name}  ({root})")
        else:
            print(f"{'MISSING ' if gone else ''}{spec.parent.name}  {root}  [{py}]")
    if not found:
        print("cnb: no kernels registered yet")


def main(argv=None):
    ap = argparse.ArgumentParser(prog="cnb", description=__doc__.split("\n\n")[0],
                                 epilog=__doc__.split("\n\n", 1)[1],
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("name", nargs="?", help="notebook name (default: scratch-<date>)")
    ap.add_argument("--python", help="interpreter (or env dir) to use instead of auto-detecting")
    ap.add_argument("--root", help="project root (default: git root, else the current dir)")
    ap.add_argument("--code", action="store_true", help="open in VS Code instead of JupyterLab")
    ap.add_argument("--no-open", action="store_true", help="create it, don't open it")
    ap.add_argument("--kernel-only", action="store_true", help="only register this project's kernel")
    ap.add_argument("--list", action="store_true", help="list kernels cnb has registered")
    ap.add_argument("--prune", action="store_true", help="remove kernels whose project or Python is gone")
    a = ap.parse_args(argv)

    if a.list or a.prune:
        return _list(a.prune)

    cwd = Path.cwd()
    root = Path(a.root).expanduser().resolve() if a.root else _project_root(cwd)
    py, why = _find_python(root, a.python)
    probe = _probe(py) if py else None
    note = "project"
    if py and probe is None:
        sys.exit(f"cnb: {py} doesn't run")
    if not py:
        print(f"cnb: {why} in {root}; using claude-cell's general env "
              f"(numpy, pandas, matplotlib). Use --python to pick another.")
        py, probe, note = HOME_ENV_PY, _probe(HOME_ENV_PY), "fallback"
    ver, has_ipykernel = probe
    if tuple(map(int, ver.split("."))) < (3, 8):
        sys.exit(f"cnb: {py} is Python {ver}; claude-cell needs 3.8+")

    kernel, display = register_kernel(root, py, has_ipykernel, note)
    how = "" if has_ipykernel else ", via an ipykernel overlay"
    print(f"cnb: kernel '{display}' → {py} (Python {ver}, {why if note == 'project' else 'fallback'}{how})")
    if a.kernel_only:
        return

    if a.name:
        nb = Path(a.name).expanduser()
        if nb.suffix != ".ipynb":
            nb = nb.with_name(nb.name + ".ipynb")
        nb = (cwd / nb) if not nb.is_absolute() else nb
    else:
        nb = _default_name(cwd)
    if nb.exists():
        print(f"cnb: {nb} exists; opening it as is")
    else:
        nb.parent.mkdir(parents=True, exist_ok=True)
        _new_notebook(nb, kernel, display)
        print(f"cnb: created {nb}")

    if a.no_open:
        return
    if a.code:
        code = shutil.which("code")
        if not code:
            sys.exit("cnb: `code` not on PATH")
        os.execv(code, [code, str(root), str(nb)])
    _open_in_lab(nb, root)


if __name__ == "__main__":
    main()
