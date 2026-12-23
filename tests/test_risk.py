import os

import pytest

from cellmate.server.risk import check, shell_risks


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
    ("out = 'data.csv'\ndf.to_csv(out)", ["overwrite"]),  # path held in a variable
    ("out = 'fresh.csv'\ndf.to_csv(out)", []),            # variable pointing at a new file
    ("df.to_csv(dynamic_path)", ["overwrite"]),           # computed path needs review
    ("df.to_csv()", []),                                  # in-memory CSV string, no file written
    ("import io, matplotlib.pyplot as plt\nbuf = io.BytesIO()\nplt.savefig(buf)", []),
    ("from pathlib import Path\n(Path('.') / 'data.csv').write_text('x')", ["overwrite"]),
    ("with open('data.csv', 'w') as f:\n    f.write('x')", ["overwrite"]),
    ("open(file='data.csv', mode='w').write('x')", ["overwrite"]),
    ("open('data.csv', 'r+').write('x')", ["overwrite"]),
    ("from pathlib import Path\nPath('data.csv').open('w').write('x')", ["overwrite"]),
    ("from pathlib import Path\nPath('data.csv').write_text('x')", ["overwrite"]),
    ("import numpy as np\nnp.save('data.csv', a)", ["overwrite"]),
    ("%%writefile data.csv\na,b\n", ["overwrite"]),
    ("!echo hi > data.csv", ["overwrite"]),
    ("!echo hi >> data.csv", ["overwrite"]),
    ("!echo hi >> /dev/null", []),
    ("!sort -o data.csv data.csv", ["overwrite"]),
    # wrappers with flags and git read-only vs mutating subcommands
    ("!xargs -0 -r rm -rf", ["delete"]),
    ("!sudo -u root rm -rf out", ["delete"]),
    ("!env -i FOO=1 pip install torch", ["install"]),
    ("!timeout -k 2 10 rm data.csv", ["delete"]),
    ("!git branch && git branch -a && git tag -l && git remote -v", []),
    ("!git branch -D main", ["shell"]),
    ("!git tag -d v1.0", ["shell"]),
    ("!git remote set-url origin https://example.com/x.git", ["shell"]),
    # nested in a cell magic body
    ("%%time\nimport shutil\nshutil.rmtree('out')", ["delete"]),
    # line and cell magics that run Python
    ("import shutil\n%time shutil.rmtree('out')", ["delete"]),
    ("import os\nx = %time os.remove('data.csv')", ["delete"]),
    ("%timeit -n 1 -r 1 os.remove('data.csv')", ["delete"]),
    ("%prun -q -l 5 os.remove('data.csv')", ["delete"]),
    ("%time !rm data.csv", ["delete"]),
    ("%prun -T data.csv f()", ["overwrite"]),
    ("%time df.describe()", []),
    ("%%time\n!rm data.csv\n", ["delete"]),
    ("%%timeit os.remove('data.csv')\npass\n", ["delete"]),
    ("%%prun -q\n%pip install torch\n", ["install"]),
    ("%%capture out\n!rm data.csv\n", ["delete"]),
    # only the /dev/null redirect itself is ignored
    ("!echo hi > data.csv 2>/dev/null", ["overwrite"]),
    ("!echo hi >/dev/null > data.csv", ["overwrite"]),
    ("!echo hi &>/dev/null", []),
    ("!ls > /dev/null 2>&1", []),
    ("!ls &> data.csv", ["overwrite"]),
    ("!ls 2> data.csv", ["overwrite"]),
    # quoted or commented '>' is not a redirect
    ("!grep '>' data.csv", []),
    ('!grep "a > b" data.csv  # x > y', []),
    ('!echo "$(date > data.csv)"', ["overwrite"]),
    # Path held in a variable
    ("from pathlib import Path\np = Path('data.csv')\np.open('w')", ["overwrite"]),
    ("from pathlib import Path\np = Path('data.csv')\np.write_text('x')", ["overwrite"]),
    ("from pathlib import Path\np = Path('data.csv')\np.write_bytes(b'x')", ["overwrite"]),
    ("from pathlib import Path\nD = Path('.')\n(D / 'data.csv').open('w')", ["overwrite"]),
    ("(D / 'data.csv').open('w')", ["overwrite"]),        # D from an earlier cell: computed
    ("from pathlib import Path\np = Path('data.csv')\np.open()", []),
    # installs with flags before the verb, or through python -m
    ("%pip -q install x", ["install"]),
    ("!pip -q install x", ["install"]),
    ("!python -m pip install x", ["install"]),
    ("!python3 -m pip install x", ["install"]),
    ("!{sys.executable} -m pip install x", ["install"]),
    # syntax errors are not our problem
    ("def (:", []),
])
def test_kinds(code, expected, cwd):
    assert kinds(code, cwd) == expected


def test_peek_disallows_append(cwd):
    assert check("open('data.csv', 'a').write('x')", cwd)[0] == []
    risks, _ = check("open('data.csv', 'a').write('x')", cwd, allow_append=False)
    assert [r["kind"] for r in risks] == ["overwrite"]


def test_path_variable_new_file_is_tracked(cwd):
    code = "from pathlib import Path\np = Path('results.csv')\np.open('w')"
    assert check(code, cwd) == ([], [os.path.join(cwd, "results.csv")])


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
