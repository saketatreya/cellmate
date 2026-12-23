"""Five messy analysis turns, a clean-up that tidies them, and an echo turn."""

TURNS = {
    "load": ('import pandas as pd\n\nsales = pd.read_csv("sales.csv", parse_dates=["month"])\nsales.shape',
             "36 months for each of 4 regions, no missing values."),
    "region": ('by_region = sales.groupby("regoin")["revenue"].sum()',
               "That failed: a typo in the column name. Fixing it next."),
    "fix": ('by_region = sales.groupby("region")["revenue"].sum().sort_values(ascending=False)\nby_region',
            "**West** leads on total revenue; **North** trails it by about a third."),
    "head": ("sales.head()", "First rows look fine."),
    "plot": ('import matplotlib.pyplot as plt\n\nfig, ax = plt.subplots(figsize=(7, 3))\n'
             'for region, g in sales.groupby("region"):\n    ax.plot(g["month"], g["revenue"], label=region)\n'
             'ax.legend(ncol=4, frameon=False)\nplt.show()',
             "All four regions grow steadily, with a dip every January."),
}


def clean_up(t):
    t.text("Let me read the notebook first.")
    t.brk()
    cells = t.cells()

    def find(pred):
        return next(c["id"] for c in cells if pred(c))

    for pred in (lambda c: "regoin" in c["src"], lambda c: "typo in the column" in c["src"],
                 lambda c: c["src"].strip() == "sales.head()", lambda c: "First rows look fine" in c["src"]):
        t.tool("delete_cell", cell_id=find(pred))
    load = find(lambda c: "read_csv" in c["src"])
    t.tool("edit_cell", cell_id=load, code='import matplotlib.pyplot as plt\nimport pandas as pd\n\n'
           'sales = pd.read_csv("sales.csv", parse_dates=["month"])\nsales.shape')
    plot = find(lambda c: "plt.subplots" in c["src"])
    src = next(c["src"] for c in cells if c["id"] == plot)
    t.tool("edit_cell", cell_id=plot, code=src.replace("import matplotlib.pyplot as plt\n\n", ""), run=False)
    fix = find(lambda c: 'groupby("region")["revenue"].sum()' in c["src"] and c["type"] == "code")
    t.tool("move_cell", cell_id=fix, after_cell_id=plot)
    t.tool("insert_markdown", markdown="# Regional revenue, 2023–2025\n\nMonthly revenue for four regions "
           "from `sales.csv`: how the regions compare and how they trend.", after_cell_id="")
    t.tool("check_reproducibility")
    t.text("Removed the failed groupby attempt and a scratch `head()` look, moved the imports into the setup "
           "cell, and added a title.")


def handle(t):
    if "Clean-up request" in t.prompt:
        clean_up(t)
    elif "echo" in t.request:
        t.text(f"CLEANED={'cleaned up this notebook' in t.prompt} REWOUND={'rewound the notebook' in t.prompt}")
    else:
        key = next((k for k in ("plot", "head", "fix", "region", "load") if k in t.request), "load")
        code, note = TURNS[key]
        t.tool("run_cell", code=code)
        t.text(note)
