"""Runs the Node unit test suite for the JupyterLab extension's pure TS modules."""
from pathlib import Path
import shutil
import subprocess

import pytest

LABEXT = Path(__file__).resolve().parent.parent / "labextension"


@pytest.mark.skipif(shutil.which("node") is None, reason="node not on PATH")
def test_frontend_unit_suite():
    r = subprocess.run(["node", "--test", "test/unit.test.mjs"], cwd=LABEXT, capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + "\n" + r.stderr
