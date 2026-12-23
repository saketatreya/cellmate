"""The drawer's lab-notes box never overwrites lines added to the file since it loaded."""
from types import SimpleNamespace

from cellmate.server.hub import Hub


def _hub(tmp_path):
    sent = []
    return SimpleNamespace(root=str(tmp_path), broadcast=sent.append), sent


def test_save_keeps_lines_added_since_the_edit_began(tmp_path):
    hub, sent = _hub(tmp_path)
    (tmp_path / "RESEARCH.md").write_text("# Notes\n- lr 3e-4 works\n")
    base = "# Notes\n- lr 3e-4 works\n"
    # meanwhile the agent logs a finding into the file
    (tmp_path / "RESEARCH.md").write_text(base + "- [finding] dropout hurts\n")
    res = Hub.save_notes(hub, "# Notes\n- lr 3e-4 works\n- try warmup\n", base)
    text = (tmp_path / "RESEARCH.md").read_text()
    assert "- try warmup" in text and "- [finding] dropout hurts" in text
    assert res["text"] == text and sent[-1]["text"] == text


def test_deleting_a_line_here_still_deletes_it(tmp_path):
    hub, _ = _hub(tmp_path)
    base = "a\nb\n"
    (tmp_path / "RESEARCH.md").write_text(base)
    Hub.save_notes(hub, "a\n", base)
    assert (tmp_path / "RESEARCH.md").read_text() == "a\n"


def test_without_base_it_saves_as_is(tmp_path):
    hub, _ = _hub(tmp_path)
    (tmp_path / "RESEARCH.md").write_text("old\n")
    Hub.save_notes(hub, "new\n")
    assert (tmp_path / "RESEARCH.md").read_text() == "new\n"
