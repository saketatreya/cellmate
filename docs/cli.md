# `cm` command reference

`cm` (also installed as `cellmate`) opens notebooks, manages the per-project JupyterLab server, and gives terminal access to project notebooks and lab notes.

```text
cm [NAME] [--python PATH] [--no-venv] [--port PORT] [--no-open]
cm --fork SOURCE [NAME] [--up-to N]
cm --list | --search QUERY | --check [NOTEBOOK] | --export md|py NOTEBOOK [-o PATH]
cm --status | --logs | --stop [all] | --usage
```

- [Opening notebooks](#opening-notebooks)
- [Options](#options)
- [Kernel environment selection](#kernel-environment-selection)
- [The project server](#the-project-server)
- [Dated-notebook cleanup](#dated-notebook-cleanup)
- [Remote machines over SSH](#remote-machines-over-ssh)
- [Project commands](#project-commands)
- [Server administration](#server-administration)
- [Which command wins](#which-command-wins)
- [Exit status](#exit-status)
- [Environment variables](#environment-variables)

---

## Opening notebooks

```bash
cm                    # a new dated notebook in the current folder: 2026-12-22.ipynb, then -2, -3 …
cm eda                # open eda.ipynb in the current folder, creating it if needed
cm exp/vit            # open exp/vit.ipynb (folders are created as needed)
cm eda.ipynb          # same as `cm eda`
cm ~/research/x/eda   # absolute paths work too, as long as they're inside the project
```

The project is the git repository you're in, or the current folder outside one. `cm` won't open a notebook when that is your home folder or `/` (cellmate watches the whole project folder, so it must be a real project); a dotfiles repository at your home folder doesn't count as the project for the folders below it. The folder must be writable. Two `cm` runs in one project at the same moment take turns, so they share one server.

- **The project** is the git root of the current folder (`git rev-parse --show-toplevel`), or the current folder itself outside git. A notebook outside the project is refused with `cm: … is outside this project (…); run cm from its folder`.
- **New notebooks** have a single empty code cell and a stock `python3` kernelspec, so they open anywhere.
- **Dated notebooks** (no `NAME`) are tracked so that untouched ones can be cleaned up later (see [Dated-notebook cleanup](#dated-notebook-cleanup)). **Named notebooks** are never tracked or deleted.
- **Where it opens:** if a JupyterLab window for this project is open and its tab is visible, `cm` asks it to open the notebook as a new tab (`POST /cellmate/open`, which waits up to 2 seconds for an answer). Otherwise it opens a new browser tab at `http://127.0.0.1:<port>/lab/tree/<path>?token=…`.

The result is one line plus the server URL:

```text
→ eda.ipynb · sales-study/.venv (Python 3.12) · opened in your JupyterLab window
  http://127.0.0.1:41873/lab?token=3f9c…
```

The middle part describes the kernel environment. Examples: `sales-study/.venv (Python 3.12)`, `conda env torch (Python 3.11)`, `/opt/envs/ml (Python 3.12)`, or `no venv in sales-study: shared env with numpy, pandas, matplotlib (Python 3.13)`. The last part is `opened in your JupyterLab window`, `opened in your browser`, `remote SSH session`, or nothing with `--no-open`.

---

## Options

| Option | Meaning |
|---|---|
| `NAME` | Notebook to open or create. `.ipynb` is added if missing. Relative to the current folder. |
| `--python PATH` | Use this interpreter for the kernel instead of auto-detecting. `PATH` may be a `python` binary or an environment directory (`bin/python` is appended). A virtualenv's `bin/python` symlink is kept as given, so its `pyvenv.cfg` applies. |
| `--no-venv` | Don't create a project `.venv` when no environment is found. Use cellmate's own environment instead. |
| `--port PORT` | Start this project's server on `PORT`. Fails if the port is in use. If the server is already running on another port, `cm` says so and reuses it (`cm --stop` first to move it). |
| `--no-open` | Don't open a browser. Just print the URL. |
| `-l`, `--list` | List the project's notebooks. |
| `-s`, `--search QUERY` | Search findings, runs, lab notes and notebooks. |
| `--check [NOTEBOOK]` | Run the reproducibility doctor on one notebook, or on all of them. |
| `--export md\|py` | Export the notebook given as `NAME` to a Markdown report or a Python script. |
| `-o`, `--output PATH` | With `--export`: the output file. |
| `--fork SOURCE` | Copy `SOURCE.ipynb` into a new notebook (`NAME`, or `<source>-fork`) and open it. |
| `--up-to N` | With `--fork`: keep only the first `N` cells. |
| `--status` | List running cellmate servers. |
| `--usage` | Print Antigravity's quota. |
| `--logs` | Print the last 60 lines of this project's server log. |
| `--stop [all]` | Stop this project's server, or every cellmate server. |
| `--version` | Print cellmate's version. |
| `-h`, `--help` | Help. |

---

## Kernel environment selection

Every `cm` run that opens a notebook writes the project's kernelspec, then reuses or starts the server. The kernel's Python is chosen in this order:

1. **`--python PATH`**, if given.
2. **An active virtualenv**: `$VIRTUAL_ENV/bin/python`.
3. **A project virtualenv**: `.venv/`, `venv/` or `env/` at the project root, checked in that order.
4. **An active Conda environment**: `$CONDA_PREFIX/bin/python`. A named env (`$CONDA_DEFAULT_ENV` other than `base`) always counts. `base` counts only if it is the active env.
5. **A new project `.venv`**, created on first run. It is skipped with `--no-venv` or `--python`, when uv isn't on `PATH`, and when the project root is your home directory or `/`.
   - If `pyproject.toml` has a `[project]` table, `cm` runs `uv sync` in the project root. It prints `cm: initializing .venv from pyproject.toml (once)...` and shows uv's own progress. There's no timeout, because a repository that pins PyTorch can take minutes. If `uv sync` fails, `cm` prints `uv sync failed; creating a plain .venv instead` and continues with the next step.
   - Otherwise (or after a failed sync), `cm` runs `uv venv --allow-existing --python <cellmate's python> .venv`. It then installs `ipykernel numpy pandas matplotlib`, first with `--offline` (straight from uv's cache), and online if that fails. If both fail (offline with a cold cache), or you press Ctrl-C, the half-made `.venv` is removed, so the next `cm` tries again, and this run uses cellmate's own environment.
   - A `requirements.txt` isn't installed automatically; `cm` prints the `uv pip install -r requirements.txt` command to run.
   - `uv sync` writes a `uv.lock` next to `pyproject.toml` if there wasn't one; commit it or add it to `.gitignore`.
   - uv hard-links or reflinks packages from its cache when the cache is on the same filesystem, so a new venv costs little disk. Across filesystems it copies them (roughly 150 MB for the seed packages).
   - uv writes `.venv/.gitignore`, so the venv never shows up in `git status`.
6. **cellmate's own environment**, if none of the above applies. It has `numpy`, `pandas`, `matplotlib` and `ipykernel`. The startup line says `no venv in <project>: shared env …`.

Then:

- **Probing:** the chosen Python is run once to read its version and check for `ipykernel`. If it doesn't run, `cm` exits with `cm: <python> doesn't run`. Python older than 3.8 is refused.
- **Overlay when `ipykernel` is missing:** `cm` never installs into your environment. Instead it builds a small overlay venv at `$XDG_DATA_HOME/cellmate/projects/<slug>/overlay` that has `ipykernel`, plus a `_cellmate_project.pth` file. That file calls `site.addsitedir()` on each of your environment's `site-packages`, so your packages, editable installs and `.pth` hooks all work. The overlay is rebuilt if your environment moves to a different Python version. Building it needs uv; without uv, `cm` exits and suggests installing `ipykernel` or passing `--python`.
- **The kernelspec** is written to `$XDG_DATA_HOME/cellmate/projects/<slug>/kernels/python3/kernel.json`. That directory comes first on the server's `JUPYTER_PATH`, so it shadows the stock `python3` kernel for this project only. It sets:
  - `display_name`: `Python 3.12 (.venv)`, `Python 3.11 (conda env torch)`, `Python 3.13 (general env: no project venv)`, …
  - `env.PYTHONPATH`: the project root, then `<root>/src` if it exists, then any `PYTHONPATH` you already had. So `import models` or `import mypkg` works from a notebook in any subfolder without an editable install.
  - `interrupt_mode: signal`.

Notebooks still record a plain `python3` kernelspec, so they open with the default kernel on any other machine.

---

## The project server

Each project runs one background JupyterLab server.

- **Registry:** `$XDG_STATE_HOME/cellmate/servers/<slug>.json` (mode `0600`) holds the pid, port, token, root and log path. `cm` checks that the server answers `GET /api/status` before reusing it.
- **Binding:** `127.0.0.1` only, a random port (unless `--port` is given or you're on SSH), and a random 48-hex-character token.
- **Startup:** JupyterLab must answer within 60 seconds. Without `--port`, `cm` tries up to 3 random ports. If it fails, it prints the last 15 lines of the log.
- **Settings passed to JupyterLab:**

  | Setting | Value | Effect |
  |---|---|---|
  | `ServerApp.shutdown_no_activity_timeout` | 3600 | Stop after an hour with no kernels (an open notebook keeps its kernel, so it keeps the server up) |
  | `MappingKernelManager.cull_idle_timeout` | 86400 | Shut down kernels that have been idle for a day… |
  | `MappingKernelManager.cull_connected` | False | …but only if no browser tab is connected to them |
  | `MappingKernelManager.cull_interval` | 600 | Check every 10 minutes |
  | `ServerApp.root_dir` | project root | The file browser and all paths are relative to the root |
  | `LabApp.check_for_updates_class` | `NeverCheckForUpdate` | No update pop-ups |

- **Environment of the server:** `CELLMATE_ROOT` is set to the project root, and the project's kernel directory is prepended to `JUPYTER_PATH`.
- **Log:** `$XDG_STATE_HOME/cellmate/logs/<slug>.log`, readable only by you (the folder is `0700`, the files `0600`, since Jupyter logs its URL with the token). Each start appends a `--- <time> cm start <root>` line. Once the log passes 5 MB it is moved to `<slug>.log.1` at the next start.
- **Slug:** `<folder-name>-<first 6 hex of sha1(root path)>`, for example `sales-study-3fa2c1`.

---

## Dated-notebook cleanup

Since `cm` makes a new notebook every time, it also cleans up the ones you never used. Every `cm` that opens a notebook, and every `cm --stop`, looks through the dated notebooks it created (`$XDG_STATE_HOME/cellmate/created.json`) and **deletes** one only if all of these hold:

- every cell in it is still empty;
- it isn't open in the project's running server;
- it wasn't opened in the last 20 seconds (so a slow browser start doesn't lose it);
- it isn't the notebook being opened right now.

Once you type anything into a dated notebook it stops being tracked and is never deleted. Notebooks opened with a `NAME`, and forks, are never tracked.

---

## Remote machines over SSH

When `$SSH_CONNECTION` or `$SSH_CLIENT` is set, `cm`:

1. doesn't try to open a browser on the remote machine;
2. picks a **stable port** for the project: `18800 + (first 6 hex of sha1(root) mod 1000)`, so between 18800 and 19799 (or a random port if that one is busy, and `--port` overrides it). An SSH tunnel or editor port-forward therefore keeps working after `cm --stop` and a restart;
3. prints a ready-to-paste tunnel command, using the server address from `$SSH_CONNECTION` and your `$USER`:

```text
→ ablation.ipynb · llm-study/.venv (Python 3.12) · remote SSH session
  http://127.0.0.1:19142/lab?token=…
  ssh -N -L 19142:127.0.0.1:19142 researcher@10.0.3.17
```

Run the `ssh -N -L …` line on your laptop, then open the URL there. If your SSH config has a host alias, use it in place of the address. VS Code's remote port forwarding works too.

---

## Project commands

These commands don't start a server.

### `cm --list`

Lists every notebook in the project, newest first, skipping `.git`, virtualenvs, `node_modules`, `__pycache__`, `.ipynb_checkpoints`, `dist`, `build` and `target`.

```text
● 2026-12-22-sales-revenue.ipynb  (5m ago, 9 cells) — Load sales.csv and show total revenue by region
  eda.ipynb  (2d ago, 31 cells) — Exploratory analysis
  exp/vit.ipynb  (2026-11-30, 12 cells) — import torch
```

`●` means the notebook is open in the project's running server. The summary is the first line of the first request or markdown cell (falling back to the first cell).

### `cm --search QUERY` (`-s`)

Case-insensitive substring search across:

- `RESEARCH.md` and `.cellmate/notes.md`: up to 8 matching lines per file, with line numbers;
- findings and runs in `.cellmate/findings.jsonl` and `.cellmate/runs.jsonl` (a run matches on its name, notes, config or metrics), up to 12, with a flag on findings whose evidence changed;
- every notebook: one hit per cell source and one per cell output, up to 10 per notebook, labelled by cell number and kind (`request`, `note`, `code`, `markdown` or `output`).

```text
RESEARCH.md
  line 14: - weight_decay 0.05 beats 0.1 on the 350M run (evidence: abl.ipynb [5])  *[2026-12-20 16:02]*
.cellmate/ (findings and runs)
  [finding · result] weight_decay 0.05 beats 0.1 on the 350M run (abl.ipynb)
  [run] wd=0.05: val_loss=2.913 (abl.ipynb)
abl.ipynb
  [4 · code] opt = AdamW(model.parameters(), lr=3e-4, weight_decay=0.05)
  [5 · output] weight_decay=0.05: val loss 2.913
```

### `cm --check [NOTEBOOK]`

Runs the static [reproducibility doctor](usage.md#what-the-reproducibility-doctor-checks) on one notebook (`cm --check eda`) or on every notebook in the project (`cm --check`). It reports use-before-definition, undefined names, out-of-order execution, unexecuted cells, syntax errors and missing seeds. From the terminal there's no live kernel, so a variable left over from a deleted cell is reported as undefined. The in-notebook **Check** can tell it's a *ghost variable* still in kernel memory.

```text
✓ eda.ipynb — Clean top-to-bottom (14 code cells, no hidden-state issues).
! abl.ipynb — 1 warning.
  [warn] Cell 9 uses stochastic/ML ops without setting a random seed in the notebook.
✗ train.ipynb — 1 reproducibility error.
  [error] Cell 3 uses `tokenizer` before it is defined in cell 9 (will fail on a fresh top-to-bottom run).
```

`✓` means clean, `!` warnings only, `✗` at least one error. The exit status is 1 if any notebook has an error, so you can use it in CI or a pre-commit hook.

### `cm --export md|py NOTEBOOK [-o PATH]`

```bash
cm --export md eda              # eda-report.md + eda-report_figures/
cm --export py eda              # eda.py
cm --export py eda -o train.py  # choose the output path
```

- **Markdown report:** markdown cells; requests as quoted `> **Request (model):**` blocks; code in fenced blocks; text output and tracebacks in `text` blocks. Figures (PNG, JPEG, WebP, SVG, and images pasted into markdown cells) are saved as `fig-N.<ext>` under `<report-stem>_figures/` and linked from the report. Cells from undone turns are dropped. In a collapsed turn only the concluding note is kept. Folded helper cells go in a collapsible *Appendix: Helper Definitions*.
- **Python script:** a `# %%` cell-delimited script (it opens as cells in VS Code, PyCharm and Jupytext). Markdown becomes comments (requests are prefixed `Request:`), and IPython magics and `!` shell lines are commented out as `# [ipython] …` so the file runs with plain `python`.

### `cm --fork SOURCE [NAME] [--up-to N]`

```bash
cm --fork eda                       # eda-fork.ipynb (then eda-fork-2 …)
cm --fork eda ablation-rope         # ablation-rope.ipynb
cm --fork eda ablation-rope --up-to 8
```

Copies the notebook (outputs included), optionally keeping only its first `N` cells, then opens the copy like `cm NAME` would. The copy drops the source's agent conversation ids, so both notebooks have their own conversations. It records `forked_from` (`path`, `up_to`, time) in its metadata, which the Drawer shows as *Branched from …* and the agent sees on its first turn. Refused if the destination exists or is outside the project.

### `cm --usage`

Prints Antigravity's quota pools (5-hour and weekly, used and left, reset time) from `agy usage --json`. Claude Code's rate-limit windows are only reported by the CLI during a turn, so they appear in JupyterLab's status bar after a Claude turn rather than here.

---

## Server administration

| Command | Effect |
|---|---|
| `cm --status` | For each running server: project root, URL with token, and open notebooks. Registry entries for servers that no longer answer are removed. |
| `cm --logs` | Last 60 lines of this project's server log (JupyterLab plus cellmate's own `cellmate:` lines). |
| `cm --stop` | Asks this project's server to shut down (`POST /api/shutdown`), waits up to 15 s for it to close its kernels and agents, then sends `SIGTERM` to its process group and waits 5 s more. Then runs the dated-notebook cleanup. |
| `cm --stop all` | The same for every registered server. |

---

## Which command wins

`cm` runs one command per invocation. If you combine options, the first one in this order applies: `--usage`, `--check`, `--export`, `--list`, `--search`, `--status`, `--logs`, `--stop`, `--fork`, then opening `NAME` or a new dated notebook.

---

## Exit status

| Status | When |
|---|---|
| 0 | Success. |
| 1 | `cm --check` found an error, or `cm` stopped with a `cm: …` message (notebook outside the project, port in use, JupyterLab didn't start, environment doesn't run, …). |
| 2 | Invalid arguments (from argparse). |

---

## Environment variables

| Variable | Used for |
|---|---|
| `XDG_STATE_HOME` | Base for `cellmate/`: server registry, logs, created/opening lists, model cache, chats and checkpoints. Default `~/.local/state`. |
| `XDG_DATA_HOME` | Base for `cellmate/`: per-project kernelspecs and overlays. Default `~/.local/share`. |
| `VIRTUAL_ENV` | An active virtualenv is used for the kernel. |
| `CONDA_PREFIX`, `CONDA_DEFAULT_ENV` | An active Conda env is used for the kernel. |
| `PYTHONPATH` | Kept, after the project root and `src/`, in the kernel's `PYTHONPATH`. |
| `JUPYTER_PATH` | Kept, after the project's kernel directory, in the server's `JUPYTER_PATH`. |
| `SSH_CONNECTION`, `SSH_CLIENT` | Turn on [SSH mode](#remote-machines-over-ssh). |
| `USER`, `LOGNAME` | User name in the printed SSH tunnel command. |
| `CELLMATE_ROOT` | Set by `cm` for the server. |

See [Configuration → Files and directories](configuration.md#files-and-directories) for everything cellmate writes.
