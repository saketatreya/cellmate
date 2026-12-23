"""The README demo (recorded by ../demo.mjs). Replies are scripted; every number is computed from the data."""
import csv
import re
import time
from statistics import mean


def say(t, s):
    for w in re.findall(r"\S+\s*", s):
        t.text(w)
        time.sleep(0.045)


def rows():
    import datetime as dt
    with open("rides.csv") as f:
        return [(dt.date.fromisoformat(r["date"]), int(r["rides"])) for r in csv.DictReader(f)]


def handle(t):
    data = rows()
    time.sleep(0.9)
    if "anything odd" in t.request:
        t.brk("mcp__notebook__peek")
        t.tool("peek", code="import pandas as pd\npd.read_csv('rides.csv').describe()")
        time.sleep(0.5)
        t.brk("mcp__notebook__run_cell")
        t.tool("run_cell", code=(
            "import matplotlib.pyplot as plt\nimport pandas as pd\n\n"
            "rides = pd.read_csv(\"rides.csv\", parse_dates=[\"date\"])\n\n"
            "fig, ax = plt.subplots(figsize=(8, 2.2))\n"
            "ax.plot(rides[\"date\"], rides[\"rides\"], lw=1)\n"
            "ax.set_ylabel(\"rides per day\")\nplt.show()"))
        time.sleep(0.6)
        zero = [d for d, n in data if n == 0]
        months = {m: mean(n for d, n in data if d.month == m) for m in range(1, 13)}
        top = max(months, key=months.get)
        say(t, f"Rides peak in {zero[0].replace(month=top, day=1):%B} at about {months[top]:,.0f} a day. "
               f"**{len(zero)} days in {zero[0]:%B} are exactly zero** ({zero[0].day}\u2013{zero[-1].day}), which looks "
               "like a logging outage, not a quiet week. I've left them in.")
    elif "weekend" in t.request:
        seen = "rides > 0" in t.prompt or "[\"rides\"] > 0" in t.prompt
        assert seen, "the context should show the cell the user ran"
        assert "362" in t.tool("peek", code="len(rides)"), "the user's filter should have run"
        t.brk("mcp__notebook__run_cell")
        t.tool("run_cell", code=(
            "weekend = rides[\"date\"].dt.day_of_week >= 5\n"
            "kind = weekend.map({True: \"weekend\", False: \"weekday\"})\n"
            "month = rides[\"date\"].dt.month\n"
            "monthly = rides.groupby([month, kind])[\"rides\"].mean().unstack()\n\n"
            "ax = monthly.plot(figsize=(8, 2.2), marker=\"o\", ms=4)\n"
            "ax.set(xlabel=\"month\", ylabel=\"rides per day\")\n"
            "ax.legend(title=None, frameon=False)\nplt.show()"))
        time.sleep(0.6)
        kept = [(d, n) for d, n in data if n > 0]
        wd = mean(n for d, n in kept if d.weekday() < 5)
        we = mean(n for d, n in kept if d.weekday() >= 5)
        say(t, f"With the outage days you dropped ({len(kept)} days left), weekends average "
               f"**{we:,.0f} rides against {wd:,.0f} on weekdays**, {abs(1 - we / wd):.0%} "
               f"{'fewer' if we < wd else 'more'}.")
