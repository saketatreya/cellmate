"""Project memory (server/memory.py): runs, findings, the agent's digest, search."""
import json

import pytest

from cellmate.server import memory, outputs as out


def test_runs_are_flattened_and_ranked_by_metric_direction(tmp_path):
    root = str(tmp_path)
    memory.add_run(root, name="a", metrics={"val_acc": 0.80, "val_loss": 0.50}, config={"opt": {"lr": 0.1}})
    memory.add_run(root, name="b", metrics={"val_acc": 0.90, "val_loss": 0.70}, config={"opt": {"lr": 0.01}})
    rs = memory.runs(root)
    assert rs[0]["config"] == {"opt.lr": 0.1}
    assert [r["name"] for r in memory.best_runs(rs, "val_acc")] == ["b", "a"]
    assert [r["name"] for r in memory.best_runs(rs, "val_loss")] == ["a", "b"]  # lower is better
    assert memory.delete_run(root, rs[0]["id"]) and len(memory.runs(root)) == 1


def test_findings_status_bullets_and_digest(tmp_path):
    root = str(tmp_path)
    f = memory.add_finding(root, note="Warmup stabilises training", notebook="t.ipynb",
                           evidence=[{"cell_id": "c1", "count": 4, "hash": "x"}])
    memory.add_finding(root, note="Dropout 0.5 hurts", kind="ruled_out")
    memory.add_run(root, name="base", metrics={"acc": 0.7})
    assert memory.finding_bullet(f).startswith("- Warmup stabilises training (evidence: t.ipynb [4])")
    assert memory.set_finding_status(root, {f["id"]: "changed"})
    assert not memory.set_finding_status(root, {f["id"]: "changed"})  # no change, no rewrite
    d = memory.digest(root)
    assert "Results:\n- Warmup stabilises training (t.ipynb) [evidence has changed since" in d
    assert "Ruled out:\n- Dropout 0.5 hurts" in d
    assert "Best runs by acc (highest first): base = 0.7" in d


def test_search_spans_notebooks_runs_findings_and_notes(tmp_path):
    root = str(tmp_path)
    nb = {"cells": [
        {"cell_type": "markdown", "id": "p1", "source": "Try the cosine schedule",
         "metadata": {"cellmate": {"role": "prompt"}}},
        {"cell_type": "code", "id": "c2", "source": "sched = cosine(opt)", "metadata": {},
         "outputs": [{"output_type": "stream", "text": "cosine warmup ok\n"}]},
        {"cell_type": "markdown", "id": "u3", "source": "cosine undone", "metadata": {"cellmate": {"status": "undone"}}},
    ], "metadata": {}, "nbformat": 4, "nbformat_minor": 5}
    (tmp_path / "exp.ipynb").write_text(json.dumps(nb))
    (tmp_path / ".cellmate").mkdir()
    (tmp_path / ".cellmate" / "notes.md").write_text("# Notes\n\n- cosine beats step decay\n")
    memory.add_run(root, name="cosine run", metrics={"acc": 0.9})
    hits = memory.search(root, "cosine")
    kinds = {h["kind"] for h in hits}
    assert {"request", "code", "output", "notes", "run"} <= kinds
    assert not any("undone" in h["text"] for h in hits)
    assert memory.search(root, "cosine step") and not memory.search(root, "cosine nothing-like-this")


def test_long_notes_keep_head_and_tail_and_point_to_the_file():
    text = "# Project\nWhat this is.\n" + "".join(f"- old entry {i}\n" for i in range(400)) + "- newest entry\n"
    ex = out.notes_excerpt(text, ".cellmate/notes.md")
    assert ex.startswith("# Project") and ex.rstrip().endswith("- newest entry")
    assert "older notes omitted here. The full notes are in .cellmate/notes.md" in ex
    assert len(ex) < 4400


def test_hand_merged_files_are_read_tolerantly(tmp_path):
    d = tmp_path / ".cellmate"
    d.mkdir()
    (d / "findings.jsonl").write_bytes(
        b'<<<<<<< HEAD\n{"id":"a","kind":"result"}\n{"id":"b","note":"caf\xe9 wins","at":null,"status":[]}\n'
        b'{"id":"c","note":"other","evidence":[1]}\n')
    (d / "runs.jsonl").write_bytes(b'{"metrics":{"loss":1}}\n{"id":"r","name":"caf\xe9","metrics":3}\n')
    (tmp_path / "RESEARCH.md").write_bytes(b"caf\xe9 notes")
    assert [f["id"] for f in memory.findings(str(tmp_path))] == ["b", "c"]
    text = memory.digest(str(tmp_path))
    assert "café wins" in text and "? = 1" in text
    assert all(memory.finding_bullet(f) for f in memory.findings(str(tmp_path)))
    assert memory.search(str(tmp_path), "café")

    # rewriting keeps the lines it doesn't change, including ones it can't parse
    assert memory.set_finding_status(str(tmp_path), {"c": "gone"})
    assert memory.delete_finding(str(tmp_path), "b")
    kept = (d / "findings.jsonl").read_text(encoding="utf-8")
    assert "<<<<<<< HEAD" in kept and '{"id":"a","kind":"result"}' in kept
    assert '"gone"' in kept and "wins" not in kept


@pytest.mark.parametrize("metric", [
    "val_loss", "loss", "test_error", "wer", "fid_score", "latency_ms", "epoch_time", "train_time_s",
    "eval_rmse", "valLoss", "logloss", "MSELoss", "CER", "perplexity",
])
def test_lower_is_better(metric):
    assert memory.lower_is_better(metric)


@pytest.mark.parametrize("metric", [
    "cancer_auc", "confidence", "accuracy", "f1", "fidelity", "timestamp", "answer_rate", "mAP",
])
def test_higher_is_better(metric):
    assert not memory.lower_is_better(metric)
