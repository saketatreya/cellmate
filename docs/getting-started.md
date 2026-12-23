# Getting started

This page takes you from nothing installed to a first agent turn you can review, undo and verify. Allow about ten minutes.

## 1. Requirements

| You need | Why | Check |
|---|---|---|
| Linux or macOS | cellmate uses POSIX process groups and signals. Windows isn't supported. | |
| [uv](https://docs.astral.sh/uv/) | Installs cellmate. Also creates project `.venv`s and kernel overlays. | `uv --version` |
| Python 3.10+ | For cellmate itself (uv can download one for you). Your project's kernel only needs Python 3.8+. | |
| Claude Code and/or Antigravity, logged in | The agents. cellmate runs them on your existing subscriptions, with no API keys. | `claude --version`, `agy --version` |
| A browser | JupyterLab runs at `http://127.0.0.1:<port>`. | |

You need at least one of the two agent CLIs. With both installed you also get cross-agent verification: one agent checks the other's work.

To log in, run `claude` (or `agy`) once in a terminal and follow its prompts. cellmate never sees your credentials. It starts the CLIs as subprocesses, and they use their own login.

## 2. Install

```bash
uv tool install git+https://github.com/saketatreya/cellmate
```

This puts two identical commands on your `PATH`: `cm` and `cellmate`. The JupyterLab extension comes prebuilt in the wheel, so installing doesn't need Node.

Check the installation:

```bash
cm --help      # the launcher's options
cm --usage     # Antigravity quota (only if agy is installed and logged in)
```

## 3. Open your first notebook

Go to a project folder (a git repository or any directory) and run `cm`:

```bash
cd ~/research/sales-study
cm
```

Here's what happens:

1. **The project root is found.** It's the git root if you're inside a repository, otherwise the current folder. Everything below it belongs to one project, which gets one JupyterLab server.
2. **A Python environment is chosen for the kernel.** In order: an explicit `--python`, an active virtualenv, a `.venv`/`venv`/`env` folder at the project root, then an active Conda env. If there is none, `cm` creates `.venv/` with uv. If the project has a `pyproject.toml`, it runs `uv sync`; otherwise it installs `ipykernel`, `numpy`, `pandas` and `matplotlib`. This happens only once per project. Details are in [Environment selection](cli.md#kernel-environment-selection).
3. **The project's server starts** in the background (or the running one is reused).
4. **A notebook is created** in the current folder, named after today's date (`2026-12-22.ipynb`, then `-2`, `-3`, …), and opened in your browser.

The terminal prints one line plus the URL:

```text
→ 2026-12-22.ipynb · sales-study/.venv (Python 3.12) · opened in your browser
  http://127.0.0.1:41873/lab?token=3f9c…
```

To open or create a named notebook instead, run `cm eda` (it opens `eda.ipynb`).

## 4. Ask something

At the bottom of the notebook is the **ask line**. Click it, or press `Ctrl/Cmd+Shift+Enter` from anywhere in the notebook. Type a request and press `Enter`:

```text
Load sales.csv and show total revenue by region
```

What you'll see:

- Your request becomes a **request cell**: a markdown cell with a bead in the left margin.
- The agent's code arrives as **ordinary code cells**. They run in your kernel, and their output appears as usual. A vertical **margin thread** connects them to the request.
- What the agent writes between tool calls becomes **markdown note cells**: what a result shows, what looks suspicious, what it decided.
- While the agent works, a status strip above the ask line shows what it's doing and how long it has been working. Click **Stop** (or press `I, I`, the notebook's own interrupt) to stop both the running cell and the agent.
- Quick looks the agent didn't need to keep (such as `df.dtypes` or a shape check) run invisibly through `peek()`. Its reasoning and file reads are filed under **N steps** on the request.

Everything the agent defines stays in your kernel. You can use `sales` in your own next cell straight away.

![A turn: request cell, code, output and note](going-back.png)

## 5. Review the turn

Hover over the request cell to see the controls under it:

| Control | Effect |
|---|---|
| **Collapse** | Folds the intermediate code cells, leaving the concluding note visible (multi-cell turns only). |
| **N steps** | Expands the agent's reasoning, its `peek()` looks (code and output), and the files and pages it read. |
| **Verify with Claude / Antigravity** | The *other* agent audits this turn by running read-only checks in your kernel. |
| **Rewind here** | Keeps everything through this turn and deletes everything below it. |
| **Fork** | Branches the notebook up to this turn into a new `.ipynb` file. |
| **Retry** | Undoes the turn and sends the same request again. |
| **Undo** | Removes the cells the turn added and restores the cells (and `.py` files) it changed. |
| **Delete** | Removes the request and its answer, and clears it from the agent's context. |

Undo, Retry, Delete and Rewind also reset the agent's conversation, so the turns you removed stop steering it. See [Going back](usage.md#going-back-undo-retry-delete-and-rewind).

## 6. Ask about a specific cell

Select a cell and press `Ctrl/Cmd+K`. An ask line opens in that cell's header. "This" and "it" in your request then mean that cell. If the agent only changes the cell, the change shows up as a diff inside the cell, with no extra request cell. Press `Alt+Enter` to accept and run it, or `Alt+Backspace` to reject it.

To ask about several cells at once, select them first (`Shift+↓` in command mode).

## 7. Approvals

Ordinary analysis runs straight away. The agent stops and waits for **Run** or **Skip** before code that runs shell commands (other than read-only ones like `ls` or `nvidia-smi`), deletes or moves files, installs packages, or overwrites a file it didn't create. It also stops before editing or deleting your cells, or editing an existing `.py` file. You can edit the proposed code before you click Run, and if you Skip you can give a reason, which is passed back to the agent. Every category can be switched off in Settings. See [Security & approvals](security.md).

## 8. After the first turn

- **Rename suggestion:** after the first answer in a dated notebook, cellmate offers a name based on your request (`2026-12-22-sales-revenue.ipynb`). Choose **Rename**, **Another name** or **Keep the date**.
- **Run `cm` again** in the same project and a new notebook opens as a tab in the JupyterLab window you already have, without starting another server.
- **Untouched dated notebooks are cleaned up.** If you ran `cm` and never typed into the notebook, the next `cm` deletes it once it's closed. Named notebooks are never deleted.
- **The server stops by itself** an hour after the last kernel goes away. `cm --stop` stops it now.
- **When the notebook gets messy**, type `/clean`. The agent removes dead ends, scratch cells and your request cells, adds headings, and orders the cells to run top to bottom. One **Undo** puts it all back. See [Cleaning up a notebook](usage.md#cleaning-up-a-notebook-clean).

## 9. Updating and uninstalling

```bash
uv tool upgrade jupyterlab-cellmate     # update
uv tool uninstall jupyterlab-cellmate   # uninstall
```

If you installed cellmate before the package was renamed from `cellmate`, run `uv tool uninstall cellmate` first, then install it again.

Uninstalling leaves cellmate's state behind. Delete it by hand if you want it gone:

```bash
rm -rf ~/.local/state/cellmate ~/.local/share/cellmate   # (or under $XDG_STATE_HOME / $XDG_DATA_HOME)
```

Project `.venv` folders that `cm` created are ordinary virtualenvs. They stay until you delete them.

## Next

- [User guide](usage.md): the complete manual, every feature step by step.
- [Recipes](recipes.md): workflows for common research tasks.
- [Troubleshooting](troubleshooting.md): if something didn't work.
