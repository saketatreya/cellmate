"""Approvals, a question, a risky helper, plots, and a clean-up that edits a risky cell."""
import re

ENV = 'import sys\n!python3 -c "print(\'env ok\')"'
HELPER = ('import subprocess\n\n\ndef run_tool(args):\n    """Run a small external check and return its output."""\n'
          '    res = subprocess.run(["python3", "-c", "print(2)"], capture_output=True, text=True)\n'
          '    return res.stdout.strip()\n\n\ndef describe(x):\n    """A short description."""\n    return f"{x!r}"\n')


def handle(t):
    if "Clean-up request" in t.prompt:
        t.brk()
        env = t.find("env ok")
        t.tool("edit_cell", cell_id=env, code="import sys\nimport matplotlib.pyplot as plt\n" + ENV.split("\n", 1)[1])
        t.tool("insert_markdown", markdown="# Environment and plots", after_cell_id="")
        t.text("Gathered the imports into the setup cell and added a title.")
    elif "check env" in t.request:
        t.tool("run_cell", code=ENV)
        t.text("The environment works.")
    elif "which metric" in t.request:
        ans = t.tool("ask_researcher", question="Which metric should I report?", options=["accuracy", "F1"])
        t.text(f"Using {ans.strip()[:40]}.")
    elif "helper" in t.request:
        t.tool("run_cell", code=HELPER, helper=True)
        t.text("Added helpers.")
    else:
        n = re.findall(r"\d+", t.request)
        t.tool("run_cell", code=f"import matplotlib.pyplot as plt\nfig, ax = plt.subplots(figsize=(7, 5))\n"
               f"ax.plot(range(10), [i * {n[0] if n else 1} for i in range(10)])\nplt.show()")
        t.text("Plotted.")
