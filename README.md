# claude-cell

A research notebook with an agent built in. Type `cnb` in any project and a
new notebook opens in JupyterLab, running on that project's Python. Ask Claude
(Claude Code) or Gemini (Antigravity) for something in the box at the bottom;
the agent's code arrives as ordinary cells that run in your kernel, right below
your request, with their outputs, followed by a short note on what it found.

Both agents run on your own subscriptions through their CLIs, not on API
billing.

![a notebook with an Antigravity turn](docs/notebook.png)

## Start

```
cnb               # new notebook (2026-12-21.ipynb, then -2, -3 …) in this folder
cnb eda           # open or create eda.ipynb
cnb --status      # running notebook servers
cnb --stop [all]  # stop this project's server (or every one)
```

- One JupyterLab server runs per project (the git root, or the current folder),
  in the background; `cnb` returns at once. A second `cnb` reuses it and opens
  the notebook as a new tab in the window you already have.
- The kernel is the project's environment: `.venv`, `venv`, the active venv or
  conda env, or `--python PATH`. If that environment has no ipykernel, a small
  overlay supplies it without touching the project. With no environment at all,
  a shared one with numpy, pandas and matplotlib is used, and `cnb` says so.
- Notebooks save a plain `python3` kernel, so they open anywhere: GitHub,
  VS Code, a colleague's machine. There, requests show as ordinary markdown.
- A dated notebook you never typed into is deleted the next time `cnb` runs.

## In the notebook

| | |
|---|---|
| **Ask** | Type in the box at the bottom and press Enter (Shift+Enter for a new line). Pick the agent and model next to it. |
| **About a cell** | Ctrl/Cmd+K attaches the current cell ("about cell [7]"). Every error gets **Fix with Claude** and **Ask about it…** buttons. |
| **In a cell** | In command mode, press P to turn a cell into a request, write it, and press Shift+Enter. Edit a request you already sent and press Shift+Enter to redo it. |
| **While it works** | Code cells appear and run live. Quick looks (`df.dtypes` and the like) don't clutter the notebook: they're listed under "N steps" on the request. **Stop** (or the composer's Stop) interrupts the running cell and the agent. |
| **After** | **Undo** removes the cells a turn added and restores cells it edited, outputs included (variables it set stay in the kernel). **Retry** is Undo, then ask again. |
| **Context** | Each request tells the agent what you ran and changed since its last turn (code, outputs, errors), what's in the kernel, and whether it restarted. The conversation resumes when you reopen the notebook. |
| **Usage** | The status bar shows your Claude 5-hour and weekly usage, and Antigravity's context use. |

Run All never sends requests to an agent; request cells are just markdown.

## Asking before risky code

Most code runs immediately. The agent waits for your OK (Run / Skip, with an
optional reason that goes back to it) when its code would

- run shell commands (`!…`, `%%bash`, `subprocess`, `os.system`), apart from
  read-only ones like `ls`, `head`, `git log`, `nvidia-smi`;
- delete or move files;
- install packages;
- overwrite a file that already exists (and that the agent didn't create);
- change one of **your** cells, which is shown as a diff to accept or reject.

![an edit waiting for approval](docs/fix-approval.png)

You can edit the proposed code before pressing Run. Settings → Claude Cell
turns each category off.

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
git clone https://github.com/saketatreya/claude-cell && cd claude-cell
uv tool install .           # puts cnb on PATH
```

## Develop

```
uv venv && uv pip install -e '.[test]'
cd labextension && jlpm install && jlpm build   # the prebuilt extension lives in src/claude_cell/labextension
ln -sfn "$PWD/../src/claude_cell/labextension" ../.venv/share/jupyter/labextensions/claude-cell
cd .. && .venv/bin/pytest                        # fake claude/agy CLIs in tests/fakes
```

The pieces: `cli.py` (launcher), `server/` (jupyter_server extension: the
WebSocket the notebooks use, an MCP endpoint the agent CLIs call for notebook
tools, adapters for `claude -p` stream-json and `agy acp`, and the risk check),
and `labextension/` (composer, request and agent cells, approvals, and the
notebook tools, which run in the browser on the live notebook).

The v2 cell magics still load with `%load_ext claude_cell` (`%%claude`,
`%%agy`) for terminal IPython or VS Code, but are no longer developed.
