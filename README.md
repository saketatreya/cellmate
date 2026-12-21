# cellmate

A research notebook with an agent built in. Type `cm` in any project and a
new notebook opens in JupyterLab, running on that project's Python. Ask Claude
(Claude Code) or Antigravity on the line at the end of the notebook—or press
Ctrl/Cmd+K right on a cell; paste equations or plots, `@`-mention files,
variables or earlier notebooks, and queue follow-ups while long GPU runs
execute. The agent's code arrives as ordinary cells along a thread in the
margin, and changes to your own cells show as inline diffs inside them.

Both agents run on your own subscriptions through their CLIs, not on API
billing.

![a notebook with an Antigravity turn](docs/notebook.png)

## Start

```
cm               # new notebook (2026-12-21.ipynb, then -2, -3 …) in this folder
cm eda           # open or create eda.ipynb
cm --fork eda    # branch eda.ipynb into a new notebook (optional --up-to CELL)
cm --check [nb]  # audit reproducibility, ghost variables and out-of-order runs
cm --export md eda  # distill eda.ipynb to a clean Markdown report (or `py` script)
cm --list        # notebooks in this project with summaries and open status
cm --search Q    # search requests, notes, code, outputs and lab notes
cm --port 8888   # pin the server port (automatic over SSH, with tunnel hint)
cm --status      # running notebook servers
cm --logs        # recent server log output for this project
cm --stop [all]  # stop this project's server (or every one)
```

- One JupyterLab server runs per project (the git root, or the current folder),
  in the background; `cm` returns at once. A second `cm` reuses it and opens
  the notebook as a new tab in the window you already have. Over SSH, `cm`
  picks a stable per-project port and prints the `ssh -N -L` forward command.
- The kernel is the project's environment: an active venv, `.venv`/`venv`/`env`,
  an active conda env (including `base`), or `--python PATH`. If that
  environment has no ipykernel, a small overlay supplies it without touching
  the project. With no environment at all, a shared one with numpy, pandas and
  matplotlib is used, and `cm` says so.
- Notebooks save a plain `python3` kernel, so they open anywhere: GitHub,
  VS Code, a colleague's machine. There, requests (and any pasted images,
  stored as standard `nbformat` attachments) show as ordinary markdown.
- A dated notebook you never typed into is deleted the next time `cm` runs.

## In the notebook

| | |
|---|---|
| **Ask & `/`** | Type on the line at the end of the notebook (`Ctrl/Cmd+Shift+K` jumps to it) and press Enter (`Shift+Enter` for a new line, `Alt+↑/↓` for earlier requests). Type `/` for research commands (`/verify`, `/paper`, `/ablate`, `/clean`, `/distill`, `/fork`, `/export`, `/drawer`, `/reset`). Pick the agent, model and effort/thinking level from the chip inside it. |
| **Images & `@`** | Paste or drop images (paper equations, diagrams, reference plots) directly into the ask line. Type `@` to autocomplete kernel variables (`@model`, `@df`), cells (`@[4]`), project files (`@src/train.py`), or prior notebooks (`@2026-12-20-baseline.ipynb`, whose digest is included automatically). |
| **On a cell** | `Ctrl/Cmd+K` opens an ask line on the current cell (or across several selected cells in command mode). Changes to that cell appear as a diff inside its editor to **Accept and run** or **Reject**; code edited after running shows an `Edited since [N]` reminder. Every error gets **Fix with Claude/Antigravity** and **Ask about it** buttons. |
| **In a cell** | In command mode, press `P` to turn a cell into a request, write it, and press `Shift+Enter`. Edit a request you already sent and press `Shift+Enter` to redo it. |
| **Long runs & queue** | While a cell or turn runs, the ask line stays open so you can queue the next step; browser tab titles show live status (`●`, `?`, `✓`, `!`). Model reasoning and quick `peek` checks live under `N steps` on the request, and `ask_researcher` questions render as clickable choice chips. |
| **After a turn** | **Collapse** folds intermediate code cells into the request while keeping its conclusion note visible. **Verify with Antigravity / Claude** asks the *other* agent to peer-review shapes, leakage, NaNs and assumptions in the live kernel via `peek()`. **Fork** branches the notebook up to that turn into a new tab. **Undo** reverses added, edited, moved or deleted cells; **Retry** undoes and asks again. |
| **Research Drawer** | `Ctrl/Cmd+Shift+L` toggles a compact right-side drawer (closed by default) with **Check** (AST + live kernel reproducibility doctor), **Fork**, **Report `.md`** / **Script `.py`** distillation, **Turns & Outline**, **Pinned Results** (`Pin` any plot or table to keep it beside you as you scroll), and shared **Project Lab Notes** (`RESEARCH.md` or `.cellmate/notes.md`). |
| **Context & usage** | Each request sends active GPU VRAM, tensor/module shapes, devices, parameter counts and NaN flags, stale-edited cells, and cells run since the last turn. The status bar shows live GPU VRAM/utilization (or system RAM), Claude rate-limit usage, and the active notebook's Antigravity context use. |

Run All never sends requests to an agent; request cells are just markdown.

## Asking before risky code

Most code runs immediately. The agent waits for your OK (Run / Skip, with an
optional reason that goes back to it) when its code would

- run shell commands (`!…`, `%%bash`, `subprocess`, `os.system`), apart from
  read-only ones like `ls`, `head`, `git log`, `nvidia-smi`;
- delete or move files;
- install packages;
- overwrite a file that already exists (and that the agent didn't create), or
  write to a computed path that can't be checked statically;
- change or delete one of **your** cells, shown inline to accept or reject.

![an inline edit waiting for approval](docs/fix-approval.png)

You can edit the proposed code directly in the cell before pressing Run or
Accept. Settings → Cellmate turns each category off.

This is a best-effort reading of the code, not a sandbox. Claude Code is
limited to read-only tools of its own (Read, Glob, Grep, web search) plus the
notebook. **Antigravity's own shell commands are refused, but its CLI edits
files without asking anything first**, so it can't be gated: it is told to
work only through notebook cells, and any direct file change it makes is
flagged in red on the request's steps.

## Install

Needs [uv](https://docs.astral.sh/uv/), and `claude` (Claude Code) and/or
`agy` (Antigravity) on PATH and logged in.

```
git clone https://github.com/saketatreya/cellmate && cd cellmate
uv tool install .           # puts cm on PATH
```

## Develop

```
uv venv && source .venv/bin/activate && uv pip install -e '.[test]'
cd labextension && jlpm install && jlpm run build:prod && jlpm test
mkdir -p ../.venv/share/jupyter/labextensions
ln -sfn "$PWD/../src/cellmate/labextension" ../.venv/share/jupyter/labextensions/cellmate
cd .. && pytest                                  # fake claude/agy CLIs in tests/fakes
```

The pieces: `cli.py` (launcher, `--fork`/`--check`/`--export`, `--list`/`--search`,
SSH port hints), `server/` (jupyter_server extension: the WebSocket the notebooks
use, an MCP endpoint the agent CLIs call for notebook tools, model discovery from
the CLIs, `doctor.py` reproducibility analyzer, `export.py` Markdown/Python
distiller, hardware telemetry, adapters for `claude -p` stream-json and `agy acp`,
and the risk check), and `labextension/` (multimodal ask line with `@`-mentions,
`/` commands and prompt queue, inline cell prompts and CodeMirror merge diffs,
collapsible margin threads, choice chips, cross-agent verification, right-side
Research Drawer, and the notebook tools).

The v2 cell magics still load with `%load_ext cellmate` (`%%claude`,
`%%agy`) for terminal IPython or VS Code, but are no longer developed.
