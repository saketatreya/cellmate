"""Renaming a notebook keeps its checkpoints, runs and findings with it."""
import json

from cellmate.server import memory, state


def test_checkpoints_follow_a_rename_and_are_copied_on_save_as(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    root = str(tmp_path / "proj")
    nb = {"cells": [{"cell_type": "code", "id": "a", "source": "x = 1", "metadata": {}, "outputs": []}],
          "metadata": {}, "nbformat": 4, "nbformat_minor": 5}
    state.save_checkpoint(root, "old.ipynb", nb, label="before", kind="manual")
    assert state.list_checkpoints(root, "old.ipynb")
    assert state.move_checkpoints(root, "old.ipynb", "new.ipynb")
    assert not state.list_checkpoints(root, "old.ipynb") and state.list_checkpoints(root, "new.ipynb")
    assert state.move_checkpoints(root, "new.ipynb", "copy.ipynb", keep_old=True)
    assert state.list_checkpoints(root, "new.ipynb") and state.list_checkpoints(root, "copy.ipynb")
    # never clobbers checkpoints a notebook already has at the new name
    assert not state.move_checkpoints(root, "new.ipynb", "copy.ipynb")


def test_runs_and_findings_follow_a_rename(tmp_path):
    root = str(tmp_path)
    (tmp_path / ".cellmate").mkdir()
    (tmp_path / memory.RUNS).write_text(json.dumps({"id": "r1", "name": "base", "notebook": "a.ipynb"}) + "\n")
    (tmp_path / memory.FINDINGS).write_text(
        json.dumps({"id": "f1", "note": "lr matters", "notebook": "a.ipynb"}) + "\n"
        + json.dumps({"id": "f2", "note": "other", "notebook": "b.ipynb"}) + "\n")
    assert memory.rename_notebook(root, "a.ipynb", "sub/a2.ipynb")
    assert [r["notebook"] for r in memory.runs(root)] == ["sub/a2.ipynb"]
    assert sorted(f["notebook"] for f in memory.findings(root)) == ["b.ipynb", "sub/a2.ipynb"]
