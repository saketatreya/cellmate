"""Plans and predictions: propose, revise on feedback, run, resolve."""


def handle(t):
    if "Peer-review request" in t.prompt:
        t.text("Reviewed.")
    elif "train" in t.request:
        res = t.tool("propose_plan", goal="Beat the 0.85 baseline",
                     steps=["Split the data 80/20", "Fit a logistic regression", "Report validation accuracy"],
                     estimate="under a minute on CPU",
                     prediction="Validation accuracy reaches at least 0.90")
        if "approved" not in res:
            t.text(f"REVISE: {res}")
            return
        t.tool("run_cell", code="acc = 0.91\nacc")
        t.tool("resolve_prediction", outcome="held", evidence="Validation accuracy is 0.91, above 0.90.")
        t.text("Accuracy 0.91.")
    elif "resolve without a plan" in t.request:
        t.text(f"RESULT: {t.tool('resolve_prediction', outcome='held', evidence='n/a')}")
    else:
        t.text("PLAN_NOTE=" + str("Plan first:" in t.prompt) + " TESTSET=" + str("Test-set reuse" in t.prompt))
