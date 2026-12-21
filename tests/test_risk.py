import os

import pytest

from claude_cell.server.risk import check, shell_risks


@pytest.fixture
def cwd(tmp_path):
    (tmp_path / "data.csv").write_text("a,b\n1,2\n")
    (tmp_path / "out").mkdir()
    return str(tmp_path)


def kinds(code, cwd, created=None):
    risks, _ = check(code, cwd, created)
    return sorted({r["kind"] for r in risks})


@pytest.mark.parametrize("code, expected", [
    # ordinary analysis: nothing to approve
    ("import pandas as pd\ndf = pd.read_csv('data.csv')\ndf.describe()", []),
    ("df.to_csv('new.csv')", []),                          # new file
    ("import matplotlib.pyplot as plt\nplt.savefig('fig.png')", []),
    ("!ls -la\n!head -5 data.csv\n!nvidia-smi", []),       # read-only shell
    ("!git status && git log --oneline | head", []),
    ("%pip list", []),
    ("x = !wc -l data.csv", []),
    ("open('data.csv').read()", []),
    ("open('data.csv', 'a').write('x')", []),             # append isn't destructive
    # shell
    ("!python train.py", ["shell"]),
    ("import subprocess\nsubprocess.run(['make', 'all'])", ["shell"]),
    ("import os\nos.system(cmd)", ["shell"]),
    ("%%bash\nmake clean\n", ["shell"]),
    ("!git push origin main", ["shell"]),
    # deletes
    ("!rm -rf out/", ["delete"]),
    ("import shutil\nshutil.rmtree('out')", ["delete"]),
    ("import os\nos.remove('data.csv')", ["delete"]),
    ("from pathlib import Path\nPath('data.csv').unlink()", ["delete"]),
    ("from shutil import rmtree as nuke\nnuke('out')", ["delete"]),
    ("!find . -name '*.tmp' -delete", ["delete"]),
    ("%rm data.csv", ["delete"]),
    # installs
    ("%pip install torch", ["install"]),
    ("!pip install -U numpy", ["install"]),
    ("!uv pip install polars", ["install"]),
    ("!conda install -y scipy", ["install"]),
    # overwrites of existing files
    ("df.to_csv('data.csv')", ["overwrite"]),
    ("with open('data.csv', 'w') as f:\n    f.write('x')", ["overwrite"]),
    ("from pathlib import Path\nPath('data.csv').write_text('x')", ["overwrite"]),
    ("import numpy as np\nnp.save('data.csv', a)", ["overwrite"]),
    ("%%writefile data.csv\na,b\n", ["overwrite"]),
    ("!echo hi > data.csv", ["overwrite"]),
    # nested in a cell magic body
    ("%%time\nimport shutil\nshutil.rmtree('out')", ["delete"]),
    # syntax errors are not our problem
    ("def (:", []),
])
def test_kinds(code, expected, cwd):
    assert kinds(code, cwd) == expected


def test_agent_created_files_are_not_overwrites(cwd):
    risks, new = check("df.to_csv('results.csv')", cwd)
    assert risks == [] and new == [os.path.join(cwd, "results.csv")]
    open(new[0], "w").close()
    assert kinds("df.to_csv('results.csv')", cwd) == ["overwrite"]
    assert kinds("df.to_csv('results.csv')", cwd, created=set(new)) == []


def test_details_name_the_command(cwd):
    risks, _ = check("!rm -rf out/", cwd)
    assert risks == [{"kind": "delete", "detail": "rm -rf out/"}]


def test_shell_readonly_with_pipes():
    assert shell_risks("cat a.csv | sort | uniq -c | head") == []
    assert [r["kind"] for r in shell_risks("ls; rm x")] == ["delete"]
