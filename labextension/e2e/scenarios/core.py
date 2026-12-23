"""Core tools: runs, edits of the researcher's cells, deletes, peeks, modules, plots, findings."""
import re


def handle(t):
    r = t.request
    if "make x" in r:
        t.tool("run_cell", code="x = 41\nx")
        t.text("Made **x**.")
    elif "edit my cell" in r:
        res = t.tool("edit_cell", cell_id=t.find("y = x + 1"), code="y = x + 2\ny")
        t.text(f"EDIT RESULT: {res[:120]}")
    elif "make abc" in r:
        for v, n in (("a", 1), ("b", 2), ("c", 3)):
            t.tool("run_cell", code=f"{v}_val = {n}")
        t.text("Made a, b, c.")
    elif "delete b and c" in r:
        t.tool("delete_cell", cell_id=t.find("b_val = 2"))
        t.tool("delete_cell", cell_id=t.find("c_val = 3"))
        t.text("Deleted b and c.")
    elif "delete the x cell" in r:
        res = t.tool("delete_cell", cell_id=t.find("x = 41"))
        t.text(f"DELETE RESULT: {res[:80]}")
    elif "peek" in r:
        res = t.tool("peek", code="x * 2")
        t.text(f"PEEKED {res.strip()[-20:]}")
    elif "write a module" in r:
        t.tool("write_module", path="helpers.py", code='def double(v):\n    """Twice v."""\n    return 2 * v\n',
               summary="a doubling helper")
        t.text("Wrote helpers.py.")
    elif "edit the module" in r:
        res = t.tool("edit_module", path="utils.py", old_string="return 2 * v", new_string="return v + v",
                     summary="add instead of multiply")
        t.text(f"MODULE RESULT: {res[:80]}")
    elif "plot" in r:
        n = (re.findall(r"\d+", r) or ["1"])[0]
        t.tool("run_cell", code="import matplotlib.pyplot as plt\nfig, ax = plt.subplots(figsize=(5, 3))\n"
               f"ax.plot(range(10), [i * {n} for i in range(10)])\nplt.show()")
        t.text(f"Plot {n}.")
    elif "step" in r:
        n = (re.findall(r"\d+", r) or ["0"])[0]
        t.tool("run_cell", code=f"step_{n} = {n}")
        t.text(f"Step {n} done. REWOUND={'rewound the notebook' in t.prompt}")
    else:
        t.text("OK.")
