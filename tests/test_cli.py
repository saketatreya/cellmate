"""The `cm` launcher on throwaway projects (starts real servers, no browser)."""
import importlib
import json
import subprocess
import time
from datetime import date
from pathlib import Path

import pytest


@pytest.fixture
def cli(tmp_path, monkeypatch, request):
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "data"))
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    from cellmate import cli
    importlib.reload(cli)
    # tmp is often a different filesystem from uv's cache, where uv copies instead of
    # linking: a fresh .venv costs ~150 MB even with only ipykernel. Only tests marked
    # auto_venv build one; the rest get cellmate's shared fallback env as before.
    monkeypatch.setattr(cli, "VENV_SEED", ("ipykernel",))
    if "auto_venv" not in request.keywords:
        monkeypatch.setattr(cli, "_auto_create_project_venv", lambda root: None)
    yield cli
    cli._stop(None)
    time.sleep(0.3)


def write_source(nb: Path, src: str):
    j = json.loads(nb.read_text())
    j["cells"][0]["source"] = src
    nb.write_text(json.dumps(j))


def test_new_dated_notebooks_and_cleanup(cli, tmp_path, monkeypatch, capsys):
    proj = tmp_path / "proj"
    (proj / "nb").mkdir(parents=True)
    monkeypatch.chdir(proj / "nb")
    monkeypatch.delenv("VIRTUAL_ENV", raising=False)
    monkeypatch.delenv("CONDA_PREFIX", raising=False)
    today = date.today().isoformat()

    cli.main(["--no-open"])
    first = proj / "nb" / f"{today}.ipynb"
    assert first.exists()
    out = capsys.readouterr().out
    assert out.startswith(f"→ {today}.ipynb") and "/lab?token=" in out
    nb = json.loads(first.read_text())
    assert nb["metadata"]["kernelspec"]["name"] == "python3"  # portable

    cli.main(["--no-open"])  # the untouched one is replaced, not piled up
    assert sorted(p.name for p in (proj / "nb").glob("*.ipynb")) == [f"{today}.ipynb"]

    write_source(first, "x = 1")
    cli.main(["--no-open"])
    assert (proj / "nb" / f"{today}-2.ipynb").exists() and first.exists()

    cli.main(["analysis", "--no-open"])  # named notebooks are never cleaned up
    cli.main(["--no-open"])
    assert (proj / "nb" / "analysis.ipynb").exists()

    servers = list((tmp_path / "state" / "cellmate" / "servers").glob("*.json"))
    assert len(servers) == 1  # one server per project, reused


def test_project_venv_without_ipykernel_gets_an_overlay(cli, tmp_path, monkeypatch):
    proj = tmp_path / "proj"
    proj.mkdir()
    subprocess.run(["git", "init", "-q", str(proj)], check=True)
    subprocess.run(["uv", "venv", "-q", str(proj / ".venv")], check=True)
    (proj / "mypkg").mkdir()
    (proj / "mypkg" / "__init__.py").write_text("ANSWER = 42\n")
    monkeypatch.chdir(proj)
    desc = cli.ensure_kernel(proj, None)
    assert desc.startswith("proj/.venv (Python")
    spec = json.loads(next((tmp_path / "data").rglob("kernels/python3/kernel.json")).read_text())
    kpy = spec["argv"][0]
    assert "overlay" in kpy
    r = subprocess.run([kpy, "-c", "import ipykernel, sys, mypkg; print(sys.prefix, mypkg.ANSWER)"],
                       capture_output=True, text=True, env={"PYTHONPATH": spec["env"]["PYTHONPATH"]})
    assert r.returncode == 0, r.stderr
    assert r.stdout.split()[-1] == "42"


def test_explicit_python_conda_base_opening_grace_and_cli_flags(cli, tmp_path, monkeypatch, capsys):
    proj = tmp_path / "proj2"
    proj.mkdir()
    monkeypatch.chdir(proj)

    # 1) Active Conda base environment detection when no project .venv exists
    fake_conda = tmp_path / "miniconda3"
    (fake_conda / "bin").mkdir(parents=True)
    (fake_conda / "bin" / "python").symlink_to(cli.HOME_ENV_PY)
    monkeypatch.setenv("CONDA_PREFIX", str(fake_conda))
    monkeypatch.setenv("CONDA_DEFAULT_ENV", "base")
    monkeypatch.delenv("VIRTUAL_ENV", raising=False)
    py, why = cli._find_python(proj, None)
    assert py == fake_conda / "bin" / "python" and why == "conda env base"
    desc = cli.ensure_kernel(proj, None)
    assert desc.startswith("conda env base (Python")
    monkeypatch.delenv("CONDA_PREFIX")
    monkeypatch.delenv("CONDA_DEFAULT_ENV")

    # 2) Relative --python path keeps venv symlink intact and formats a clean label
    ext_env = tmp_path / "custom-ml-env"
    subprocess.run(["uv", "venv", "-q", str(ext_env)], check=True)
    py_rel, why_rel = cli._find_python(proj, "../custom-ml-env")
    assert py_rel == ext_env / "bin" / "python"
    assert py_rel.is_symlink()  # symlink was not dereferenced
    assert "custom-ml-env" in why_rel and "--python" not in why_rel

    # 3) Explicit --port, --status, and --logs
    port = cli._free_port()
    cli.main(["pinned", "--port", str(port), "--no-open"])
    out = capsys.readouterr().out
    assert f":{port}/lab?token=" in out

    cli.main(["--status"])
    status_out = capsys.readouterr().out
    assert str(proj) in status_out and f":{port}/lab?token=" in status_out

    cli.main(["--logs"])
    logs_out = capsys.readouterr().out
    assert "cm start" in logs_out

    # 4) A notebook marked as opening in a browser tab is spared by cleanup_untouched
    dated = cli._dated_name(proj)
    cli._new_notebook(dated, track=True)
    cli._mark_opening(dated)
    cli.cleanup_untouched()
    assert dated.exists()

    # 5) cm --list and cm --search across notebooks and project research notes
    write_source(proj / "pinned.ipynb", "learning_rate = 3e-4\n# cosine warmup ablation")
    (proj / ".cellmate").mkdir(exist_ok=True)
    (proj / ".cellmate" / "notes.md").write_text("- Ruled out weight_decay=0.5 due to underfitting\n")

    cli.main(["--list"])
    list_out = capsys.readouterr().out
    assert "pinned.ipynb" in list_out and "learning_rate = 3e-4" in list_out

    cli.main(["--search", "cosine warmup"])
    search_nb = capsys.readouterr().out
    assert "pinned.ipynb" in search_nb and "cosine warmup" in search_nb

    cli.main(["--search", "underfitting"])
    search_notes = capsys.readouterr().out
    assert "notes.md" in search_notes and "weight_decay=0.5" in search_notes

    from cellmate.server import memory
    memory.add_finding(str(proj), note="Label smoothing 0.1 fixes overconfidence", kind="result", notebook="pinned.ipynb")
    memory.add_run(str(proj), name="smooth-0.1", metrics={"ece": 0.031}, config={"label_smoothing": 0.1})
    cli.main(["--search", "smooth"])
    search_mem = capsys.readouterr().out
    assert "[finding · result] Label smoothing 0.1 fixes overconfidence (pinned.ipynb)" in search_mem
    assert "[run] smooth-0.1: ece=0.031" in search_mem

    # 6) Automatic SSH / remote GPU ergonomics (deterministic port, no browser open, tunnel hint)
    cli._stop(proj)
    monkeypatch.setenv("SSH_CONNECTION", "10.0.0.2 51234 192.168.1.50 22")
    monkeypatch.setenv("USER", "researcher")
    expected_ssh_port = cli._ssh_preferred_port(proj)
    cli.main(["remote-gpu"])
    ssh_out = capsys.readouterr().out
    assert "remote SSH session" in ssh_out
    assert f"ssh -N -L {expected_ssh_port}:127.0.0.1:{expected_ssh_port} researcher@192.168.1.50" in ssh_out

    # 7) cm --check, cm --export (md & py), and cm --fork --up-to
    cli.main(["--check", "pinned"])
    check_out = capsys.readouterr().out
    assert "✓ pinned.ipynb" in check_out

    cli.main(["--export", "md", "pinned"])
    cli.main(["--export", "py", "pinned"])
    export_out = capsys.readouterr().out
    assert "pinned-report.md" in export_out and "pinned.py" in export_out
    assert (proj / "pinned-report.md").is_file() and (proj / "pinned.py").is_file()

    cli.main(["--fork", "pinned", "pinned-branch", "--up-to", "1", "--no-open"])
    fork_nb = json.loads((proj / "pinned-branch.ipynb").read_text())
    assert len(fork_nb["cells"]) == 1
    assert fork_nb["metadata"]["cellmate"]["forked_from"]["path"] == "pinned.ipynb"

    write_source(proj / "pinned-branch.ipynb", "z = missing_var + 1")
    with pytest.raises(SystemExit) as exc:
        cli.main(["--check", "pinned-branch"])
    assert exc.value.code == 1

    # 8) cm --usage prints Antigravity quota & agent status
    import os
    fakes = Path(__file__).parent / "fakes"
    monkeypatch.setenv("PATH", f"{fakes}{os.pathsep}{os.environ['PATH']}")
    cli.main(["--usage"])
    usage_out = capsys.readouterr().out
    assert "Antigravity quota:" in usage_out
    assert "Gemini Models" in usage_out and "56% used" in usage_out
    assert "Claude and GPT models" in usage_out


@pytest.mark.auto_venv
def test_no_venv_flag_and_home_guard(cli, tmp_path, monkeypatch):
    scratch = tmp_path / "scratch-no-venv"
    scratch.mkdir()
    monkeypatch.chdir(scratch)
    monkeypatch.delenv("VIRTUAL_ENV", raising=False)
    monkeypatch.delenv("CONDA_PREFIX", raising=False)

    desc = cli.ensure_kernel(scratch, None, auto_venv=False)
    assert not (scratch / ".venv").exists()
    assert "no venv in scratch-no-venv" in desc

    # Home directory safety guard never creates ~/.venv
    fake_home = tmp_path / "fake-home"
    fake_home.mkdir()
    monkeypatch.setenv("HOME", str(fake_home))
    assert cli._auto_create_project_venv(fake_home) is None
    assert not (fake_home / ".venv").exists()

    # Auto-venv creation works and links ipykernel into scratch/.venv
    desc2 = cli.ensure_kernel(scratch, None, auto_venv=True)
    assert (scratch / ".venv" / "bin" / "python").exists()
    assert "scratch-no-venv/.venv" in desc2
    assert (scratch / ".venv" / ".gitignore").is_file()  # uv's, so git status stays clean
