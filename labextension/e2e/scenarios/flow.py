"""Cells that depend on each other and on a data file, for live staleness."""


def handle(t):
    if "setup" in t.request:
        t.tool("run_cell", code="x = 1")
        t.tool("run_cell", code="y = x + 1\ny")
        t.tool("run_cell", code='rows = open("data.csv").read().split()\nlen(rows)')
        t.tool("run_cell", code="z = y * 2\nz")
        t.text("Set up.")
    else:
        t.text("OK.")
