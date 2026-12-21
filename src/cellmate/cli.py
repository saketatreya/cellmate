"""cm: a new notebook in this folder, open in JupyterLab, with a coding agent built in (Claude Code or Antigravity).

    cm              new notebook here (2026-12-21.ipynb, then -2, -3 ...)
    cm NAME         open NAME.ipynb here (created if it doesn't exist)
    cm --status     running notebook servers
    cm --stop       stop this project's server and its kernels (--stop all: every server)

The notebook runs in the project's own Python (an active venv, the project's
.venv/venv/env, or an active conda env), with the project root importable. Nothing
is installed into that environment: if it lacks ipykernel, cm builds a small
overlay venv beside it (under ~/.local/share/cellmate) that sees its packages.

Each project (git root, else this folder) gets one JupyterLab server that runs in
the background and stops itself after an hour with no open notebooks. Notebooks
are stock .ipynb files with a plain `python3` kernel, so they open anywhere.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from pathlib import Path

HOME_ENV_PY = Path(sys.executable)  # cellmate's own env: the fallback kernel


def _xdg(var: str, default: str) -> Path:
    return Path(os.environ.get(var) or Path.home() / default) / "cellmate"


DATA = _xdg("XDG_DATA_HOME", ".local/share")
STATE = _xdg("XDG_STATE_HOME", ".local/state")


# ------------------------------------------------------------ environment --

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
            return p, f"{name}/"
    conda = os.environ.get("CONDA_PREFIX")
    if conda and os.environ.get("CONDA_DEFAULT_ENV") not in (None, "base"):
        return Path(conda) / "bin" / "python", f"conda env {os.environ.get('CONDA_DEFAULT_ENV')}"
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


def _make_overlay(py: Path, d: Path) -> Path:
    """A small venv with ipykernel whose sys.path also includes the project
    environment's site-packages (via site.addsitedir, so the project's own .pth
    files, e.g. editable installs, still work). The project env is untouched.

    (`uv run --with ipykernel` would do the same on the fly, but uv stays in the
    process tree and forwards SIGINT, so every interrupt arrives twice.)"""
    uv = shutil.which("uv")
    if not uv:
        sys.exit(f"cm: {py} has no ipykernel and uv isn't on PATH to build an overlay. "
                 f"Install ipykernel there, or pass --python.")
    info = json.loads(subprocess.run(
        [str(py), "-c", "import json, site, sys; print(json.dumps({'sp': site.getsitepackages(), "
                        "'ver': '%d.%d' % sys.version_info[:2]}))"],
        capture_output=True, text=True, check=True).stdout)
    opy = d / "bin" / "python"
    if opy.exists():
        ver = subprocess.run([str(opy), "-c", "import sys; print('%d.%d' % sys.version_info[:2])"],
                             capture_output=True, text=True).stdout.strip()
        if ver != info["ver"]:  # project env was rebuilt on another Python
            shutil.rmtree(d)
    if not opy.exists():
        print("cm: building a kernel overlay for this environment (once)...", flush=True)
        subprocess.run([uv, "venv", "-q", "--python", str(py), str(d)], check=True)
        subprocess.run([uv, "pip", "install", "-q", "--python", str(opy), "ipykernel"], check=True)
    sp = subprocess.run([str(opy), "-c", "import site; print(site.getsitepackages()[0])"],
                        capture_output=True, text=True, check=True).stdout.strip()
    lines = [f"import site; site.addsitedir({p!r})" for p in info["sp"]]
    (Path(sp) / "_cellmate_project.pth").write_text("\n".join(lines) + "\n")
    return opy


def _slug(root: Path) -> str:
    name = re.sub(r"[^a-z0-9]+", "-", root.name.lower()).strip("-") or "root"
    return f"{name}-{hashlib.sha1(str(root).encode()).hexdigest()[:6]}"


def ensure_kernel(root: Path, explicit_python: str | None) -> str:
    """Write this project's `python3` kernelspec (found first by the project's
    server through JUPYTER_PATH) and return a one-line description of the env."""
    pdir = DATA / "projects" / _slug(root)
    py, why = _find_python(root, explicit_python)
    probe = _probe(py) if py else None
    if py and probe is None:
        sys.exit(f"cm: {py} doesn't run")
    general = py is None
    if general:
        py, probe = HOME_ENV_PY, _probe(HOME_ENV_PY)
    ver, has_ipykernel = probe
    if tuple(map(int, ver.split("."))) < (3, 8):
        sys.exit(f"cm: {py} is Python {ver}; cellmate needs 3.8+")
    kpy = py if has_ipykernel else _make_overlay(py, pdir / "overlay")
    label = "general env: no project venv" if general else why.rstrip("/").replace("active venv ", "")
    pythonpath = os.pathsep.join(p for p in (str(root), os.environ.get("PYTHONPATH", "")) if p)
    spec = {
        "argv": [str(kpy), "-m", "ipykernel_launcher", "-f", "{connection_file}"],
        "display_name": f"Python {ver} ({label})",
        "language": "python",
        "interrupt_mode": "signal",
        # project root importable: `import models` works from notebooks/ in repos
        # that aren't installed as packages
        "env": {"PYTHONPATH": pythonpath},
        "metadata": {"cellmate": {"root": str(root), "python": str(py), "general": general}},
    }
    kdir = pdir / "kernels" / "python3"
    kdir.mkdir(parents=True, exist_ok=True)
    (kdir / "kernel.json").write_text(json.dumps(spec, indent=1))
    if general:
        return f"no venv in {root.name}: shared env with numpy, pandas, matplotlib (Python {ver})"
    return f"{root.name}/{label} (Python {ver})"


# ----------------------------------------------------------------- server --

def _registry(root: Path) -> Path:
    return STATE / "servers" / f"{_slug(root)}.json"


def _request(info: dict, path: str, method="GET", body=None, timeout=3):
    req = urllib.request.Request(f"http://127.0.0.1:{info['port']}{path}", method=method,
                                 data=None if body is None else json.dumps(body).encode(),
                                 headers={"Authorization": f"token {info['token']}",
                                          "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = r.read()
        return json.loads(data) if data else None


def _alive(info: dict) -> bool:
    try:
        _request(info, "/api/status")
        return True
    except (OSError, urllib.error.URLError, ValueError):
        return False


def _load(reg: Path):
    try:
        return json.loads(reg.read_text())
    except (OSError, ValueError):
        return None


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _start_server(root: Path) -> dict:
    reg = _registry(root)
    log = STATE / "logs" / f"{_slug(root)}.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    reg.parent.mkdir(parents=True, exist_ok=True)
    if log.exists() and log.stat().st_size > 5_000_000:
        log.replace(log.with_suffix(".log.1"))
    env = dict(os.environ)
    pdir = DATA / "projects" / _slug(root)
    env["JUPYTER_PATH"] = os.pathsep.join(p for p in (str(pdir), env.get("JUPYTER_PATH", "")) if p)
    env["CELLMATE_ROOT"] = str(root)
    for attempt in range(3):
        port, token = _free_port(), secrets.token_hex(24)
        cmd = [sys.executable, "-m", "jupyterlab", "--no-browser",
               "--ServerApp.ip=127.0.0.1", f"--ServerApp.port={port}", "--ServerApp.port_retries=0",
               f"--ServerApp.root_dir={root}", f"--IdentityProvider.token={token}",
               # stop when idle: only once no kernels are left (open notebooks keep it up)
               "--ServerApp.shutdown_no_activity_timeout=3600",
               # kernels of notebooks closed for a day are shut down (open ones never are)
               "--MappingKernelManager.cull_idle_timeout=86400",
               "--MappingKernelManager.cull_interval=600",
               "--MappingKernelManager.cull_connected=False",
               "--LabApp.check_for_updates_class=jupyterlab.NeverCheckForUpdate"]
        with open(log, "a") as lf:
            lf.write(f"\n--- {dt.datetime.now().isoformat(timespec='seconds')} cm start {root}\n")
            lf.flush()
            proc = subprocess.Popen(cmd, cwd=root, env=env, stdin=subprocess.DEVNULL, stdout=lf,
                                    stderr=subprocess.STDOUT, start_new_session=True)
        info = {"pid": proc.pid, "port": port, "token": token, "root": str(root), "log": str(log)}
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline and proc.poll() is None:
            if _alive(info):
                fd = os.open(reg, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                with os.fdopen(fd, "w") as f:
                    json.dump(info, f)
                return info
            time.sleep(0.2)
        if proc.poll() is None:
            proc.terminate()
    tail = log.read_text(errors="replace").splitlines()[-15:]
    sys.exit("cm: JupyterLab didn't start. Last lines of " + str(log) + ":\n" + "\n".join(tail))


def server_for(root: Path) -> dict:
    info = _load(_registry(root))
    if info and _alive(info):
        return info
    return _start_server(root)


def _open_sessions(info: dict) -> set:
    try:
        return {s["path"] for s in _request(info, "/api/sessions") or []}
    except (OSError, urllib.error.URLError, ValueError):
        return set()


# -------------------------------------------------------------- notebooks --

def _new_notebook(path: Path, track: bool):
    nb = {
        "cells": [{"cell_type": "code", "execution_count": None, "id": secrets.token_hex(4),
                   "metadata": {}, "outputs": [], "source": []}],
        "metadata": {
            "kernelspec": {"name": "python3", "display_name": "Python 3 (ipykernel)", "language": "python"},
            "language_info": {"name": "python"},
        },
        "nbformat": 4, "nbformat_minor": 5,
    }
    path.write_text(json.dumps(nb, indent=1) + "\n")
    if not track:
        return
    created = STATE / "created.json"
    paths = _load(created) or []
    created.parent.mkdir(parents=True, exist_ok=True)
    created.write_text(json.dumps(paths + [str(path)]))


def _untouched(path: Path) -> bool:
    try:
        nb = json.loads(path.read_text())
    except (OSError, ValueError):
        return False
    return all(not "".join(c.get("source", [])).strip() for c in nb.get("cells", []))


def cleanup_untouched(keep: Path | None = None):
    """Delete dated notebooks cm created that were never written in (and aren't
    open), so that `cm` always making a new notebook doesn't litter folders."""
    created = STATE / "created.json"
    paths = _load(created) or []
    if not paths:
        return
    open_by_root: dict = {}
    left = []
    for p in map(Path, paths):
        if not p.exists():
            continue
        if keep is not None and p == keep:
            left.append(str(p))
            continue
        if not _untouched(p):
            continue  # it's the user's now; stop tracking it
        root = _project_root(p.parent)
        if root not in open_by_root:
            info = _load(_registry(root))
            open_by_root[root] = _open_sessions(info) if info and _alive(info) else set()
        try:
            rel = p.relative_to(root).as_posix()
        except ValueError:
            rel = None
        if rel in open_by_root[root]:
            left.append(str(p))
        else:
            p.unlink()
    created.write_text(json.dumps(left))


def _dated_name(where: Path) -> Path:
    base = dt.date.today().isoformat()
    p, i = where / f"{base}.ipynb", 2
    while p.exists():
        p, i = where / f"{base}-{i}.ipynb", i + 1
    return p


def _open(info: dict, rel: str) -> str:
    """Open the notebook in the project's JupyterLab window if one is open, else
    in a new browser tab. Returns how it was opened."""
    try:
        r = _request(info, "/cellmate/open", "POST", {"path": rel})
        if r and r.get("opened"):
            return "opened in your JupyterLab window"
    except (OSError, urllib.error.URLError, ValueError):
        pass
    url = (f"http://127.0.0.1:{info['port']}/lab/tree/{urllib.parse.quote(rel)}"
           f"?token={info['token']}")
    webbrowser.open(url, new=2)  # an http URL: a file:// redirect page can go to a file manager
    return "opened in your browser"


# ------------------------------------------------------------------ admin --

def _migrate_name():
    """claude-cell was renamed cellmate: move its data and state folders over."""
    for new in (DATA, STATE):
        old = new.with_name("claude-cell")
        if old.is_dir() and not new.exists():
            old.rename(new)
    for pth in DATA.glob("projects/*/overlay/lib/python*/site-packages/_claude_cell_project.pth"):
        pth.unlink(missing_ok=True)


def _migrate_v2():
    """Remove the per-project kernelspecs and overlays the magic-based v2 registered."""
    marker = DATA / ".v3"
    if marker.exists():
        return
    try:
        from jupyter_client.kernelspec import KernelSpecManager
        kd = Path(KernelSpecManager().user_kernel_dir)
        for spec in kd.glob("cnb-*/kernel.json"):
            meta = json.loads(spec.read_text()).get("metadata", {}).get("claude_cell", {})
            if meta.get("created_by") == "cnb":
                shutil.rmtree(spec.parent, ignore_errors=True)
    except Exception:
        pass
    shutil.rmtree(DATA / "overlays", ignore_errors=True)
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.touch()


def _status():
    regs = sorted((STATE / "servers").glob("*.json")) if (STATE / "servers").exists() else []
    shown = False
    for reg in regs:
        info = _load(reg)
        if not info:
            continue
        if not _alive(info):
            reg.unlink()
            continue
        shown = True
        try:
            nbs = sorted(_open_sessions(info))
        except Exception:
            nbs = []
        print(f"{info['root']}\n  http://127.0.0.1:{info['port']}/lab?token={info['token']}"
              f"\n  open notebooks: {', '.join(nbs) if nbs else 'none'}")
    if not shown:
        print("cm: no servers running")


def _wait_exit(pid, seconds: float) -> bool:
    """True once process `pid` is gone (or there is no pid to wait for)."""
    if not isinstance(pid, int):
        return True
    deadline = time.time() + seconds
    while time.time() < deadline:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return True
        except PermissionError:
            return False
        # a zombie child of ours counts as gone
        try:
            if os.waitpid(pid, os.WNOHANG)[0] == pid:
                return True
        except ChildProcessError:
            pass
        time.sleep(0.1)
    return False


def _stop(root: Path | None):
    regs = [_registry(root)] if root else sorted((STATE / "servers").glob("*.json"))
    stopped = False
    for reg in regs:
        info = _load(reg) if reg.exists() else None
        if not info:
            continue
        if _alive(info):
            try:
                _request(info, "/api/shutdown", "POST", timeout=10)
            except (OSError, urllib.error.URLError, ValueError):
                pass
            # /api/shutdown answers at once; the process exits once its kernels
            # and agents are closed. Wait for that, then make sure.
            if not _wait_exit(info.get("pid"), 15):
                try:
                    os.killpg(info["pid"], signal.SIGTERM)
                except (ProcessLookupError, PermissionError, KeyError, TypeError):
                    pass
                _wait_exit(info.get("pid"), 5)
            print(f"cm: stopped the server for {info['root']}")
            stopped = True
        reg.unlink(missing_ok=True)
    if not stopped:
        print("cm: nothing running" + (f" for {root}" if root else ""))
    cleanup_untouched()


def main(argv=None):
    ap = argparse.ArgumentParser(prog="cm", description=__doc__.split("\n\n")[0],
                                 epilog=__doc__.split("\n\n", 1)[1],
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("name", nargs="?", help="notebook to open or create (default: a new dated one)")
    ap.add_argument("--python", help="interpreter (or env dir) for the kernel instead of auto-detecting")
    ap.add_argument("--no-open", action="store_true", help="don't open a browser; print the URL")
    ap.add_argument("--status", action="store_true", help="list running notebook servers")
    ap.add_argument("--stop", nargs="?", const="here", metavar="all",
                    help="stop this project's server (or `all`)")
    a = ap.parse_args(argv)

    _migrate_name()
    _migrate_v2()
    cwd = Path.cwd().resolve()
    root = _project_root(cwd).resolve()
    if a.status:
        return _status()
    if a.stop:
        return _stop(None if a.stop == "all" else root)

    if a.name:
        nb = Path(a.name).expanduser()
        if nb.suffix != ".ipynb":
            nb = nb.with_name(nb.name + ".ipynb")
        nb = (nb if nb.is_absolute() else cwd / nb).resolve()
        try:
            nb.relative_to(root)
        except ValueError:
            sys.exit(f"cm: {nb} is outside this project ({root}); run cm from its folder")
        cleanup_untouched(keep=nb)
    else:
        cleanup_untouched()
        nb = _dated_name(cwd)

    env_desc = ensure_kernel(root, a.python)
    info = server_for(root)
    if not nb.exists():
        nb.parent.mkdir(parents=True, exist_ok=True)
        _new_notebook(nb, track=not a.name)  # named ones are the user's: never auto-deleted
    rel = nb.relative_to(root).as_posix()
    url = f"http://127.0.0.1:{info['port']}/lab?token={info['token']}"
    how = "" if a.no_open else " · " + _open(info, rel)
    shown = os.path.relpath(nb, cwd)
    print(f"→ {shown} · {env_desc}{how}\n  {url}")


if __name__ == "__main__":
    main()
