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


def test_promote_chat_to_notebook_splits_markdown_and_python_blocks():
    tiny_png = base64.b64encode(b"\x89PNG\r\n\x1a\nfake").decode()
    messages = [
        {
            "role": "user",
            "text": "Derive seasonal index and write the pandas computation",
            "images": [{"name": "sketch.png", "media_type": "image/png", "data": tiny_png}],
        },
        {
            "role": "assistant",
            "text": (
                "Define $S_r = \\bar{y}_r / \\bar{y}$ across regions.\n\n"
                "```python\nimport pandas as pd\ns = df.groupby('region')['y'].mean()\n```\n\n"
                "Note: CLI command for reference:\n\n"
                "```bash\nls -la data/\n```\n\n"
                "And normalize:\n\n"
                "```py\ns_idx = s / df['y'].mean()\n```"
            ),
        },
    ]
    nb = export.promote_chat_to_notebook("Seasonal Index Derivation", messages)
    assert nb["nbformat"] == 4
    types = [c["cell_type"] for c in nb["cells"]]
    # [title md, user question md, intro md, code 1, bash+prose md, code 2]
    assert types == ["markdown", "markdown", "markdown", "code", "markdown", "code"]
    assert "sketch.png" in nb["cells"][1]["attachments"]
    assert "df.groupby" in nb["cells"][3]["source"]
    assert "```bash" in nb["cells"][4]["source"]
    assert "s_idx =" in nb["cells"][5]["source"]


def test_out_of_band_state_chats_and_checkpoints_keep_repo_clean(tmp_path, monkeypatch):
    from cellmate.server import state

    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "xdg_state"))
    repo = tmp_path / "clean_repo"
    repo.mkdir()

    # Auto title strips stopwords and @-prefixes cleanly
    assert state.auto_chat_title("Can you explain how @rotary_emb scales with seq_len?") == "Rotary_emb scales seq_len"

    # Chat persistence
    initial = state.load_chats(str(repo))
    assert initial["active"] == "main" and len(initial["tabs"]) == 1
    state.save_chats(
        str(repo),
        "tab2",
        [
            {"id": "main", "title": "Chat 1", "session_ids": {"claude": "s1"}, "history": [{"role": "user", "text": "hi"}]},
            {"id": "tab2", "title": "RoPE Math", "session_ids": {}, "history": []},
        ],
    )
    reloaded = state.load_chats(str(repo))
    assert reloaded["active"] == "tab2"
    assert [t["title"] for t in reloaded["tabs"]] == ["Chat 1", "RoPE Math"]

    # Checkpoints deduplicate identical auto snapshots while allowing manual snapshots
    nb_v1 = {"cells": [{"id": "c1", "cell_type": "code", "source": "x = 1"}], "metadata": {}, "nbformat": 4}
    s1, all1 = state.save_checkpoint(str(repo), "exp.ipynb", nb_v1, label="Before edit", kind="auto")
    s1_dup, all1_dup = state.save_checkpoint(str(repo), "exp.ipynb", nb_v1, label="Before edit 2", kind="auto")
    assert s1["id"] == s1_dup["id"] and len(all1_dup) == 1

    nb_v2 = {"cells": [{"id": "c1", "cell_type": "code", "source": "x = 2"}, {"id": "c2", "cell_type": "code", "source": "y = 3"}],
             "metadata": {}, "nbformat": 4}
    s2, all2 = state.save_checkpoint(str(repo), "exp.ipynb", nb_v2, label="Manual milestone", kind="manual")
    assert len(all2) == 2 and all2[0]["id"] == s2["id"]  # newest first
    assert state.get_checkpoint(str(repo), "exp.ipynb", s1["id"])["notebook"]["cells"][0]["source"] == "x = 1"

    after_del = state.delete_checkpoint(str(repo), "exp.ipynb", s1["id"])
    assert [c["id"] for c in after_del] == [s2["id"]]

    # Nothing was written inside the git repository folder itself!
    assert list(repo.iterdir()) == []


def test_modules_ast_extract_dependency_closure_symbols_and_helper_appendix(tmp_path):
    from cellmate.server import modules, outputs

    proj = tmp_path / "ml_repo"
    proj.mkdir()

    # Companion paths sanitize hyphens and leading digits (dated notebooks!)
    assert modules.companion_module_path("2026-12-22.ipynb") == "helpers/nb_2026_12_22_helpers.py"
    assert modules.companion_module_path("sales-2025.ipynb") == "helpers/sales_2025_helpers.py"

    # Cell 1 defines imports + a constant; Cell 2 defines a function using both + a driver line
    cells = [
        {"id": "c1", "cell_type": "code", "source": "import math\nimport numpy as np\nEPS = 1e-6\nx = np.ones(4)"},
        {"id": "c2", "cell_type": "code", "source": (
            "def rms_norm(v):\n"
            "    return v / math.sqrt(float((v ** 2).mean()) + EPS)\n\n"
            "normed = rms_norm(x)"
        )},
        {"id": "c3", "cell_type": "code", "source": (
            "class RunningMeter:\n"
            "    def __init__(self):\n"
            "        self.vals = []\n"
        )},
    ]

    res1 = modules.extract_cells_to_module(str(proj), cells, ["c2"], "src/norms.py")
    assert res1["rel_path"] == "src/norms.py"
    assert res1["module"] == "src.norms"
    assert res1["exported"] == ["rms_norm"]
    # Replacement keeps driver call `normed = rms_norm(x)` below the import!
    assert res1["replacement_code"] == "from src.norms import rms_norm\n\nnormed = rms_norm(x)"

    written = (proj / "src" / "norms.py").read_text()
    assert "import math" in written
    assert "EPS = 1e-6" in written
    assert "import numpy" not in written  # `np` wasn't used inside `rms_norm`, so unused imports aren't copied!

    # Appending another cell into the same module preserves existing definitions & avoids duplicate imports
    res2 = modules.extract_cells_to_module(str(proj), cells, ["c3"], "src/norms.py")
    combined = (proj / "src" / "norms.py").read_text()
    assert "def rms_norm(v):" in combined and "class RunningMeter:" in combined
    assert res2["replacement_code"] == "from src.norms import RunningMeter"

    # AST symbol indexing, @file.py:Symbol extraction, and cell import mapping
    indexed = modules.index_project_modules(str(proj))
    assert len(indexed) == 1 and indexed[0]["path"] == "src/norms.py"
    sym_names = [s["name"] for s in indexed[0]["symbols"]]
    assert sym_names == ["rms_norm", "RunningMeter"]

    refs = modules.referenced_symbols("Please optimize @src/norms.py:rms_norm for fp16", str(proj))
    assert len(refs) == 1 and refs[0]["symbol"] == "rms_norm" and "math.sqrt" in refs[0]["source"]

    ctx_block = outputs.context_block(
        {}, path="exp.ipynb", kernel_cwd=str(proj), root=str(proj),
        first_turn=False, prompt_text="Check @src/norms.py:rms_norm",
    )
    assert "<referenced_symbol path='src/norms.py' symbol='rms_norm'" in ctx_block

    assert modules.cell_local_module_imports(str(proj), "from src.norms import rms_norm\ny = rms_norm(x)") == ["src/norms.py"]

    # Helper-folded cells tuck into collapsible Appendix in Report .md
    nb_with_helper = {
        "cells": [
            {"id": "h1", "cell_type": "code", "metadata": {"cellmate": {"helper": True}},
             "source": "def giant_plot_helper(ax):\n    return ax", "outputs": []},
            {"id": "d1", "cell_type": "code", "metadata": {},
             "source": "result = 42", "outputs": []},
        ]
    }
    md_path = tmp_path / "clean-report.md"
    export.export_markdown(nb_with_helper, md_path, title="Clean Study")
    md_txt = md_path.read_text()
    assert "Appendix: Helper Definitions" in md_txt
    assert md_txt.index("result = 42") < md_txt.index("giant_plot_helper")


def test_audit_sees_definitions_under_magics():
    for first in ("%%time\nmodel = 1", "%%capture\nmodel = 1", "%time model = int()", "model = %time int()"):
        cells = [{"cell_type": "code", "id": "a", "source": first, "execution_count": 1},
                 {"cell_type": "code", "id": "b", "source": "print(model)", "execution_count": 2}]
        assert doctor.audit_cells(cells)["issues"] == [], first
    bad = [{"cell_type": "code", "id": "a", "source": "x = '\0'", "execution_count": 1}]
    assert [i["kind"] for i in doctor.audit_cells(bad)["issues"]] == ["syntax_error"]
