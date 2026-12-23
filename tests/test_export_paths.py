"""Export never clobbers the researcher's own files."""
import json
from pathlib import Path


def test_script_export_never_overwrites_your_own_py(tmp_path):
    from cellmate.server import export as nb_export
    nb = tmp_path / "train.ipynb"
    nb.write_text(json.dumps({"cells": [{"cell_type": "code", "source": "x = 1", "metadata": {}, "outputs": []}],
                              "metadata": {}, "nbformat": 4, "nbformat_minor": 5}))
    (tmp_path / "train.py").write_text("# my real training script\n")
    res = nb_export.export_notebook_file(nb, "py")
    assert Path(res["path"]).name == "train-script.py"
    assert (tmp_path / "train.py").read_text() == "# my real training script\n"
    # a second export replaces the earlier export, not the researcher's file
    res2 = nb_export.export_notebook_file(nb, "py")
    assert Path(res2["path"]).name == "train-script.py"
    # an earlier export at train.py itself is replaced in place
    (tmp_path / "train.py").unlink()
    assert Path(nb_export.export_notebook_file(nb, "py")["path"]).name == "train.py"
    assert Path(nb_export.export_notebook_file(nb, "py")["path"]).name == "train.py"
