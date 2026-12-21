"""Tests for the notebook Reproducibility Doctor (doctor.py) and Report/Script Exporter (export.py)."""
import base64

from cellmate.server import doctor, export


def test_doctor_clean_notebook_with_comprehensions_loops_and_seed():
    cells = [
        {"id": "c1", "cell_type": "code", "execution_count": 1,
         "source": "import torch\ntorch.manual_seed(42)\nitems = [x * 2 for x in range(5)]"},
        {"id": "c2", "cell_type": "code", "execution_count": 2,
         "source": "def scale(v, factor=2):\n    return [i * factor for i in v]\nres = scale(items)"},
        {"id": "c3", "cell_type": "code", "execution_count": 3,
         "source": "t = torch.randn(2, 2)\nprint(res, t.shape)"},
    ]
    rep = doctor.audit_cells(cells, kernel_vars={"items", "scale", "res", "t"})
    assert rep["clean"] is True, rep


def test_doctor_catches_ghost_vars_defined_later_out_of_order_stale_and_unseeded():
    cells = [
        # Uses `lr` (defined later in c3) and `ghost_df` (only in kernel_vars!)
        {"id": "c1", "cell_type": "code", "execution_count": 5,
         "source": "import torch\nx = torch.randn(4) * lr + len(ghost_df)"},
        # Unexecuted cell sitting above executed c3
        {"id": "c2", "cell_type": "code", "execution_count": None,
         "source": "warmup = 100"},
        # Out-of-order (ran at [2], before c1's [5]) and edited since last run
        {"id": "c3", "cell_type": "code", "execution_count": 2,
         "source": "lr = 3e-4"},
    ]
    rep = doctor.audit_cells(cells, kernel_vars={"ghost_df", "lr"}, stale_ids={"c3"})
    assert rep["clean"] is False
    kinds = {i["kind"] for i in rep["issues"]}
    assert {"ghost_var", "defined_later", "unexecuted", "out_of_order", "stale_edit", "missing_seed"} <= kinds


def test_export_markdown_extracts_figures_attachments_and_skips_folded_and_undone(tmp_path):
    tiny_png = base64.b64encode(b"\x89PNG\r\n\x1a\nfake").decode()
    nb = {
        "cells": [
            {
                "id": "p1",
                "cell_type": "markdown",
                "metadata": {"cellmate": {"role": "prompt", "agent": "claude", "model": "Opus 5.5",
                                          "folded": True, "cells": ["a1", "a2"]}},
                "source": "Implement Eq. 2\n\n![eq.png](attachment:eq.png)",
                "attachments": {"eq.png": {"image/png": tiny_png}},
            },
            {
                "id": "a1",
                "cell_type": "code",
                "metadata": {"cellmate": {"role": "agent", "turn": "t1"}},
                "source": "hidden_intermediate = 1",
                "outputs": [],
            },
            {
                "id": "a2",
                "cell_type": "markdown",
                "metadata": {"cellmate": {"role": "agent", "turn": "t1", "note": True}},
                "source": "**Conclusion**: Loss converged to 0.12.",
            },
            {
                "id": "c_plot",
                "cell_type": "code",
                "metadata": {},
                "source": "plt.plot([1, 2, 3])",
                "outputs": [{"output_type": "display_data", "data": {"image/png": tiny_png}}],
            },
            {
                "id": "p_undone",
                "cell_type": "markdown",
                "metadata": {"cellmate": {"role": "prompt", "status": "undone"}},
                "source": "discarded prompt",
            },
        ]
    }
    dest_md = tmp_path / "ablation-report.md"
    info = export.export_markdown(nb, dest_md, title="Ablation Study")
    assert info["figures"] == 2
    md = dest_md.read_text()
    assert "# Ablation Study" in md
    assert "> **Request (Opus 5.5):**" in md
    assert "ablation-report_figures/fig-1.png" in md
    assert "ablation-report_figures/fig-2.png" in md
    assert "hidden_intermediate" not in md  # folded code cell skipped
    assert "**Conclusion**: Loss converged to 0.12." in md  # concluding note kept
    assert "discarded prompt" not in md  # undone request skipped
    assert (tmp_path / "ablation-report_figures" / "fig-1.png").is_file()
    assert (tmp_path / "ablation-report_figures" / "fig-2.png").is_file()

    dest_py = tmp_path / "ablation.py"
    nb["cells"].append({"id": "c_magic", "cell_type": "code", "metadata": {},
                        "source": "%matplotlib inline\nx = 42\n!nvidia-smi", "outputs": []})
    py_info = export.export_python(nb, dest_py, source_name="ablation.ipynb")
    assert py_info["code_cells"] >= 2
    py_src = dest_py.read_text()
    assert "# [ipython] %matplotlib inline" in py_src
    assert "# [ipython] !nvidia-smi" in py_src
    compile(py_src, str(dest_py), "exec")
