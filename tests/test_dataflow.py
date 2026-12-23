"""Live staleness (server/dataflow.py): which cells are out of date after re-runs and file changes."""
import os
import time

from cellmate.server import dataflow


def _cells(*pairs):
    return [{"id": i, "source": s} for i, s in pairs]


def test_analyze_defs_uses_mutations_and_reads(tmp_path):
    (tmp_path / "sales.csv").write_text("a\n1\n")
    a = dataflow.analyze('import pandas as pd\ndf = pd.read_csv("sales.csv")\ndf["k"] = cfg.lr\n'
                         'df.to_csv("out.csv")\n!ls', str(tmp_path))
    assert {"pd", "df"} <= a.defs
    assert "cfg" in a.uses and "df" not in a.uses  # df is defined before it is mutated here
    assert a.reads == [str((tmp_path / "sales.csv").resolve())]  # out.csv is written, not read


def test_mutation_of_an_earlier_variable_counts_as_use_and_def(tmp_path):
    a = dataflow.analyze('df["k"] = 1\nmodel.lr += 1', str(tmp_path))
    assert {"df", "model"} <= a.defs and {"df", "model"} <= a.uses


def test_rerunning_a_cell_flags_its_readers_below_and_downstream(tmp_path):
    cwd = str(tmp_path)
    cells = _cells(("A", "x = 1"), ("B", "y = x + 1"), ("C", "z = y * 2"), ("D", "unrelated = 3"))
    tr = dataflow.Tracker()
    for c in cells:
        tr.ran(c["id"], c["source"], cwd)
    assert tr.stale(cells) == {}
    tr.ran("A", "x = 1", cwd)
    st = tr.stale(cells)
    assert st["B"] == {"kind": "changed", "names": ["x"], "by": ["A"]}
    assert st["C"] == {"kind": "upstream", "names": ["y"], "by": ["B"]}
    assert "D" not in st
    tr.ran("B", "y = x + 1", cwd)
    tr.ran("C", "z = y * 2", cwd)
    assert tr.stale(cells) == {}


def test_a_cell_below_redefining_a_name_does_not_flag_cells_above(tmp_path):
    cwd = str(tmp_path)
    cells = _cells(("A", "x = 1"), ("B", "y = x"), ("C", "x = x + 1"))
    tr = dataflow.Tracker()
    for c in cells:
        tr.ran(c["id"], c["source"], cwd)
    tr.ran("C", "x = x + 1", cwd)
    assert tr.stale(cells) == {}


def test_edited_cells_are_left_to_the_edited_tag(tmp_path):
    cwd = str(tmp_path)
    tr = dataflow.Tracker()
    tr.ran("A", "x = 1", cwd)
    tr.ran("B", "y = x", cwd)
    tr.ran("A", "x = 1", cwd)
    assert tr.stale(_cells(("A", "x = 1"), ("B", "y = x * 10"))) == {}


def test_changed_data_file_flags_its_reader(tmp_path):
    cwd = str(tmp_path)
    f = tmp_path / "data.csv"
    f.write_text("a\n1\n")
    cells = _cells(("A", 'rows = open("data.csv").read().splitlines()'), ("B", "n = len(rows)"))
    tr = dataflow.Tracker()
    for c in cells:
        tr.ran(c["id"], c["source"], cwd)
    assert tr.stale(cells, cwd) == {}
    time.sleep(0.01)
    f.write_text("a\n1\n2\n")
    os.utime(f, None)
    st = tr.stale(cells, cwd)
    assert st["A"]["kind"] == "file" and st["A"]["files"] == ["data.csv"]
    assert st["B"]["kind"] == "upstream"


def test_reset_forgets_runs(tmp_path):
    tr = dataflow.Tracker()
    tr.ran("A", "x = 1", str(tmp_path))
    tr.ran("B", "y = x", str(tmp_path))
    tr.ran("A", "x = 1", str(tmp_path))
    tr.reset()
    assert tr.stale(_cells(("A", "x = 1"), ("B", "y = x"))) == {}


def test_magic_cells_are_analyzed(tmp_path):
    for src in ("%%time\nmodel = 1", "%%capture out\nmodel = 1", "%time model = f()", "model = %time f()"):
        assert "model" in dataflow.analyze(src, str(tmp_path)).defs, src
    assert "out" in dataflow.analyze("%%capture out\npass", str(tmp_path)).defs
    # %%timeit reads names but what it binds stays inside the timing loop
    a = dataflow.analyze("%%timeit -n 10 -r 3\ny = model + 1", str(tmp_path))
    assert a.uses == {"model"} and not a.defs


def test_rerunning_an_import_is_not_a_change(tmp_path):
    t = dataflow.Tracker()
    cells = [{"id": "a", "source": "import numpy as np"}, {"id": "b", "source": "x = np.arange(3)"}]
    for c in cells:
        t.ran(c["id"], c["source"], str(tmp_path))
    t.ran("a", cells[0]["source"], str(tmp_path))
    t.ran("a", cells[0]["source"], str(tmp_path))
    assert t.stale(cells) == {}
    cells[0]["source"] = "import jax.numpy as np"
    t.ran("a", cells[0]["source"], str(tmp_path))
    assert t.stale(cells)["b"]["names"] == ["np"]


def test_nul_characters_do_not_raise(tmp_path):
    dataflow.analyze("x = '\0'", str(tmp_path))
    a = dataflow.analyze("parts = x.split('\\0')", str(tmp_path))
    assert a.defs == {"parts"}
