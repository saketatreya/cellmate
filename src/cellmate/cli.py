"""cm: a new notebook in this folder, open in JupyterLab, with a coding agent built in (Claude Code or Antigravity).

    cm              new notebook here (2026-12-21.ipynb, then -2, -3 ...)
    cm NAME         open NAME.ipynb here (created if it doesn't exist)
    cm --fork SRC   branch SRC.ipynb into a new notebook (optionally --up-to CELL)
    cm --check [NB] check reproducibility & hidden-state traps across notebooks
    cm --export FMT distill a notebook to a clean Markdown report (`md`) or script (`py`)
    cm --list       list notebooks in this project with summaries
    cm --search Q   search findings, runs, notes, requests, code and outputs across the project
    cm --port PORT  run (or reuse) this project's server on a fixed port
    cm --status     running notebook servers
    cm --usage      subscription quota usage (Antigravity & Claude)
    cm --logs       recent server log output for this project
    cm --stop       stop this project's server and its kernels (--stop all: every server)

The notebook runs in the project's own Python (an active venv, the project's
.venv/venv/env, or an active conda env), with the project root importable. When
none exists yet, cm initializes an isolated `.venv` via `uv` (linked from uv's
wheel cache with near-zero extra disk usage; pass `--no-venv` to use cellmate's
shared fallback env instead). Existing project environments are never modified:
if one lacks ipykernel, cm builds a small overlay venv beside it.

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
# what a new scratch .venv starts with (from uv's cache: links, not copies, on one filesystem)
VENV_SEED = ("ipykernel", "numpy", "pandas", "matplotlib")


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
            top = Path(out.stdout.strip())
            # a dotfiles repo at $HOME (or /) doesn't make every folder below it one project
            if not _too_broad(top):
                return top
    except (OSError, subprocess.TimeoutExpired):
        pass
    return start


def _too_broad(root: Path) -> bool:
    """Your home folder or / : far too big to be a project (cellmate scans the project)."""
    try:
        r = root.resolve()
        return r == Path(r.anchor) or r == Path.home().resolve()
    except OSError:
        return False


class _ProjectLock:
    """One `cm` at a time per project, so two at once can't start two servers."""

    def __init__(self, root: Path):
        self.path = STATE / "locks" / f"{_slug(root)}.lock"
        self.f = None

    def __enter__(self):
        try:
            import fcntl
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.f = open(self.path, "w")
            fcntl.flock(self.f, fcntl.LOCK_EX)
        except (ImportError, OSError):
            self.f = None
        return self

    def __exit__(self, *exc):
        if self.f is not None:
            self.f.close()  # releases the lock


def _find_python(root: Path, explicit: str | None):
    """(python path, why) for the project, or (None, reason) if none found."""
    if explicit:
        # abspath (not resolve) keeps a venv's bin/python symlink intact so pyvenv.cfg applies
        p = Path(os.path.abspath(os.path.expanduser(explicit)))
        if p.is_dir():
            p = p / "bin" / "python"
        env_dir = p.parent.parent if p.parent.name == "bin" else None
        if env_dir and env_dir.name not in ("", "usr", "local"):
            try:
                why = env_dir.relative_to(root).as_posix()
            except ValueError:
                why = str(env_dir)
        else:
            why = str(p)
        return p, why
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
    if conda and os.environ.get("CONDA_DEFAULT_ENV") == "base" and (Path(conda) / "bin" / "python").exists():
        return Path(conda) / "bin" / "python", "conda env base"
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
        try:
            subprocess.run([uv, "venv", "-q", "--python", str(py), str(d)], check=True)
            subprocess.run([uv, "pip", "install", "-q", "--python", str(opy), "ipykernel"], check=True)
        except (subprocess.CalledProcessError, KeyboardInterrupt) as e:
            shutil.rmtree(d, ignore_errors=True)
            if isinstance(e, KeyboardInterrupt):
                raise
            sys.exit(f"cm: couldn't install ipykernel for {py} (offline?). "
                     f"Install it into that environment yourself, or run cm again once online.")
    sp = subprocess.run([str(opy), "-c", "import site; print(site.getsitepackages()[0])"],
                        capture_output=True, text=True, check=True).stdout.strip()
    lines = [f"import site; site.addsitedir({p!r})" for p in info["sp"]]
    (Path(sp) / "_cellmate_project.pth").write_text("\n".join(lines) + "\n")
    return opy


def _slug(root: Path) -> str:
    name = re.sub(r"[^a-z0-9]+", "-", root.name.lower()).strip("-") or "root"
    return f"{name}-{hashlib.sha1(str(root).encode()).hexdigest()[:6]}"


def _has_pyproject_deps(root: Path) -> bool:
    pp = root / "pyproject.toml"
    if not pp.is_file():
        return False
    try:
        txt = pp.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False
    return bool(re.search(r"(?m)^\s*\[project\]\s*$", txt))


def _auto_create_project_venv(root: Path) -> tuple[Path, str] | None:
    """Create `<root>/.venv` via `uv` on first run when no project environment exists.
    Uses `uv`'s content-addressed cache hardlinks/reflinks so disk cost is negligible."""
    resolved = root.resolve()
    if resolved in (Path("/"), Path.home().resolve()):
        return None
    uv = shutil.which("uv")
    if not uv:
        return None
    vdir = root / ".venv"
    vpy = vdir / "bin" / "python"
    existed = vdir.exists()
    try:
        return _seed_project_venv(root, uv, vdir, vpy)
    except KeyboardInterrupt:
        if not existed:
            shutil.rmtree(vdir, ignore_errors=True)
        raise


def _seed_project_venv(root: Path, uv: str, vdir: Path, vpy: Path) -> tuple[Path, str] | None:
    existed = vdir.exists()
    if _has_pyproject_deps(root):
        # No timeout and uv's own progress output: a repo pinning torch can take minutes
        print("cm: initializing .venv from pyproject.toml (once)...", flush=True)
        r = subprocess.run([uv, "sync"], cwd=root, stdout=sys.stderr)
        if r.returncode == 0 and vpy.exists():
            return vpy, ".venv/"
        print("cm: uv sync failed; creating a plain .venv instead", flush=True)
    print("cm: creating .venv for this project (once)...", flush=True)
    # --allow-existing: reuse what a failed `uv sync` left behind rather than erroring
    r = subprocess.run([uv, "venv", "-q", "--allow-existing", "--python", str(HOME_ENV_PY), str(vdir)],
                       capture_output=True, text=True)
    if r.returncode != 0 or not vpy.exists():
        return None
    pkgs = list(VENV_SEED)
    # Prefer instant zero-network hardlink/reflink from `~/.cache/uv`, falling back gracefully
    seeded = subprocess.run([uv, "pip", "install", "-q", "--offline", "--python", str(vpy), *pkgs],
                            capture_output=True, text=True)
    if seeded.returncode != 0:
        seeded = subprocess.run([uv, "pip", "install", "-q", "--python", str(vpy), *pkgs],
                                capture_output=True, text=True)
    if seeded.returncode != 0:
        # a .venv without ipykernel would be found (and fail) on every later run
        if not existed:
            shutil.rmtree(vdir, ignore_errors=True)
        print(f"cm: couldn't install {', '.join(pkgs)} into .venv (offline?), so it was removed. "
              "Using cellmate's own Python for now; run cm again once online.", flush=True)
        return None
    if (root / "requirements.txt").is_file():
        print("cm: this project has a requirements.txt; to install it into the new .venv run\n"
              f"    uv pip install --python {vdir}/bin/python -r requirements.txt", flush=True)
    return vpy, ".venv/"


def ensure_kernel(root: Path, explicit_python: str | None, *, auto_venv: bool = True) -> str:
    """Write this project's `python3` kernelspec (found first by the project's
    server through JUPYTER_PATH) and return a one-line description of the env."""
    pdir = DATA / "projects" / _slug(root)
    py, why = _find_python(root, explicit_python)
    if py is None and auto_venv and not explicit_python:
        created = _auto_create_project_venv(root)
        if created is not None:
            py, why = created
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
    src_dir = str(root / "src") if (root / "src").is_dir() else ""
    pythonpath = os.pathsep.join(p for p in (str(root), src_dir, os.environ.get("PYTHONPATH", "")) if p)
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
    prefix = "" if label.startswith(("/", "conda env ")) else f"{root.name}/"
    return f"{prefix}{label} (Python {ver})"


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


def _save_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(data))
    tmp.replace(path)


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _port_available(port: int) -> bool:
    with socket.socket() as s:
        try:
            s.bind(("127.0.0.1", port))
            return True
        except OSError:
            return False


def _is_ssh() -> bool:
    return bool(os.environ.get("SSH_CONNECTION") or os.environ.get("SSH_CLIENT"))


def _ssh_preferred_port(root: Path) -> int:
    h = int(hashlib.sha1(str(root).encode()).hexdigest()[:6], 16)
    return 18800 + (h % 1000)


def _ssh_tunnel_hint(port: int) -> str:
    user = os.environ.get("USER") or os.environ.get("LOGNAME") or "user"
    conn = (os.environ.get("SSH_CONNECTION") or "").split()
    host = conn[2] if len(conn) >= 3 else (socket.gethostname() or "remote-host")
    return f"  ssh -N -L {port}:127.0.0.1:{port} {user}@{host}"


def _start_server(root: Path, port: int | None = None) -> dict:
    if port is not None and (port <= 0 or port > 65535):
        sys.exit(f"cm: invalid port {port}")
    if port is not None and not _port_available(port):
        sys.exit(f"cm: port {port} is already in use")
    reg = _registry(root)
    log = STATE / "logs" / f"{_slug(root)}.log"
    # private: Jupyter logs its URL with the access token
    log.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(log.parent, 0o700)
    reg.parent.mkdir(parents=True, exist_ok=True)
    if log.exists() and log.stat().st_size > 5_000_000:
        log.replace(log.with_suffix(".log.1"))
    for old in (log.with_suffix(".log.1"),):
        if old.exists():
            os.chmod(old, 0o600)
    env = dict(os.environ)
    pdir = DATA / "projects" / _slug(root)
    env["JUPYTER_PATH"] = os.pathsep.join(p for p in (str(pdir), env.get("JUPYTER_PATH", "")) if p)
    env["CELLMATE_ROOT"] = str(root)
    attempts = 1 if port is not None else 3
    ssh_port = _ssh_preferred_port(root) if (port is None and _is_ssh()) else None
    for attempt in range(attempts):
        if port is not None:
            chosen_port = port
        elif attempt == 0 and ssh_port is not None and _port_available(ssh_port):
            chosen_port = ssh_port
        else:
            chosen_port = _free_port()
        token = secrets.token_hex(24)
        cmd = [sys.executable, "-m", "jupyterlab", "--no-browser",
               "--ServerApp.ip=127.0.0.1", f"--ServerApp.port={chosen_port}", "--ServerApp.port_retries=0",
               f"--ServerApp.root_dir={root}", f"--IdentityProvider.token={token}",
               # stop when idle: only once no kernels are left (open notebooks keep it up)
               "--ServerApp.shutdown_no_activity_timeout=3600",
               # kernels of notebooks closed for a day are shut down (open ones never are)
               "--MappingKernelManager.cull_idle_timeout=86400",
               "--MappingKernelManager.cull_interval=600",
               "--MappingKernelManager.cull_connected=False",
               "--LabApp.check_for_updates_class=jupyterlab.NeverCheckForUpdate"]
        fd = os.open(log, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "a") as lf:
            lf.write(f"\n--- {dt.datetime.now().isoformat(timespec='seconds')} cm start {root}\n")
            lf.flush()
            proc = subprocess.Popen(cmd, cwd=root, env=env, stdin=subprocess.DEVNULL, stdout=lf,
                                    stderr=subprocess.STDOUT, start_new_session=True)
        info = {"pid": proc.pid, "port": chosen_port, "token": token, "root": str(root), "log": str(log)}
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


def server_for(root: Path, port: int | None = None) -> dict:
    info = _load(_registry(root))
    if info and _alive(info):
        if port is not None and info.get("port") != port:
            print(f"cm: reusing running server on port {info['port']} "
                  f"(run 'cm --stop' first to restart on port {port})", file=sys.stderr)
        return info
    return _start_server(root, port=port)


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
    if str(path) not in paths:
        paths.append(str(path))
    _save_json(created, paths)


def _mark_opening(path: Path) -> None:
    opening = STATE / "opening.json"
    now = time.time()
    entries = {k: v for k, v in (_load(opening) or {}).items() if isinstance(v, (int, float)) and now - v < 30}
    entries[str(path)] = now
    _save_json(opening, entries)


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
    now = time.time()
    opening = {k: v for k, v in (_load(STATE / "opening.json") or {}).items()
               if isinstance(v, (int, float)) and now - v < 20}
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
        if str(p) in opening:
            left.append(str(p))
            continue  # browser tab is still booting JupyterLab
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
    _save_json(created, left)


def _dated_name(where: Path) -> Path:
    base = dt.date.today().isoformat()
    p, i = where / f"{base}.ipynb", 2
    while p.exists():
        p, i = where / f"{base}-{i}.ipynb", i + 1
    return p


def _open(info: dict, rel: str, full_path: Path | None = None) -> str:
    """Open the notebook in the project's JupyterLab window if one is open, else
    in a new browser tab. Returns how it was opened."""
    try:
        r = _request(info, "/cellmate/open", "POST", {"path": rel})
        if r and r.get("opened"):
            return "opened in your JupyterLab window"
    except (OSError, urllib.error.URLError, ValueError):
        pass
    if full_path is not None:
        _mark_opening(full_path)
    url = (f"http://127.0.0.1:{info['port']}/lab/tree/{urllib.parse.quote(rel)}"
           f"?token={info['token']}")
    webbrowser.open(url, new=2)  # an http URL: a file:// redirect page can go to a file manager
    return "opened in your browser"


# ------------------------------------------------------------------ admin --

_SKIP_SCAN_DIRS = {".git", ".venv", "venv", "env", "node_modules", "__pycache__",
                   ".ipynb_checkpoints", ".pytest_cache", "dist", "build", "target"}


def _join_src(x) -> str:
    return "".join(x) if isinstance(x, list) else (x or "")


def _age(mtime: float) -> str:
    sec = max(0, int(time.time() - mtime))
    if sec < 60:
        return "just now"
    if sec < 3600:
        return f"{sec // 60}m ago"
    if sec < 86400:
        return f"{sec // 3600}h ago"
    if sec < 14 * 86400:
        return f"{sec // 86400}d ago"
    return dt.date.fromtimestamp(mtime).isoformat()


def _iter_project_notebooks(root: Path) -> list[tuple[float, Path]]:
    found = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in _SKIP_SCAN_DIRS and not d.startswith(".venv")]
        for fn in filenames:
            if fn.endswith(".ipynb"):
                p = Path(dirpath) / fn
                try:
                    found.append((p.stat().st_mtime, p))
                except OSError:
                    continue
    found.sort(key=lambda t: t[0], reverse=True)
    return found


def _list_notebooks(root: Path, cwd: Path):
    nbs = _iter_project_notebooks(root)
    if not nbs:
        print(f"cm: no notebooks in {root}")
        return
    info = _load(_registry(root))
    open_rels = _open_sessions(info) if info and _alive(info) else set()
    for mtime, p in nbs:
        rel_root = p.relative_to(root).as_posix()
        shown = os.path.relpath(p, cwd)
        mark = "●" if rel_root in open_rels else " "
        summary, count = "", 0
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
            cells = data.get("cells") or []
            count = len(cells)
            for c in cells:
                src = _join_src(c.get("source")).strip()
                if not src:
                    continue
                role = ((c.get("metadata") or {}).get("cellmate") or {}).get("role")
                if c.get("cell_type") == "markdown" or role == "prompt":
                    summary = src.splitlines()[0].lstrip("# ").strip()[:72]
                    break
            if not summary and cells:
                first = _join_src(cells[0].get("source")).strip()
                summary = first.splitlines()[0][:64] if first else ""
        except (OSError, ValueError):
            pass
        tail = f" — {summary}" if summary else ""
        print(f"{mark} {shown}  ({_age(mtime)}, {count} cell{'s' if count != 1 else ''}){tail}")


def _search_project(root: Path, cwd: Path, query: str):
    needle = query.strip().lower()
    if not needle:
        print("cm: empty search query")
        return
    total_hits = 0
    for notes_rel in ("RESEARCH.md", ".cellmate/notes.md"):
        np = root / notes_rel
        if np.is_file():
            try:
                lines = np.read_text(encoding="utf-8").splitlines()
            except OSError:
                lines = []
            hits = [(i, ln.strip()) for i, ln in enumerate(lines, 1) if needle in ln.lower()]
            if hits:
                total_hits += len(hits)
                print(os.path.relpath(np, cwd))
                for lineno, text in hits[:8]:
                    print(f"  line {lineno}: {text[:120]}")
    from .server import memory

    mem_hits = []
    for f in memory.findings(str(root)):
        if needle in f.get("note", "").lower():
            where = f" ({f['notebook']})" if f.get("notebook") else ""
            flag = f" [{f['status']}]" if f.get("status", "current") != "current" else ""
            mem_hits.append(f"  [finding · {f.get('kind', 'result')}{flag}] {f['note'][:120]}{where}")
    for r in memory.runs(str(root)):
        if needle in json.dumps(r, ensure_ascii=False).lower():
            metrics = ", ".join(f"{k}={v}" for k, v in list((r.get("metrics") or {}).items())[:4])
            where = f" ({r['notebook']})" if r.get("notebook") else ""
            mem_hits.append(f"  [run] {r.get('name', '')}: {metrics}{where}")
    if mem_hits:
        total_hits += len(mem_hits)
        print(".cellmate/ (findings and runs)")
        for h in mem_hits[:12]:
            print(h)
    for _, p in _iter_project_notebooks(root):
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        nb_hits = []
        for idx, c in enumerate(data.get("cells") or [], 1):
            role = ((c.get("metadata") or {}).get("cellmate") or {}).get("role")
            kind = "request" if role == "prompt" else ("note" if role == "agent" and c.get("cell_type") == "markdown"
                                                       else c.get("cell_type", "code"))
            src = _join_src(c.get("source"))
            for ln in src.splitlines():
                if needle in ln.lower():
                    nb_hits.append(f"  [{idx} · {kind}] {ln.strip()[:120]}")
                    break
            for o in c.get("outputs") or []:
                otext = _join_src(o.get("text"))
                if not otext and isinstance(o.get("data"), dict):
                    otext = _join_src(o["data"].get("text/plain"))
                if otext and needle in otext.lower():
                    match_ln = next((ln.strip() for ln in otext.splitlines() if needle in ln.lower()), "")
                    if match_ln:
                        nb_hits.append(f"  [{idx} · output] {match_ln[:120]}")
                        break
        if nb_hits:
            total_hits += len(nb_hits)
            print(os.path.relpath(p, cwd))
            for h in nb_hits[:10]:
                print(h)
    if not total_hits:
        print(f"cm: nothing matched {query!r} in {root}")


def _resolve_nb_arg(raw: str, cwd: Path) -> Path:
    p = Path(raw).expanduser()
    if p.suffix != ".ipynb":
        p = p.with_name(p.name + ".ipynb")
    return (p if p.is_absolute() else cwd / p).resolve()


def _check_notebooks(root: Path, cwd: Path, target: str | None):
    from .server import doctor

    if target and target != "__ALL__":
        p = _resolve_nb_arg(target, cwd)
        if not p.is_file():
            sys.exit(f"cm: notebook not found: {target}")
        targets = [p]
    else:
        targets = [p for _, p in _iter_project_notebooks(root)]
    if not targets:
        print(f"cm: no notebooks in {root}")
        return
    had_errors = False
    for p in targets:
        rep = doctor.audit_notebook_file(p)
        shown = os.path.relpath(p, cwd)
        mark = "✓" if rep["clean"] else ("✗" if any(i["severity"] == "error" for i in rep["issues"]) else "!")
        print(f"{mark} {shown} — {rep['summary']}")
        for item in rep["issues"]:
            if item["severity"] == "error":
                had_errors = True
            print(f"  [{item['severity']}] {item['message']}")
    if had_errors:
        sys.exit(1)


def _export_cli(cwd: Path, fmt: str, nb_arg: str, out_arg: str | None):
    from .server import export as nb_export

    nb_path = _resolve_nb_arg(nb_arg, cwd)
    if not nb_path.is_file():
        sys.exit(f"cm: notebook not found: {nb_arg}")
    out_path = Path(out_arg).expanduser().resolve() if out_arg else None
    res = nb_export.export_notebook_file(nb_path, fmt, out_path)
    shown = os.path.relpath(res["path"], cwd)
    extra = f" ({res['figures']} figure{'s' if res['figures'] != 1 else ''})" if "figures" in res else ""
    print(f"→ exported {shown}{extra}")


def _fork_cli(root: Path, cwd: Path, src_arg: str, new_name: str | None, up_to: int | None) -> Path:
    src_path = _resolve_nb_arg(src_arg, cwd)
    if not src_path.is_file():
        sys.exit(f"cm: source notebook not found: {src_arg}")
    data = json.loads(src_path.read_text(encoding="utf-8"))
    cells = list(data.get("cells") or [])
    if up_to is not None:
        if up_to < 1:
            sys.exit("cm: --up-to must be >= 1")
        cells = cells[:up_to]
    if new_name:
        dest = _resolve_nb_arg(new_name, cwd)
    else:
        base = f"{src_path.stem}-fork"
        dest = src_path.with_name(f"{base}.ipynb")
        n = 2
        while dest.exists():
            dest = src_path.with_name(f"{base}-{n}.ipynb")
            n += 1
    try:
        dest.relative_to(root)
    except ValueError:
        sys.exit(f"cm: {dest} is outside this project ({root})")
    if dest.exists():
        sys.exit(f"cm: {dest} already exists")
    meta_copy = json.loads(json.dumps(data.get("metadata") or {}))
    cm_meta = dict(meta_copy.get("cellmate") or {})
    cm_meta.pop("sessions", None)
    try:
        src_rel = src_path.relative_to(root).as_posix()
    except ValueError:
        src_rel = str(src_path)
    cm_meta["forked_from"] = {
        "path": src_rel,
        "up_to": up_to,
        "at": dt.datetime.now().isoformat(timespec="seconds"),
    }
    meta_copy["cellmate"] = cm_meta
    forked = {
        "cells": cells,
        "metadata": meta_copy,
        "nbformat": data.get("nbformat", 4),
        "nbformat_minor": data.get("nbformat_minor", 5),
    }
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(forked, indent=1) + "\n", encoding="utf-8")
    return dest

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


def _logs(root: Path, lines: int = 60):
    log = STATE / "logs" / f"{_slug(root)}.log"
    if not log.exists():
        print(f"cm: no server log yet for {root} ({log})")
        return
    tail = log.read_text(errors="replace").splitlines()[-lines:]
    print(f"--- {log} (last {len(tail)} lines) ---")
    if tail:
        print("\n".join(tail))


def _usage_cli():
    import asyncio
    from .server import catalog

    shown = False
    if shutil.which("agy"):
        q = asyncio.run(catalog.agy_quota(timeout=20))
        if q and q.get("groups"):
            shown = True
            print("Antigravity quota:")
            for g in q["groups"]:
                parts = []
                fh = g.get("five_hour")
                wk = g.get("weekly")
                if fh:
                    rst = f" (resets {fh['reset_time']})" if fh.get("reset_time") else ""
                    parts.append(f"5h: {round(fh['used'] * 100)}% used / {round(fh['remaining'] * 100)}% left{rst}")
                if wk:
                    rst = f" (resets {wk['reset_time']})" if wk.get("reset_time") else ""
                    parts.append(f"weekly: {round(wk['used'] * 100)}% used / {round(wk['remaining'] * 100)}% left{rst}")
                print(f"  {g['name']}: " + " · ".join(parts))
    if not shown:
        print("cm: no Antigravity quota reported (ensure `agy` is on PATH and logged in; "
              "Claude Code usage appears in the JupyterLab status bar after a Claude turn)")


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
    ap.add_argument("--no-venv", action="store_true",
                    help="don't auto-create .venv when no project env exists; use cellmate's shared fallback")
    ap.add_argument("--port", type=int, help="port for the JupyterLab server (useful for SSH forwarding)")
    ap.add_argument("--no-open", action="store_true", help="don't open a browser; print the URL")
    ap.add_argument("-l", "--list", action="store_true", help="list notebooks in this project")
    ap.add_argument("-s", "--search", metavar="QUERY", help="search across project notebooks and research notes")
    ap.add_argument("--check", nargs="?", const="__ALL__", metavar="NOTEBOOK",
                    help="check notebook(s) for hidden-state and reproducibility issues")
    ap.add_argument("--export", choices=["md", "py"], metavar="md|py",
                    help="export NOTEBOOK (given as positional name) to a clean Markdown report or .py script")
    ap.add_argument("-o", "--output", metavar="PATH", help="output file path for --export")
    ap.add_argument("--fork", metavar="SOURCE", help="fork SOURCE.ipynb into a new notebook (optional NAME)")
    ap.add_argument("--up-to", type=int, metavar="N", help="with --fork: keep only the first N cells")
    ap.add_argument("--status", action="store_true", help="list running notebook servers")
    ap.add_argument("--usage", action="store_true", help="show Antigravity subscription quota usage")
    ap.add_argument("--logs", action="store_true", help="print recent server log output for this project")
    ap.add_argument("--stop", nargs="?", const="here", metavar="all",
                    help="stop this project's server (or `all`)")
    from . import __version__
    ap.add_argument("--version", action="version", version=f"cm (cellmate) {__version__}")
    a = ap.parse_args(argv)
    if os.name == "nt":
        sys.exit("cm: Windows isn't supported yet. It works in WSL (Windows Subsystem for Linux).")

    _migrate_name()
    _migrate_v2()
    cwd = Path.cwd().resolve()
    root = _project_root(cwd).resolve()
    if a.usage:
        return _usage_cli()
    if a.check is not None:
        return _check_notebooks(root, cwd, a.name if (a.check == "__ALL__" and a.name) else a.check)
    if a.export:
        if not a.name:
            sys.exit("cm: --export requires a notebook name (e.g. `cm --export md eda`)")
        return _export_cli(cwd, a.export, a.name, a.output)
    if a.list:
        return _list_notebooks(root, cwd)
    if a.search is not None:
        return _search_project(root, cwd, a.search)
    if a.status:
        return _status()
    if a.logs:
        return _logs(root)
    if a.stop:
        return _stop(None if a.stop == "all" else root)

    if _too_broad(root):
        sys.exit(f"cm: {root} is too broad to be a project (cellmate watches the whole project folder). "
                 "Make a folder for the project, or cd into one, and run cm there.")
    if not os.access(cwd, os.W_OK) or not os.access(root, os.W_OK):
        sys.exit(f"cm: can't write to {cwd if not os.access(cwd, os.W_OK) else root}: "
                 "cellmate keeps the notebook and its project memory there.")
    with _ProjectLock(root):
        _open_notebook(a, root, cwd)


def _open_notebook(a, root: Path, cwd: Path):
    if a.fork:
        nb = _fork_cli(root, cwd, a.fork, a.name, a.up_to)
        cleanup_untouched(keep=nb)
    elif a.name:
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

    env_desc = ensure_kernel(root, a.python, auto_venv=not a.no_venv)
    info = server_for(root, port=a.port)
    if not nb.exists():
        nb.parent.mkdir(parents=True, exist_ok=True)
        _new_notebook(nb, track=not a.name)  # named ones are the user's: never auto-deleted
    rel = nb.relative_to(root).as_posix()
    url = f"http://127.0.0.1:{info['port']}/lab?token={info['token']}"
    ssh = _is_ssh()
    if a.no_open:
        how = ""
    elif ssh:
        how = " · remote SSH session"
    else:
        how = " · " + _open(info, rel, nb)
    shown = os.path.relpath(nb, cwd)
    extra = f"\n{_ssh_tunnel_hint(info['port'])}" if ssh else ""
    print(f"→ {shown} · {env_desc}{how}\n  {url}{extra}")
    if not shutil.which("claude") and not shutil.which("agy"):
        print("cm: no agent CLI found. Install Claude Code (`claude`) or Antigravity (`agy`) and sign "
              "in, then reload the page: see the README's Install section.", file=sys.stderr)


if __name__ == "__main__":
    main()
