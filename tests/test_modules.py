import ast

import pytest

from cellmate.server import modules


def cells(*sources):
    return [{"cell_type": "code", "id": f"c{i}", "source": s} for i, s in enumerate(sources)]


def test_existing_files_keep_their_names(tmp_path):
    (tmp_path / "train-model.py").write_text("x = 1\n")
    assert modules.safe_module_path(str(tmp_path), "train-model.py")[1] == "train-model.py"
    assert modules.safe_module_path(str(tmp_path), "train-model")[1] == "train-model.py"
    assert modules.safe_module_path(str(tmp_path), "new-model.py")[1] == "new_model.py"
    with pytest.raises(ValueError):
        modules.safe_module_path(str(tmp_path), "../train-model.py")
    with pytest.raises(ValueError):  # not importable, so nothing can be extracted into it
        modules.extract_cells_to_module(str(tmp_path), cells("def f(): pass"), ["c0"], "train-model.py")


def test_extract_keeps_imports_still_in_use(tmp_path):
    src = "import numpy as np\nimport os\ndef f(x): return np.abs(x)\ny = np.arange(3)"
    info = modules.extract_cells_to_module(str(tmp_path), cells(src), ["c0"], "a.py")
    assert info["replacement_code"] == "import numpy as np\nfrom a import f\n\ny = np.arange(3)"
    info = modules.extract_cells_to_module(str(tmp_path), cells(src, "os.getcwd()"), ["c0"], "b.py")
    assert info["replacement_code"].startswith("import numpy as np\nimport os\nfrom b import f")


def test_new_imports_go_below_docstring_and_future(tmp_path):
    (tmp_path / "h.py").write_text('"""Helpers."""\nfrom __future__ import annotations\n\ndef g(): pass\n')
    info = modules.extract_cells_to_module(
        str(tmp_path), cells("import math\ndef f(): return math.pi"), ["c0"], "h.py")
    tree = ast.parse(info["after"])
    compile(info["after"], "h.py", "exec")
    assert ast.get_docstring(tree) == "Helpers."
    assert info["after"].index("__future__") < info["after"].index("import math") < info["after"].index("def g")
