# Configuration

- [Settings](#settings)
- [Per-notebook choices](#per-notebook-choices)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Command palette](#command-palette)
- [JupyterLab defaults cellmate changes](#jupyterlab-defaults-cellmate-changes)
- [The agent CLIs](#the-agent-clis)
- [Files and directories](#files-and-directories)
- [Environment variables](#environment-variables)
- [Resetting things](#resetting-things)

---

## Settings

Open **Settings → Settings Editor → Cellmate**. Use the form, or switch to the JSON editor and paste overrides. Changes take effect immediately, with no reload. Like every JupyterLab setting, they're stored per user in `~/.jupyter/lab/user-settings/cellmate/plugin.jupyterlab-settings`, so they apply to all your projects.

| Setting | Type | Default | Effect |
|---|---|---|---|
| `agent` | `"claude"` \| `"agy"` | `"claude"` | The agent for notebooks that don't have a saved choice yet. |
| `claudeModel` | string | `""` | Default Claude model id (`opus`, `sonnet`, `claude-opus-5-5`, …). Empty means your Claude Code default. |
| `claudeEffort` | `""`, `low`, `medium`, `high`, `xhigh`, `max` | `""` | Default Claude `--effort`. Empty means your Claude Code default. |
| `agyModel` | string | `""` | Default Antigravity model family (for example `gemini-4-neon`). Empty means Antigravity's default. |
| `agyEffort` | string | `""` | Default Antigravity thinking level (`low`, `medium`, `high`, `xhigh`, as the model offers). Empty means Antigravity's default. |
| `askBefore.shell` | boolean | `true` | Pause before code that runs shell commands. Read-only commands such as `ls`, `cat`, `nvidia-smi` or `git status` never pause. |
| `askBefore.delete` | boolean | `true` | Pause before code that deletes, moves, renames or truncates files. |
| `askBefore.install` | boolean | `true` | Pause before package installs and removals (`pip`, `uv`, `conda`, `mamba`, `apt`, `brew`, `npm`, …, plus `%pip`/`%conda`). |
| `askBefore.overwrite` | boolean | `true` | Pause before code that overwrites an existing file the agent didn't create, or writes to a path that can't be worked out statically. |
| `askBefore.editMyCells` | boolean | `true` | Show edits to *your* cells (cells the current turn didn't create) as a diff to accept or reject, and ask before deleting them. |
| `askBefore.editProjectFiles` | boolean | `true` | Show edits to existing project `.py` files (that the agent didn't create in this session) as a diff to accept or reject. |
| `planFirst` | `"auto"` \| `"always"` \| `"never"` | `"auto"` | When the agent proposes a plan with a prediction and waits for your go-ahead: before expensive or open-ended work (`auto`), before every request (`always`), or only when you ask with `/plan` (`never`). |
| `suggestRename` | boolean | `true` | After the first answer in a dated notebook, offer a descriptive name. |
| `notifyLongRunsSeconds` | number | `20` | A cell or agent turn that runs at least this many seconds and finishes while the JupyterLab tab is in the background sends a desktop notification. `0` turns this off. |

Example (JSON editor):

```json
{
  "agent": "agy",
  "claudeModel": "sonnet",
  "claudeEffort": "high",
  "askBefore": { "shell": false, "install": true },
  "notifyLongRunsSeconds": 60
}
```

`askBefore` entries you leave out keep their defaults. Turning one off lets that kind of code run without pausing: the approval bar never appears for it. Some protections don't depend on these settings:

- `peek()` is refused on the server for any risky code.
- Request cells can't be edited or deleted by the agent.
- The agent can only write `.py` files inside the project.

See [Security & approvals](security.md).

---

## Per-notebook choices

The model chip at the right end of the ask line opens a menu listing each installed agent, its models, and its effort or thinking levels. The list comes from the CLIs themselves, so new models appear without a cellmate update. What you pick is saved **in the notebook** (metadata `cellmate.agent` and `cellmate.models`). Each notebook remembers its own choice, separately for each agent, and the settings above are only the defaults for notebooks with no choice yet.

**New conversation** in the same menu (or `/reset`, or the *Start a new agent conversation* command) forgets the agent conversations saved in this notebook. Cells and kernel state stay as they are.

---

## Keyboard shortcuts

| Keys | Where | Command id | Action |
|---|---|---|---|
| `Ctrl/Cmd+K` | Notebook | `cellmate:ask` | Ask about the active cell or the selected cells, on a line in the cell header |
| `P` | Notebook, command mode | `cellmate:to-prompt` | Turn the active cell into an editable request cell |
| `Ctrl/Cmd+Shift+Enter` | Notebook | `cellmate:focus` | Focus the ask line at the end of the notebook |
| `Ctrl/Cmd+Shift+Y` | Anywhere | `cellmate:drawer` | Toggle the Research Drawer |
| `Ctrl/Cmd+Shift+O` | Anywhere | `cellmate:chat` | Toggle Research Chat |

These keys are built in and can't be rebound:

| Keys | Where | Action |
|---|---|---|
| `Enter` / `Shift+Enter` | Ask line | Send (or queue while a turn runs) / new line |
| `Alt+↑` / `Alt+↓` | Ask line | Previous / next request from history |
| `@`, `/` | Ask line | Mention autocomplete / slash commands (`↑`/`↓`, `Enter` or `Tab` to pick) |
| `Esc`, or `↑` in an empty ask line | Ask line | Back to the notebook in command mode |
| `Alt+Enter` (or `Ctrl/Cmd+Enter`) in the waiting cell or an ask line | Pending diff or risky run | Accept (and run) |
| `Alt+Backspace` in the waiting cell or an ask line | Pending diff or risky run | Reject or skip |
| `1`–`6` | Choice chips showing | Pick that option |
| `Alt`+drag | Over a figure | Crop a region and ask about it |
| `Shift+Enter` | Request cell (edit mode) | Send it; on an already-answered request, undo the old answer and ask again |
| `I, I` | Notebook, command mode | Interrupt the kernel **and** stop the agent |

The approval keys work only from the waiting cell (focused, or selected in command mode) or from an ask line. Elsewhere `Alt+Enter` keeps its JupyterLab meaning (run the selected cell and insert one below), so it can never approve a change you aren't looking at.

`Ctrl/Cmd+Shift+Y` and `Ctrl/Cmd+Shift+O` also work while focus is in the ask line, the Drawer or the chat input.

To rebind, open **Settings → Settings Editor → Keyboard Shortcuts** (JSON), and in `shortcuts` disable the default and add your own:

```json
{
  "shortcuts": [
    { "command": "cellmate:ask", "keys": ["Accel K"], "selector": ".jp-Notebook", "disabled": true },
    { "command": "cellmate:ask", "keys": ["Accel ;"], "selector": ".jp-Notebook" }
  ]
}
```

---

## Command palette

All of these are in the command palette (`Ctrl/Cmd+Shift+C`) under **Cellmate**, with the labels shown:

| Command id | Label |
|---|---|
| `cellmate:ask` | Ask the agent about this cell |
| `cellmate:to-prompt` | Turn this cell into a request to the agent |
| `cellmate:focus` | Ask the agent for the next step |
| `cellmate:stop` | Stop the agent |
| `cellmate:reset` | Start a new agent conversation |
| `cellmate:fork` | Fork notebook from active cell |
| `cellmate:checkpoint` | Save notebook checkpoint snapshot |
| `cellmate:extract` | Extract active cell functions/classes to .py module |
| `cellmate:rewind` | Rewind notebook & agent context to active cell |
| `cellmate:clean-up` | Clean up notebook (remove dead ends, tidy, keep results) |
| `cellmate:audit` | Check notebook reproducibility |
| `cellmate:drawer` | Toggle Cellmate Research Drawer |
| `cellmate:chat` | Toggle Cellmate Research Chat |

Running JupyterLab's own *Interrupt Kernel* command (toolbar ■, `I, I`, or the Kernel menu) also stops the agent if it is working.

---

## JupyterLab defaults cellmate changes

The wheel installs `share/jupyter/lab/settings/overrides.d/cellmate.json`, which changes two JupyterLab defaults:

- **Adaptive theme** is on, so JupyterLab follows your system's light or dark mode.
- **News and update checks** are off, so there are no "check for updates?" pop-ups.

These are only defaults. Change them in the Settings Editor as usual. The server is started with `--LabApp.check_for_updates_class=jupyterlab.NeverCheckForUpdate` for the same reason.

The server extension is turned on by `etc/jupyter/jupyter_server_config.d/cellmate.json` (`{"ServerApp": {"jpserver_extensions": {"cellmate": true}}}`). Any JupyterLab started from cellmate's environment, not just `cm`, loads it.

---

## The agent CLIs

cellmate uses your installed `claude` and `agy` as they are. Their login, subscription and default model are yours. A few things are fixed for notebook sessions:

- **Claude Code** runs as `claude -p --input-format stream-json --output-format stream-json` with `--strict-mcp-config`. Only cellmate's `notebook` MCP server is loaded; your own Claude Code MCP servers are not. Built-in tools are limited to `Read`, `Glob`, `Grep`, `WebSearch` and `WebFetch`, and cellmate adds its own instructions with `--append-system-prompt`. `--model` and `--effort` come from the model menu.
- **Antigravity** runs as `agy acp`. cellmate grants its permission requests for reading, searching, fetching and thinking, and refuses everything else, such as terminal commands.
- Both get a cleaned environment. Variables that would tie them to a Claude Code session the server happened to be started from (`CLAUDECODE`, `CLAUDE_CODE_*SESSION*` and similar) are removed. `MCP_TOOL_TIMEOUT` is set to 7 days, because long training cells are normal.

Details are in [Agent tools & context](agent-tools.md) and [Security](security.md).

---

## Files and directories

### In your project

| Path | Written by | What |
|---|---|---|
| `*.ipynb` | you, `cm`, Fork, `Open as notebook` | Notebooks. See [Notebook format](notebook-format.md). |
| `.venv/` | `cm`, first run only | The project's kernel environment, if there wasn't one. Contains its own `.gitignore`. |
| `RESEARCH.md` or `.cellmate/notes.md` | Lab notes in the Drawer, the agent's `log_finding` | Shared research notes. `RESEARCH.md` is used if it exists at the root; otherwise `.cellmate/notes.md`. |
| `.cellmate/runs.jsonl` | the agent's `log_run`; **×** in the Drawer's Runs | The run registry: one JSON record per line with name, metrics, config, notebook, cell, time, agent and git commit. |
| `.cellmate/findings.jsonl` | the agent's `log_finding`; evidence checks; **×** in the Drawer's Findings | Findings: note, kind, notebook, evidence (cell id and output fingerprint) and status (`current`, `changed`, `gone`). |
| `papers/*.pdf` | `/paper <arXiv id>`, **Add** in the Drawer, PDFs dropped on the ask line, you | Papers you can `@`-mention. |
| `.cellmate/papers.json` | the same | What cellmate knows about each paper: title, authors, year, pages, arXiv id and link. |
| `helpers/<notebook>_helpers.py` | Extract to .py | Companion module (for example `helpers/nb_2026_12_22_helpers.py` for `2026-12-22.ipynb`). |
| `src/…/*.py`, other `.py` | the agent (`write_module`/`edit_module`), Extract, `/modularize` | Project modules. |
| `<stem>-report.md`, `<stem>-report_figures/` | Export Markdown | Report and its figures. |
| `<stem>.py` | Export Python | `# %%` script. |
| `<name>-driver.ipynb` | `/modularize` | The clean driver notebook. |

The files under `.cellmate/` and `papers/` are plain text and PDFs, meant to travel with the project: commit them if you want your findings, runs and papers shared, or add them to `.gitignore`. cellmate keeps everything else (chats, checkpoints, the model list, server state) **outside** the project, so it never shows up in `git status`.

### State: `$XDG_STATE_HOME/cellmate/` (default `~/.local/state/cellmate/`)

| Path | What |
|---|---|
| `servers/<slug>.json` | Running server for a project: pid, port, token, root, log path. Mode `0600`. |
| `logs/<slug>.log`, `logs/<slug>.log.1` | Server log (JupyterLab and cellmate), rotated past 5 MB. |
| `created.json` | Dated notebooks `cm` created and may clean up. |
| `opening.json` | Notebooks opened in the last few seconds (protects them from cleanup while the browser starts). |
| `catalog.json` | The last model list each agent's CLI reported, so the menu fills in instantly. |
| `projects/<name>-<hash>/chats.json` | Research Chat tabs: title, agent conversation ids, and the last 60 messages each. |
| `projects/<name>-<hash>/checkpoints/<stem>-<hash>.json` | Checkpoints for one notebook: the last 20 full snapshots. |

### Data: `$XDG_DATA_HOME/cellmate/` (default `~/.local/share/cellmate/`)

| Path | What |
|---|---|
| `projects/<slug>/kernels/python3/kernel.json` | The project's kernelspec. It shadows `python3` for this project's server only. |
| `projects/<slug>/overlay/` | The `ipykernel` overlay venv, only if your environment lacks `ipykernel`. |
| `.v3` | Marker that the migration from cellmate v2 has run. |

The two kinds of project directory name differ:

- `<slug>` (servers, logs, data) is `<folder>-<6 hex of sha1(root)>`.
- `<name>-<hash>` (chats, checkpoints) is `<folder>-<10 hex of sha1(root)>`.

Both are derived from the project root's absolute path. Moving or renaming the project therefore starts fresh chats, checkpoints and kernelspec. The notebooks and their saved conversations move with the project.

### Temporary

Each Claude Code process gets a private temp directory `cellmate-*` containing `mcp.json` (mode `0600`), which holds the notebook's MCP URL. It's deleted when the agent closes.

---

## Environment variables

| Variable | Read by | Effect |
|---|---|---|
| `XDG_STATE_HOME`, `XDG_DATA_HOME` | `cm`, server | Where cellmate keeps state and data (see above). |
| `VIRTUAL_ENV`, `CONDA_PREFIX`, `CONDA_DEFAULT_ENV` | `cm` | Kernel environment detection. |
| `PYTHONPATH`, `JUPYTER_PATH` | `cm` | Kept, after cellmate's own entries. |
| `SSH_CONNECTION`, `SSH_CLIENT` | `cm` | SSH mode: no browser, stable port, tunnel hint. |
| `CELLMATE_ROOT` | server | Set by `cm`: the project root. |
| `MCP_TOOL_TIMEOUT` | agent CLIs | Set by cellmate to 7 days for agent processes. |
| `CELLMATE_ARXIV_URL`, `CELLMATE_ARXIV_API` | server | Where `/paper` downloads PDFs (default `https://arxiv.org`) and reads metadata (default `https://export.arxiv.org/api/query`). Point them at a mirror, or at a local stand-in for tests. |

---

## Resetting things

| To… | Do |
|---|---|
| Re-read the model lists | Delete `$XDG_STATE_HOME/cellmate/catalog.json`. They are re-read from the CLIs anyway at each server start (Claude) and agent session start (Antigravity). |
| Forget a notebook's agent conversation | **New conversation** in the model menu, or `/reset`. |
| Drop all checkpoints of a project | Delete `$XDG_STATE_HOME/cellmate/projects/<name>-<hash>/checkpoints/`. |
| Drop all chat tabs of a project | Close them in the chat panel, or delete `…/projects/<name>-<hash>/chats.json` while the server is stopped. |
| Rebuild the kernel overlay | Delete `$XDG_DATA_HOME/cellmate/projects/<slug>/overlay/` and run `cm`. |
| Switch the kernel to another environment | `cm --stop`, then `cm --python /path/to/env` (or activate the env and run `cm`). The kernelspec is rewritten on every `cm` run. Stopping the server first makes sure every kernel starts from the new one. |
| Start completely fresh | `cm --stop all`, then delete `~/.local/state/cellmate` and `~/.local/share/cellmate`. |
