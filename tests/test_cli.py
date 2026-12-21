"""The `cnb` launcher on throwaway projects (starts real servers, no browser)."""
import importlib
import json
import subprocess
import time
from datetime import date
from pathlib import Path

import pytest


@pytest.fixture
def cli(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "data"))
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    from claude_cell import cli
    importlib.reload(cli)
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

    servers = list((tmp_path / "state" / "claude-cell" / "servers").glob("*.json"))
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
