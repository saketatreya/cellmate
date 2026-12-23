# Troubleshooting & FAQ

Start with these two places:

- **`cm --logs`** prints the last 60 lines of the project's server log. It has JupyterLab's messages and cellmate's own (`cellmate: …`), including agent errors and tracebacks.
- **The browser console** (F12) shows errors from the JupyterLab extension.

- [Starting `cm`](#starting-cm)
- [The kernel and environment](#the-kernel-and-environment)
- [Agents](#agents)
- [In the notebook](#in-the-notebook)
- [Research Chat, the Drawer and the status bar](#research-chat-the-drawer-and-the-status-bar)
- [Remote machines](#remote-machines)
- [FAQ](#faq)
- [Reporting a bug](#reporting-a-bug)

---

## Starting `cm`

**`cm: … is outside this project (…); run cm from its folder`**
Notebooks must be inside the project root, which is the git root of the current folder (or the folder itself outside git). `cd` into the project, or check that you're in the repository you think you're in (`git rev-parse --show-toplevel`).

**`cm: port 8888 is already in use`**
Something else is listening on the port you passed with `--port`. Pick another port, or leave out `--port`.

**`cm: reusing running server on port 41873 (run 'cm --stop' first to restart on port 8888)`**
The project's server is already running on a different port. Run `cm --stop`, then `cm --port 8888`.

**`cm: JupyterLab didn't start. Last lines of …log:`**
The server didn't answer within 60 seconds (`cm` tries 3 ports). The printed log lines usually say why: a broken JupyterLab installation, a full disk, or a port problem. Reinstall with `uv tool install --force git+https://github.com/saketatreya/cellmate` if JupyterLab itself fails to import.

**The browser doesn't open**
`cm` opens `http://127.0.0.1:<port>/lab/tree/…` with Python's `webbrowser`. On a machine without a desktop session, or over SSH, nothing opens. Copy the printed URL instead, or use `--no-open`.

**A notebook I created with `cm` disappeared**
It was an *untouched dated notebook*: created by `cm` with no name, never typed into, and closed. `cm` deletes those so they don't pile up. Anything you type into one keeps it forever, and so does using a name (`cm eda`). See [Dated-notebook cleanup](cli.md#dated-notebook-cleanup).

---

## The kernel and environment

**`cm` created a `.venv` I didn't want**
With no environment found, `cm` creates `.venv/` at the project root once. Delete it if you don't want it, and run `cm --no-venv` (cellmate's shared environment) or `cm --python /path/to/env` instead. Activating an environment before running `cm` works too. `cm` never creates a venv in your home directory or `/`.

**`cm: uv sync failed; creating a plain .venv instead`**
Your `pyproject.toml` has a `[project]` table but `uv sync` failed (look at uv's output just above). `cm` falls back to a venv seeded with `ipykernel numpy pandas matplotlib`. Fix the project's dependencies, then run `uv sync` yourself. The kernel uses the same `.venv`.

**`cm: /path/to/python has no ipykernel and uv isn't on PATH to build an overlay`**
Your environment lacks `ipykernel`, and `cm` needs uv to build its overlay instead of installing into your environment. Install uv, or install `ipykernel` into the environment yourself.

**`cm: /path/to/python doesn't run`** or **`… is Python 3.7; cellmate needs 3.8+`**
The chosen interpreter is broken or too old. Pass a different one with `--python`, or deactivate the environment `cm` picked up. Detection order: `--python`, `$VIRTUAL_ENV`, `.venv`/`venv`/`env`, then `$CONDA_PREFIX`.

**The kernel uses the wrong environment**
The kernelspec is rewritten on every `cm` run, but a running kernel keeps the interpreter it started with. Run `cm --stop`, then `cm` again (with the right environment active, or with `--python`). The startup line and the kernel name in the notebook toolbar both show which environment is in use.

**`import mypkg` fails in a notebook**
The kernel's `PYTHONPATH` is the project root, then `src/` (if present). That covers `import mypkg` for both `mypkg/` and `src/mypkg/` layouts. For other layouts, install the project in editable mode (`uv pip install -e .`) into the environment. The `.pth` file editable installs create works through the overlay too.

**I edited a `.py` file but the notebook still runs the old code**
The kernel runs `%autoreload 2`, so functions pick up changes on the next call. But objects created *before* the change (`model = MyNet()`) still hold the old code. Cells that import from a changed file show `src/model.py updated since [4] · Re-run`. Re-run them, or restart the kernel.

---

## Agents

**The model menu says "Claude isn't installed on this machine" (or Antigravity)**
The server couldn't find `claude` or `agy` on its `PATH`. The server inherits the environment of the `cm` run that started it, so if you installed or logged in to the CLI afterwards, restart it: `cm --stop && cm`. Check with `which claude` in the same shell.

**"Listing Antigravity's models…" stays for a while**
`agy acp` takes a few seconds to start a session, and its model list arrives with it. cellmate starts it early when Antigravity is the chosen agent. The list is cached in `$XDG_STATE_HOME/cellmate/catalog.json` for the next time.

**"Antigravity didn't start: …"**
`agy acp` failed to start. Usually you're not logged in: run `agy` in a terminal once. The full error is in `cm --logs`.

**"Couldn't resume the earlier Claude conversation; started a new one."**
The notebook's saved conversation id doesn't exist for this Claude Code installation (you're on another machine, or the CLI cleaned it up). cellmate started a fresh conversation. The cells are all still there, and the agent re-reads them.

**"Started a fresh conversation for this copy of the notebook."**
You opened a notebook whose saved conversation is already in use by another open notebook, typically a copy of it. To keep the two from writing into one conversation, the copy got a fresh one.

**"the agent is still working on the previous request"**
A turn was already running for this notebook. Wait for it, stop it, or queue the next request with `Enter` (the ask line queues while a turn runs).

**A turn ended with "lost the connection to the notebook server"**
The WebSocket dropped: the server stopped, the laptop slept, or a proxy closed the connection. The extension reconnects on its own. Run `cm` if the server has stopped. Cells the agent already ran are in the notebook.

**The agent is stuck**
Click **Stop** in the status strip, or press `I, I`. If Claude doesn't finish within 10 seconds (Antigravity: 15), its process is killed, and the next turn resumes the conversation in a new one.

**Errors mentioning limits or quota**
These come from your subscription. The status bar (and `cm --usage` for Antigravity) shows how much of the 5-hour and weekly windows you've used. Switch agent or model in the model menu, or wait for the reset time shown in the popover.

---

## In the notebook

**"Not connected to the notebook server. If it stopped, run `cm` in a terminal again."**
The server shut down (an hour after the last kernel went away) or was stopped. Run `cm` in the project. A tab that is already open reconnects by itself.

**"This notebook has no kernel running, so nothing can run."**
The notebook's kernel was shut down or never started. Choose a kernel from the toolbar (or **Kernel → Restart Kernel**), then ask again.

**"Claude: Waiting for your OK…" but nothing is asking**
The approval bar is on a cell somewhere else in the notebook, often an early cell the agent is editing during `/clean`. Click **Show** in the status line above the ask line, or in the request's footer, to scroll to it. Cells in a collapsed turn and folded helper cells are opened automatically so the bar and its diff can be seen.

**The turn stopped when I closed the tab (or the laptop slept)**
That's expected: the agent's tools run in the page, which inserts and runs its cells, so a turn can't continue without the notebook's tab. Switching tabs or minimising is fine; closing, reloading or sleeping stops the turn. A cell that was already running keeps running in the kernel. Reopen the notebook and click **Retry** on the request, or send a follow-up; the conversation is still there.

**A cell says "Out of date" but I think it's fine**
The tag means a cell above it redefined or changed a name this cell uses (including in-place changes such as `df["x"] = …`), or a file it read changed on disk, after this cell ran. The output may still happen to be right, but it was computed from the old value. **Re-run** clears the tag. Restarting the kernel clears all tags.

**A finding says "evidence changed"**
A cell the finding cites produced different output from when it was recorded: re-running with another seed, new data, or an edit. Look at the cell (click the finding in the Drawer) and decide whether the finding still holds. If it doesn't, delete it with **×** or ask the agent to record a corrected one. **Evidence gone** means the cell was deleted. Evidence is checked when cells run in that notebook, so a finding from a notebook that isn't open keeps its last status.

**`/paper 1706.03762` says it couldn't fetch the paper**
The server needs to reach `arxiv.org` and `export.arxiv.org`. Check the id, and your network or proxy. You can always download the PDF yourself and drop it on the ask line.

**The agent doesn't get the text of a paper's page**
Page text needs `pdftotext` (poppler: `apt install poppler-utils`, `brew install poppler`) or the `pypdf` package in the server's environment. Without them, the agent is still told which paper and page you mean and reads the PDF itself. Scanned PDFs without a text layer have no text to extract.

**Variables from deleted cells are still there**
Deleting cells doesn't un-run them. After a delete or rewind, click **Restart & Run** in the toast. It restarts the kernel and re-runs the remaining cells. **Check** in the Drawer flags cells that depend on such ghost variables.

**Undo didn't bring back a file**
Undo restores cells, and `.py` files the agent wrote through `write_module`/`edit_module`. It can't undo what approved code did: files deleted or overwritten, packages installed, data uploaded. After a rewind or delete has reverted `.py` files, the toast's **Undo** restores the cells but doesn't re-apply those `.py` changes.

**I deleted a request cell and its answer is still there**
That's deliberate: you may have cut the request in order to paste it somewhere else. The turn is cleared from the agent's context, and a toast offers to delete the answer cells too (and revert any `.py` edits the turn made). To remove a whole turn, use **Delete** on the request instead.

**Run All didn't re-send my requests**
Also deliberate. Request cells render as plain markdown during **Run All** and multi-cell runs, and are never re-sent. To re-ask one, edit it and press `Shift+Enter`, or use **Retry**.

**No desktop notification after a long run**
Notifications only fire when the cell or turn ran for at least `notifyLongRunsSeconds` (default 20) **and** finished while the JupyterLab tab wasn't focused. The browser must also be allowed to show notifications for `127.0.0.1:<port>`. Each server port is a separate site to the browser.

**The rename offer keeps appearing / never appears**
It appears once, after the first answer in a *dated* notebook (`2026-12-22.ipynb`). Choosing **Keep the date** stores that in the notebook. Turn it off everywhere with the `suggestRename` setting.

---

## Research Chat, the Drawer and the status bar

**The chat can't see my notebook**
The **+ notebook** pill in the chat header must be on, and the notebook must be open in this window. Only then does the chat get `<notebook_context>` and its read-only `peek`/`read_notebook` tools. `search_project` works either way.

**Claude usage doesn't show in the status bar**
Claude Code only reports its rate-limit windows during a turn, so they appear after the first Claude turn since the server started. Antigravity's quota is read with `agy usage --json` at startup, after Antigravity turns, and on **Refresh**.

**The Drawer's checkpoints are gone**
Checkpoints are stored per project and notebook path under `$XDG_STATE_HOME/cellmate/projects/…`. Renaming or moving the notebook (or the project) gives it a new, empty timeline. Each notebook keeps its last 20 checkpoints.

---

## Remote machines

**I can't reach the notebook from my laptop**
Run the `ssh -N -L PORT:127.0.0.1:PORT user@host` command that `cm` printed **on your laptop**, then open the printed URL there. Use your SSH alias in place of the address if you have one. If the project's usual port was busy, `cm` picked another one; use the port in the latest output.

**The port changed after a restart**
Over SSH, `cm` prefers a fixed port per project (18800–19799), but falls back to a random one if that port is taken. Pass `--port` to pin it.

---

## FAQ

**Do I need API keys?**
No. cellmate drives the `claude` and `agy` CLIs, which use your existing subscriptions.

**Does it cost anything beyond my subscription?**
No, but turns count against your subscription's usage limits, like any other use of the CLIs.

**Can I use it with only one of the two agents?**
Yes. Verification by the other agent needs both, and everything else works with either.

**Can colleagues without cellmate open my notebooks?**
Yes. They're standard `.ipynb` files with a stock `python3` kernelspec. Request cells are markdown, and cellmate's metadata is ignored elsewhere. See [Notebook format](notebook-format.md).

**Can I run agents in several notebooks at once?**
Yes. Each notebook has its own agent process and conversation. Within one notebook, turns run one at a time, and later requests queue.

**Does the agent see my whole notebook?**
On the first turn of a conversation it gets a one-line-per-cell outline, the lab notes and the project's findings and runs. On every turn it gets the cells you ran since its last turn, the out-of-date cells and the variables in the kernel. It can call `read_notebook` for full cells, and `search_project` to search every notebook in the project. See [What the agent sees](agent-tools.md#what-the-agent-sees-each-turn).

**How do I make the agent forget a dead end?**
Delete the turn, **Rewind here**, or `/rewind`. The conversation is reset, and the next turn starts from the cells that are left. See [Going back](usage.md#going-back-undo-retry-delete-and-rewind).

**Can it edit my source files?**
Only `.py` files, only inside the project, and only through `write_module`/`edit_module`. Edits to files that already existed (and that it didn't create) are shown as a diff for you to accept. It never edits other file types directly, but code you approve in a cell can do anything.

**Can I use it in VS Code or terminal IPython?**
The legacy magics still work there: `%load_ext cellmate`, then `%%claude` or `%%agy` (with `-m MODEL`, `-e EFFORT`, `-c` to copy the code into a new cell, and `--ask` to confirm each block), plus `%claude_reset` and `%claude_code`. They don't have the notebook features (cells as turns, approvals UI, undo, Drawer, chat).

**Does it support R, Julia or other kernels?**
No. cellmate is Python-only: the variable listing, the reproducibility check, out-of-date tracking and module extraction all read Python, and there are no plans for other languages.

**Do I have to keep the tab open while the agent works?**
Yes, the notebook's tab. Other tabs and windows are fine. See *The turn stopped when I closed the tab* above.

**Does it work offline?**
The notebook and kernel do. The agents need their providers, and `/paper` with an arXiv id needs the network. New `.venv`s are seeded from uv's cache first (`--offline`), so they can be created offline if the packages are cached.

**Which JupyterLab versions?**
JupyterLab 4.2 or later, below 5 (installed with cellmate).

---

## Reporting a bug

Include:

- what you did and what happened;
- `cm --logs` output from right after it happened;
- browser console errors (F12 → Console);
- the versions: cellmate (`pyproject.toml`), `claude --version` and/or `agy --version`, your OS, and the browser.

Check that the log doesn't contain anything private before you share it.
