"""Experiments that log runs and findings, project search, and the memory digest."""
import re


def handle(t):
    r = t.request
    if r.startswith("experiment"):
        lr = float(re.search(r"lr ([\d.]+)", r).group(1))
        acc = round(0.95 - lr, 3)
        res = t.tool("run_cell", code=f"acc = {acc}\nacc")
        cell = re.search(r"\[cell (\w+)\]", res).group(1)
        t.tool("log_run", name=f"lr={lr}", metrics={"val_acc": acc, "val_loss": round(1 - acc, 3)},
               config={"lr": lr, "seed": 0})
        if "first" in r:
            t.tool("log_finding", note=f"A smaller learning rate helps: val_acc {acc}", evidence_cell_ids=[cell])
        t.text(f"val_acc {acc}.")
    elif r.startswith("search"):
        t.text("SEARCH: " + t.tool("search_project", query=r.split(" ", 1)[1]))
    else:
        t.text(f"MEMORY={'<project_memory>' in t.prompt} "
               f"FLAGGED={'evidence has changed since' in t.prompt} "
               f"BEST={'lr=0.01 = 0.94' in t.prompt}")
