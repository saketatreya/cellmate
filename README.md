# cellmate

A research notebook in JupyterLab with Claude Code and Antigravity built directly into the notebook surface.

Type `cm` in any project and a notebook opens on that project's own Python environment. Ask on the line at the end of the notebook—or press `Ctrl/Cmd+K` on any cell; paste paper equations or reference plots, `@`-mention files, live tensors/dataframes, or earlier notebooks, and queue follow-up steps while long GPU training cells run.

Expensive work starts with a plan and a falsifiable prediction that waits for your **Go**; finished runs and findings land in a project-wide memory (a run registry you can compare across notebooks, findings tied to the outputs that support them); cells that went stale when something upstream changed are tagged **Out of date**; and papers in `papers/` can be `@`-mentioned down to the page.

The agent's code arrives as ordinary, rerunnable cells along a thread in the margin. Quick inspections (`df.dtypes`, tensor shapes, NaN checks) run out of sight via `peek()` under `N steps`; changes to your own cells appear as word-level unified diffs inside the cell editor. Both agents run on your existing **Claude Code (`claude`)** and **Antigravity (`agy`)** subscriptions—no API keys or per-token billing required.

![A notebook turn in cellmate with margin thread, live chart, LaTeX conclusion note, and ask line](docs/notebook.png)

## Documentation

| | |
|---|---|
| **[Getting started](docs/getting-started.md)** | Install, open a first notebook, and review a first agent turn |
| **[User guide](docs/usage.md)** | The complete manual: every button, shortcut, slash command, panel and setting, step by step |
| **[Recipes](docs/recipes.md)** | Workflows: first look at a dataset, paper reproduction, debugging a run, ablations, long runs, backing out of dead ends, sharing results, remote GPUs |
| **[`cm` reference](docs/cli.md)** | Every flag, environment selection, the server lifecycle, SSH, exit codes |
| **[Configuration](docs/configuration.md)** | Settings, shortcuts, command palette, and every file cellmate writes |
| **[Agent tools & context](docs/agent-tools.md)** | What the agent can do, what it's told, and what it sees each turn |
| **[Security & approvals](docs/security.md)** | What's gated, what's refused, what leaves your machine, known limits |
| **[Notebook format](docs/notebook-format.md)** | What cellmate stores in your `.ipynb` files |
| **[Troubleshooting & FAQ](docs/troubleshooting.md)** | Error messages and what to do about them |
| **[Architecture](docs/architecture.md)** · **[Development](docs/development.md)** | How it works inside, and how to build, test and extend it |

---

## Contents

- [Documentation](#documentation)
- [Install](#install)
- [Quickstart & `cm` CLI Reference](#quickstart--cm-cli-reference)
- [Environment Detection & Remote SSH / GPU Servers](#environment-detection--remote-ssh--gpu-servers)
- [Working in the Notebook](#working-in-the-notebook)
  - [Asking, Picking Models & Effort / Thinking Levels](#1-asking-picking-models--effort--thinking-levels)
  - [Slash Commands (`/`)](#2-slash-commands-)
  - [Multimodal Prompts, `@`-Mentions & ML/GPU Context](#3-multimodal-prompts--mentions--mlgpu-context)
  - [Inline Cell Prompts (`Ctrl/Cmd+K`), Error Fixes & Diffs](#4-inline-cell-prompts-ctrlcmdk-error-fixes--diffs)
  - [Long Runs, Prompt Queueing, Choice Chips & Thread Folding](#5-long-runs-prompt-queueing-choice-chips--thread-folding)
  - [Cross-Agent Peer Review & The Research Drawer (`Ctrl/Cmd+Shift+L`)](#6-cross-agent-peer-review--the-research-drawer-ctrlcmdshiftl)
  - [General Research Chat Window (`Ctrl/Cmd+Shift+I`) & Live Quota Meters](#7-general-research-chat-window-ctrlcmdshifti--live-quota-meters)
  - [Reproducibility Doctor, Branching (`Fork`) & Distillation](#8-reproducibility-doctor-branching-fork--distillation)
  - [Going Back: Delete, Rewind & a Clean Agent Context](#9-going-back-delete-rewind--a-clean-agent-context)
  - [Keeping Helper Code Out of the Notebook](#10-keeping-helper-code-out-of-the-notebook)
  - [Plans, Experiment Memory & Papers](#11-plans-experiment-memory--papers)
- [Keyboard Shortcuts](#keyboard-shortcuts)
- [Asking Before Risky Code & Settings](#asking-before-risky-code--settings)
- [Architecture & Development](#architecture--development)

---

## Install

Requires [uv](https://docs.astral.sh/uv/) (Python 3.10+, Linux or macOS), plus `claude` (Claude Code CLI) and/or `agy` (Antigravity CLI) on `PATH` and logged in. Optional: `pdftotext` (poppler) or `pypdf`, so mentioned paper pages come with their text.

cellmate is for **Python** kernels only. A turn runs through the notebook's browser tab, so keep that tab open while the agent works (other tabs and windows are fine; closing or reloading it stops the turn).

```bash
git clone https://github.com/saketatreya/cellmate && cd cellmate
uv tool install .           # puts `cm` (and `cellmate`) on PATH
```

To upgrade an existing installation after pulling new changes:

```bash
uv tool install --force .
```

---

## Quickstart & `cm` CLI Reference

```bash
cm                         # open a new dated notebook (2026-12-21.ipynb, -2, -3 …) here
cm eda                     # open or create eda.ipynb in this folder
cm --list                  # (-l) list all notebooks in this project with summaries & open status
cm --search "cosine lr"    # (-s) search requests, notes, code, outputs, and lab notes
cm --fork eda ablation-b   # branch eda.ipynb into ablation-b.ipynb (add --up-to N to slice cells)
cm --check [eda]           # audit reproducibility, ghost variables, and out-of-order runs
cm --export md eda         # distill eda.ipynb to eda-report.md + eda-report_figures/
cm --export py eda         # distill eda.ipynb to a runnable `# %%` Python script (eda.py)
cm --usage                 # print Antigravity 5h/weekly quota buckets & installed agent status
cm --python /path/to/env   # use a specific Python interpreter or virtualenv directory
cm --no-venv               # don't create a .venv here; use cellmate's shared fallback env
cm --port 8888             # run this project's server on a fixed localhost port
cm --no-open               # start/reuse the server and print the URL without opening a browser
cm --status                # list running cellmate servers and their open notebooks
cm --logs                  # print recent server log lines for this project
cm --stop [all]            # stop this project's server and kernels (or `all` servers)
```

- **One background server per project**: Each git repository (or folder, outside git) gets a single background JupyterLab server that shuts itself down after an hour with no open notebooks. Running `cm` again reuses it immediately and opens the new notebook as a tab in your existing JupyterLab window.
- **Zero dated-notebook clutter**: After your first turn in a dated notebook (`2026-12-21.ipynb`), cellmate offers a slugified filename from your question (`2026-12-21-sales-revenue.ipynb`). Any dated notebook you never typed into is automatically cleaned up the next time `cm` runs (named notebooks like `cm eda` are never auto-deleted).
- **Portable `.ipynb` files**: Notebooks save a stock `python3` kernelspec and standard markdown/code cells, so they open cleanly on GitHub, VS Code, or a colleague's machine without cellmate installed.

---

## Environment Detection & Remote SSH / GPU Servers

`cm` runs your notebook kernel on your project's own Python—with the project root on `PYTHONPATH` so local modules (`import src.model`) work from any subfolder without editable-install boilerplate:

1. `--python PATH` (interpreter binary or environment directory), if passed.
2. Active `$VIRTUAL_ENV`.
3. `.venv/`, `venv/`, or `env/` at the project root.
4. Active Conda environment (`$CONDA_PREFIX`, including `base`).
5. **A new `.venv` on first run**: If none of the above exists, `cm` creates `.venv/` at the project root with `uv`. If the project has a `pyproject.toml` with a `[project]` table, it runs `uv sync`, so the kernel gets the repo's dependencies. Otherwise it seeds the venv with `ipykernel`, `numpy`, `pandas` and `matplotlib`. uv links packages from its cache instead of copying them when the cache is on the same filesystem, so a new venv costs little disk. It also writes `.venv/.gitignore`, so `git status` stays clean. Your terminal and IDE see the same `.venv`, and `%pip install` in a notebook never touches cellmate's own environment. `cm` never creates a venv in `$HOME` or `/`.
6. **Non-invasive `ipykernel` overlay**: If your project environment lacks `ipykernel`, `cm` builds a tiny overlay venv under `~/.local/share/cellmate/` linked to your environment's `site-packages` via `.pth`—your project venv is never modified.
7. **Fallback shared kernel**: With `--no-venv` (or when `uv` isn't available), `cm` uses its own environment (`numpy`, `pandas`, `matplotlib`) and tells you in the terminal output.

**Remote GPU / SSH sessions**: When `$SSH_CONNECTION` or `$SSH_CLIENT` is present, `cm` automatically skips remote browser launch, selects a deterministic per-project port (`18800–19799`) so your tunnel survives restarts, and prints the ready-to-paste SSH port-forward command:

```text
→ ablation.ipynb · myrepo/.venv (Python 3.12) · remote SSH session
  http://127.0.0.1:19142/lab?token=...
  ssh -N -L 19142:127.0.0.1:19142 researcher@gpu-node
```

---

## Working in the Notebook

### 1. Asking, Picking Models & Effort / Thinking Levels

Type on the ask line at the bottom of the notebook (`Ctrl/Cmd+Shift+K` jumps straight to it from anywhere) and press `Enter` to send (`Shift+Enter` inserts a newline; `Alt+↑` / `Alt+↓` cycles through earlier requests).

Click the model chip on the right end of the ask line to open a native JupyterLab menu populated live from your installed `claude` and `agy` CLIs—so newly released models and effort/thinking tiers appear automatically without updating cellmate. Each notebook remembers your chosen agent, model, and effort level; **New conversation** starts a fresh agent session while keeping all existing cells and kernel variables intact.

![Model, effort/thinking level, and New conversation menu](docs/model-menu.png)

---

### 2. Slash Commands (`/`)

Type `/` at the start of the ask line to open the keyboard-navigable research command palette. Picking a command that takes arguments puts it in the line for you to finish; typing a command's whole name and pressing Enter runs it.

| Command | Effect |
|---|---|
| `/verify [focus]` | Cross-agent peer review of the latest turn (or notebook) checking shapes, broadcasting, leakage, NaNs, `model.eval()`, seeds, and equations via live `peek()` calls. |
| `/plan <request>` | Asks for a plan with steps, an estimate and a falsifiable prediction, and waits for your **Go** before running anything. |
| `/paper [arXiv id] <spec>` | Structured paper-to-code reproduction: with an arXiv id or link, downloads the PDF into `papers/` and mentions it; then states equations, tensor shapes, and hyperparameters, asks via choice chips for ambiguities, and implements with shape assertions and a toy sanity check. |
| `/ablate <factor>` | Controlled ablation holding baseline settings fixed, comparing against the baseline in a table/plot, and logging the takeaway to project lab notes. |
| `/clean [instructions]` | Cleans up the notebook in place: removes dead ends, scratch cells and request cells, gathers imports into a setup cell, adds a title and headings, and orders cells to run top to bottom, keeping every result. The agent then starts a fresh context; one **Undo** restores everything. |
| `/distill` | Synthesizes experiments, metrics, and caveats so far into a concise markdown executive summary cell. |
| `/extract [module.py]` | Moves the functions/classes in the active cell(s) into a companion `helpers/<notebook>_helpers.py` or a `src/` module, and replaces the cell with an import. |
| `/modularize [pkg-dir]` | Extracts the notebook's reusable code into `src/*.py` and opens a clean `<name>-driver.ipynb` that imports it (the original notebook is kept). |
| `/fork [name]` | Branches the notebook up to the active cell into a new `.ipynb` tab with outputs preserved and fresh agent sessions. |
| `/checkpoint [label]` | Saves a restorable out-of-band snapshot of the notebook into the Drawer's Checkpoints timeline. |
| `/export [md\|py]` | Exports a clean Markdown research report (`<stem>-report.md` + extracted figures) or a runnable `# %%` Python script (`<stem>.py`). |
| `/chat [question]` | Opens the General Research Chat window (`Ctrl/Cmd+Shift+I`), or sends `<question>` there directly without adding cells. |
| `/drawer` | Toggles the right-side Research Drawer (`Ctrl/Cmd+Shift+L`). |
| `/rewind [N\|here]` | Deletes the last turn and puts its prompt back in the ask line to edit (`N`: the last N turns; `here`: everything below the active cell), with a fresh agent context. |
| `/reset` | Starts a new agent conversation in this notebook (cells and kernel state are kept). |

![Slash commands palette in the ask line](docs/slash-commands.png)

---

### 3. Multimodal Prompts, `@`-Mentions & ML/GPU Context

- **Paste or drop images**: Paste (`Ctrl/Cmd+V`) or drag-and-drop `PNG`, `JPEG`, or `WebP` images (paper equations, architecture diagrams, baseline loss curves) into the ask line. Attached images appear as removable thumbnail pills, are stored portably as standard `nbformat` cell `attachments` on the request cell, and are sent natively as multimodal image blocks to Claude Code and Antigravity.
- **`@`-mention autocomplete**: Type `@` anywhere in your prompt to autocomplete:
  - **`VAR` (`@sales`, `@model`, `@logits`)** — live variables in the kernel with shapes, dtypes, devices, and column names.
  - **`CELL` (`@[1]`, `@[4]`)** — attaches that cell's full code and outputs to the request context.
  - **`NB` (`@2026-12-20-baseline.ipynb`)** — automatically extracts a compact digest of that prior notebook's requests, markdown conclusions, and code outputs into `<notebook_context>`.
  - **`FILE` (`@src/model.py`, `@data/sales.csv`)** — project files tracked or untracked in the workspace.
  - **Papers (`@papers/attention.pdf#p5`)** — a PDF's title, authors and the text of the page (or range, or opening pages) you point at. Drop or paste a PDF on the ask line to add it to `papers/`.
- **ML & GPU kernel awareness**: Every turn automatically reports active CUDA VRAM (`allocated / total GB`), PyTorch `nn.Module` parameter counts (`124.4M params, cuda:0, train/eval`), tensor shapes/dtypes/devices/`requires_grad`, and floating-point `[HAS NaN!]` / `[HAS Inf!]` warnings—without importing `torch` if your notebook hasn't loaded it.

![Pasted image attachment pill and live @-mention autocomplete menu](docs/mentions-and-images.png)

---

### 4. Inline Cell Prompts (`Ctrl/Cmd+K`), Error Fixes & Diffs

- **Ask on a cell (or selection)**: Press `Ctrl/Cmd+K` on any cell—or select multiple cells in command mode (`Shift+↓`) and press `Ctrl/Cmd+K`—to open an inline ask line right in the cell header.
- **Highlight-to-Ask & Plot Region Cropping**: Highlight any text in a cell output, table, traceback, or rendered Markdown cell to pop a floating **`Ask inline` · `Ask in Chat`** pill; hold **`Alt` + drag** over any plot (or click **`Crop & Ask`**) to draw a region rectangle and attach the cropped PNG straight to your prompt.
- **Keyboard-first unified merge diffs & hunk controls**: Proposed edits to your cells render inside CodeMirror as word-level unified diffs (collapsing long unchanged stretches) with per-hunk **`Revert hunk`** buttons, **`Alt+Enter`** (or `Ctrl/Cmd+Enter` inside the waiting cell) to **Accept and run**, and **`Alt+Backspace`** to **Reject**.
- **1-click error recovery**: Every code cell that raises an exception gets **Fix with Claude / Antigravity** and **Ask about it** buttons right below the traceback.
- **Command-mode request cells (`P`)**: Press `P` in command mode to turn any cell into an editable markdown request cell (`Shift+Enter` sends it; editing an earlier request and pressing `Shift+Enter` undoes its previous answer and re-asks). **Run All** never triggers request cells.

![In-editor CodeMirror unified merge diff waiting for approval](docs/fix-approval.png)

---

### 5. Long Runs, Prompt Queueing, Choice Chips & Thread Folding

- **Non-blocking prompt queue**: While a multi-minute training loop or sweep cell executes, the ask line stays open above a slim live status strip. Type your next thought and press `Enter` to queue it (`Queued #1`, with **Edit** and **Remove** buttons). Queued prompts run automatically when the active turn succeeds, and pause safely (with **Send now**) if the turn stops or errors.
- **Inline clarifying choice chips (`ask_researcher`)**: When a paper leaves a hyperparameter ambiguous or an analysis hits a methodological fork, the agent presents clickable choice chips (with **`1`–`6` number-key shortcuts** and a custom answer input) inline on the request—avoiding permanent Q&A chat prose in your notebook.
- **Per-cell runtime, peak ΔVRAM & `>20s` OS notifications**: Every executed code cell records a subtle footer pill showing wall-clock runtime and active CUDA memory (`3.40 s · peak 14.2 GB (+1.6 GB VRAM)`), persisted in cell metadata. Runs taking `>= 20 s` that finish while JupyterLab is backgrounded trigger an OS desktop notification.
- **Live thinking & `N steps`**: Model reasoning (`thinking_delta` / `agent_thought_chunk`) streams live in the status line and is stored alongside `peek()` inspections and file reads under `N steps` on the request.
- **Background tab badges**: Browser tab titles show `●` while running, `?` when waiting on an approval or choice chip, `✓` when finished in a background tab, and `!` on error.
- **Foldable margin threads & full Undo**: Click **Collapse** on any multi-cell request to fold intermediate code cells while keeping the concluding markdown note visible. **Undo** removes cells a turn created and restores cells it edited, moved, or deleted (including original code outputs and `.py` modules); **Retry** undoes and asks again. Both also clear the undone turn from the agent's context (see [Going Back](#9-going-back-delete-rewind--a-clean-agent-context)).

![Inline clickable choice chips, embedded request figure, and queued follow-up prompt](docs/choice-chips-and-queue.png)

---

### 6. Cross-Agent Peer Review & The Research Drawer (`Ctrl/Cmd+Shift+L`)

- **1-click cross-agent verification**: Every completed turn offers **Verify with Claude** (on Antigravity turns) or **Verify with Antigravity** (on Claude turns). The second frontier model audits the turn by running live `peek()` checks in your kernel—verifying tensor shapes, broadcasting semantics, train/val/test leakage, silent NaNs or `dropna`, `model.eval()` / `torch.no_grad()`, and fidelity to equations—then checks the statistics behind each claim: seed-to-seed noise, confidence intervals, test-set reuse for model selection, fair baselines, uncorrected multiple comparisons.
- **Toggleable 3-Tab Research Drawer (`Ctrl/Cmd+Shift+L`)**: Closed by default so the notebook stays distraction-free. A fixed top Quick Actions bar (**Check**, **Fork**, **+ Snapshot**, **Report `.md`**, **Script `.py`**) sits above three focused tabs:
  1. **`Notebook` tab (Turns & Outline + Checkpoints Timeline)**: Jump to any heading or turn, fold/expand turns, and scrub across out-of-band **Checkpoints** (`~/.local/state/cellmate/...`—auto-saved before `/clean` and multi-cell edits, or manually via `+ Snapshot` / `/checkpoint`), with 1-click **Restore** (auto-saves `"Before restore"` first) and **Fork**.
  2. **`Inspect` tab (Live Variables + Pinned A/B Figure Comparator)**: Expand any live tensor/array for min/mean/std/quantiles + an inline **SVG histogram sparkline** (or DataFrame column types/nulls + 3-row preview—also shown on **~450ms dwell hover** over variable tokens in code cells!), and compare any 2 pinned plots via **Swipe** split-curtain, **Blend** opacity slider, **Diff** pixel-difference heatmap, or full-resolution **Expand** lightbox.
  3. **`Project` tab (Findings, Runs, Papers, Lab Notes, Modules & Notebooks)**: findings with evidence-changed flags, the run registry with metric bars and a compare table, the project's papers (add from arXiv, Mention, Open), the auto-saving shared research log (`RESEARCH.md` or `.cellmate/notes.md`), project modules, and the notebook switcher.

![Dwell DataFrame hover card alongside the Inspect tab's SVG variable sparkline and A/B Figure Swipe Comparator](docs/inspector-and-comparator.png)

![Checkpoints timeline in the Research Drawer's Notebook tab](docs/checkpoints-drawer.png)

---

### 7. General Research Chat Window (`Ctrl/Cmd+Shift+I`) & Live Quota Meters

- **Multi-Tab General Research Chat (`Ctrl/Cmd+Shift+I` or `/chat`)**: Brainstorm hypotheses, derive equations in LaTeX, or ask questions about your live dataset **without inserting or mutating notebook cells**:
  - **Persisted auto-titled chat tabs & `Open as notebook`**: Create multiple threads (`+`), double-click a tab to rename (persisted under `~/.local/state/cellmate/...` so `git status` stays clean), and click **`Open as notebook`** to promote a productive chat thread into a runnable `.ipynb` with alternating Markdown derivations and Python code cells.
  - **1-click `Split` or `Sidebar` docking**: Opens in the right sidebar or docks 50/50 side-by-side next to your active notebook.
  - **`+ Notebook` read-only grounding**: When toggled on (default when a notebook is open), shares your active/selected cell, live kernel variable shapes, and `@`-mentions, and grants the chat agent strictly read-only `peek()` and `read_notebook()` tools.
  - **Notebook bridge actions**: Every code block in a chat reply includes **`Copy`**, **`Insert cell`**, and **`Run in notebook`**; every assistant reply includes **`Insert as note`**.

![Side-by-side Research Chat window with LaTeX math, read-only kernel peek, and Run in notebook action](docs/research-chat.png)

- **Antigravity Quota, Claude Rate Limits & Hardware Popover**:
  - The JupyterLab status bar continuously shows GPU utilization & VRAM (or system RAM), **Claude Code** 5-hour / weekly utilization, and **Antigravity** 5-hour / weekly account quota (`agy usage --json`) alongside active notebook context usage (`2% ctx`).
  - **Click the status bar item** to open the **Quota & System Usage** popover with progress bars and reset countdowns for both Antigravity quota pools (`Gemini Models` and `Claude and GPT models`), subscription tier badge, active notebook context tokens, Claude Code windows, GPU/RAM meters, and a live **Refresh** button (also available in the terminal via `cm --usage`).

![Clickable Quota & System Usage popover above the status bar](docs/usage-popover.png)

---

### 8. Reproducibility Doctor, Branching (`Fork`) & Distillation

- **Reproducibility & Hidden-State Doctor**: Static AST + execution-order + live kernel audit (`Check` in the drawer, the `check_reproducibility` MCP tool, or `cm --check`) detects:
  - **Ghost variables**: names used by a cell that only exist in `user_ns` memory from a deleted or overwritten earlier cell.
  - **Used-before-defined & out-of-order runs**: variables defined in a later cell `j > i`, decreasing execution counts (`[5]` above `[2]`), or unexecuted code cells sitting above executed ones.
  - **Stale edits**: code cells modified after their last run (also flagged live under the cell as `Edited since [N]` and noted in `<notebook_context>`).
- **Live out-of-date tracking**: re-run a cell that redefines or mutates `x`, and every cell below that used the old `x` is tagged **Out of date: x changed by [5]** (or *uses y from [2]*, or *data.csv changed on disk*), with **Re-run** and **Re-run all N**. The agent is told which cells are stale and why.
  - **Unseeded stochastic ops**: `torch` / `numpy.random` / `random` sampling or `DataLoader` calls with no seed set in the notebook.
- **Hypothesis branching (`Fork`)**: Click **Fork** on any turn (or run `/fork name` / `cm --fork src dst --up-to N`) to branch a clean `.ipynb` up to that point with outputs preserved, isolated agent sessions, and clickable `Branched from …` lineage in the drawer.
- **Artifact distillation**: Export any notebook to a publication-clean Markdown report (`<stem>-report.md` + `<stem>-report_figures/`, skipping folded/undone scratch cells, with each approved plan and its outcome and a References section for cited papers) or a standalone runnable `# %%` Python script (`<stem>.py`, with IPython magics safely commented).

![Reproducibility Doctor flagging an edited-since-run cell, ghost variable, and missing random seed](docs/reproducibility-doctor.png)

---

### 9. Going Back: Delete, Rewind & a Clean Agent Context

Dead ends pollute an agent's context: even after you delete the cells, the agent still remembers the failed attempt. In cellmate the notebook is the record. Whenever you remove turns, the agent's conversation is reset, and its next turn starts from the cells that are left. The first turn after a reset gets a note that the notebook was rewound, the outline of the remaining cells, and live kernel state.

![Hovering a request shows Rewind here and Delete; the Drawer outlines the turns](docs/going-back.png)

- **Delete a turn**: hover a request and click **Delete**, or click **×** on a turn in the Drawer's outline. This removes the request and all of its answer cells, reverts the cell and `.py` edits it made, and clears it from the agent's context.
- **Rewind here**: hover a request and click **Rewind here**, or **Rewind** in the Drawer outline. This keeps everything through that turn, deletes every cell and turn below it (latest first, so edits to earlier cells and `.py` files revert cleanly), and starts a fresh agent context. The command palette's *Rewind notebook & agent context to active cell* does the same from the active cell.
- **`/rewind`**: removes the last turn and puts its prompt back in the ask line, so you can reword and resend it. `/rewind 3` removes the last three turns; `/rewind here` rewinds to the active cell.
- **Deleting a request cell yourself** (`D, D`, cut): clears that turn from the agent's context. Its answer cells stay where they are; a toast offers to delete them too, and to revert any `.py` edits the turn made.
- **Undo any of it**: each of these saves a checkpoint first. The toast's **Undo** puts the notebook back exactly as it was, and the checkpoint stays in the Drawer's timeline. **Restart & Run** in the same toast restarts the kernel and re-runs what's left, clearing variables that only deleted cells had made.
- **Research Chat**: hover one of your messages and click **Edit & rewind** to drop it and everything after it and get it back in the input box to edit, or **×** to drop it and everything after it. The next reply starts a fresh agent session seeded with only the messages you kept.

**Cleaning up (`/clean`)**: when the whole notebook is cluttered, `/clean` (or **Clean up** in the Drawer) has the agent tidy it in place. It removes dead ends, re-runs, scratch looks and debugging notes, gathers imports into a setup cell, adds a title and headings, and orders cells to run top to bottom, keeping every result. It doesn't stop to confirm each cell. When it finishes, the request cells are removed, so the notebook reads as a document, and the agent starts a fresh context. The toast offers **What changed**, **Restart & Run all** and **Undo**, which restores everything exactly. See [Cleaning up a notebook](docs/usage.md#cleaning-up-a-notebook-clean).

![After /clean: a title, one setup cell with the imports, the results, and the clean-up toast](docs/clean-up.png)

---

### 10. Keeping Helper Code Out of the Notebook

A long research session accumulates plotting helpers, dataset classes and metric functions that the narrative doesn't need. cellmate gives that code three places to live:

- **Folded helper cells** (the notebook stays self-contained): the agent marks cells that only define bulky helpers (`run_cell(..., helper=True)`), and you can click **Fold as helper** on any code cell. A folded cell collapses to a one-line signature bar (`ƒ plot_ablation_grid(df, baseline) · class MetricMeter`) but still runs with **Run All** and in the exported `.py` script. Report `.md` export moves folded helpers into a collapsible Appendix.
- **Project modules written by the agent**: the agent writes `.py` files only through `write_module` / `edit_module`. It uses them when you ask for a `.py` file, `@`-mention one, run `/extract` or `/modularize`, or when it's extending a local module the notebook already imports. Each change shows up on the turn as a module card listing the new functions and classes, with a diff and **Open split**. New files are written right away. Edits to your existing `.py` files wait for approval as an inline diff (`Alt+Enter` to accept). **Undo** reverts `.py` changes too.
- **Extract to .py** (`/extract`, or the button on a code cell): moves the selected cells' functions and classes into a companion `helpers/<notebook>_helpers.py` or a `src/` module (new or appended). It carries over the imports and constants they depend on from earlier cells, then replaces the cell with `from … import …` and re-runs it. `/modularize` does this for the whole notebook and opens a clean `<name>-driver.ipynb`.
- **Hot reload & stale-object warnings**: the kernel runs `%autoreload 2`, and a module is reloaded as soon as cellmate writes it. When a project `.py` file changes after a cell that imports from it last ran, the cell shows `src/model.py updated since [4] · Re-run`, so objects created from the old code are easy to spot.
- **`@file.py:Symbol`**: `@`-mention a function or class (`@src/model.py:RotaryAttention`) to put its source in the agent's context. The Drawer's Project tab lists your modules and their symbols: click one to open the file split-screen at that line.

---

### 11. Plans, Experiment Memory & Papers

- **Plan, predict, resolve**: before expensive or open-ended work, the agent proposes a plan card (goal, steps, time/compute estimate, and a prediction specific enough to be wrong). **Go** approves it (with optional notes); **Change** sends it back for revision. When results are in, it records whether the prediction **held**, **failed** or was **inconclusive**, shown on the request, in the Drawer outline and in the report. The `planFirst` setting (`auto`/`always`/`never`) and `/plan` decide when it plans.
- **Run registry**: `log_run` records each experiment's metrics, config, notebook, cell and git commit in `.cellmate/runs.jsonl`. The Drawer charts any metric across every run in the project (best in green, ↑/↓ for higher/lower-is-better), and ticking runs shows a table of exactly the config that differs.
- **Findings tied to evidence**: `log_finding` records a result, ruled-out idea or open question with the cells that show it, fingerprinting their outputs. Re-run a cited cell and get a different output, and the finding is flagged **evidence changed** in the Drawer and in what the agent is told.
- **Project memory for every new conversation**: the agent starts each conversation, in any notebook, with the findings, the best runs and the latest runs, and can `search_project` (also in Research Chat) across findings, runs, notes and every notebook's cells and outputs.
- **Papers as sources**: `/paper 1706.03762 …` or **Add** in the Drawer downloads from arXiv into `papers/`; dropped PDFs are saved there too. `@papers/x.pdf#p5` gives the agent that page's text, and it cites pages as `[Title, p. 5](papers/x.pdf#page=5)`.

---

## Keyboard Shortcuts

| Shortcut | Context | Action |
|---|---|---|
| `Ctrl/Cmd + Shift + K` | Anywhere in notebook | Focus the ask line at the end of the notebook |
| `Ctrl/Cmd + K` | Active cell or multi-cell selection | Open inline ask line on the cell(s) |
| `Ctrl/Cmd + Shift + I` | Anywhere in JupyterLab | Toggle the General Research Chat window |
| `Ctrl/Cmd + Shift + L` | Anywhere in JupyterLab | Toggle the right-side Research Drawer |
| `P` | Notebook command mode | Turn the active cell into an editable request cell |
| `Alt + Enter` (or `Ctrl/Cmd + Enter` in waiting cell) | Active diff / risky-run approval | Accept & run proposed cell change or command |
| `Alt + Backspace` | Active diff / risky-run approval | Reject / skip proposed cell change or command |
| `1` – `6` | Active `ask_researcher` choice chips | Pick option chip `1`–`6` directly from keyboard |
| `Alt + Drag` | Any figure / image output | Crop a plot region and open `Ask inline · Ask in Chat` |
| `Enter` / `Shift + Enter` | Inside `AskLine` | Send (or queue) request / Insert newline |
| `Alt + ↑` / `Alt + ↓` | Inside `AskLine` | Recall previous / next request in history |
| `@` / `/` | Inside `AskLine` | Open `@`-mention autocomplete / `/` slash commands |
| `Escape` (or `↑` when empty) | Inside `AskLine` | Return focus to the notebook in command mode |
| `I, I` (or toolbar Stop) | Notebook command mode | Interrupt running kernel cell **and** stop the agent |

---

## Asking Before Risky Code & Settings

Ordinary analysis and plotting cells run immediately. The agent pauses and waits for **Run** / **Skip** (with an optional reason sent back to the agent, and full ability to edit the proposed code first) whenever static analysis in `server/risk.py` sees code that would:

- **Run shell commands** (`!…`, `%%bash`, `subprocess`, `os.system`), except read-only inspection commands (`ls`, `head`, `wc`, `nvidia-smi`, `git status/log/diff`, `pip list`, etc.);
- **Delete or move files** (`rm`, `mv`, `os.remove`, `shutil.rmtree`, `Path.unlink`, `xargs rm`);
- **Install or modify packages** (`pip install`, `uv pip install`, `conda install`, `%pip install`);
- **Overwrite existing files** that the agent did not create itself (including variable-held paths, `Path` joins, `open(..., 'r+')`, `>>` shell appends, `sort -o`, and dynamic/computed write paths);
- **Edit or delete your cells**, shown inline as a diff or confirmation bar;
- **Edit an existing project `.py` file** it didn't create (`write_module` / `edit_module`), shown inline as a diff.

`peek()` is strictly read-only: any code flagged with a risk or file write/append is refused by the server before reaching the kernel. Each category can be toggled in **Settings → Settings Editor → Cellmate** (`askBefore.shell`, `delete`, `install`, `overwrite`, `editMyCells`, `editProjectFiles`, default agent/models, `planFirst`, and `suggestRename`).

> **Security note** ([full details](docs/security.md)): `risk.py` is a best-effort static AST/shell check for interactive research convenience, not an OS sandbox. Claude Code is restricted to read-only built-in tools (`Read`, `Glob`, `Grep`, `WebSearch`, `WebFetch`) plus the notebook MCP server, whose `write_module` / `edit_module` tools are the only way it writes files (project-relative `.py` paths, syntax-checked). Antigravity's built-in terminal requests are refused, though `agy`'s file-edit tool does not request client permission first; it is instructed to work strictly through notebook cells, and any direct file edit it makes is flagged as a warning on the turn's steps.

---

## Architecture & Development

See **[docs/architecture.md](docs/architecture.md)** for how a turn flows through the browser, server, agent CLIs and kernel (with the WebSocket protocol and adapter details), and **[docs/development.md](docs/development.md)** for the edit loop, the test suite and its fake agents, and how to add tools, slash commands and settings.

```bash
uv venv && source .venv/bin/activate && uv pip install -e '.[test]'
cd labextension && jlpm install && jlpm run build:prod && jlpm test   # tests import the compiled lib/
mkdir -p ../.venv/share/jupyter/labextensions
ln -sfn "$PWD/../src/cellmate/labextension" ../.venv/share/jupyter/labextensions/cellmate
cd .. && pytest -v
cd labextension && npx playwright-core install chromium && jlpm test:e2e   # browser suites (fake agent, headless Chromium)
```

- **`src/cellmate/cli.py`** — `cm` launcher, virtualenv/Conda/`ipykernel`-overlay setup, per-project server lifecycle, `--list`/`--search`/`--check`/`--export`/`--fork`/`--usage`, and SSH tunnel detection.
- **`src/cellmate/server/`** — `jupyter_server` extension:
  - `hub.py`, `handlers.py`, `mcp.py`, `state.py` — per-window WebSocket, per-notebook and read-only chat `/cellmate/mcp/<token>` streamable HTTP MCP endpoints, out-of-band multi-tab chat & checkpoint persistence, project index, lab notes, fork/export/promote handlers, Antigravity quota polling, and GPU/RAM telemetry.
  - `agents/claude_code.py`, `agents/agy.py`, `catalog.py` — persistent `claude -p` (`stream-json`) and `agy acp` (JSON-RPC) adapters with live CLI model & quota discovery, multimodal prompts, and thinking streams.
  - `risk.py`, `doctor.py`, `export.py`, `outputs.py`, `prompts.py` — static risk checker, AST reproducibility doctor, Markdown/Python/Chat-to-Notebook distiller, rich HTML/Styler/SVG/Plotly output parser, and tool schemas.
  - `dataflow.py`, `memory.py`, `papers.py` — out-of-date tracking, the run registry/findings/project search, and papers (arXiv, PDF text, references).
  - `modules.py` — project `.py` symbol index, `@file.py:Symbol` source injection, dependency-closed cell-to-module extraction, and the cell→module import map behind stale-cell warnings.
- **`labextension/`** — JupyterLab 4 prebuilt extension: `agent.ts` (the per-notebook turn loop) with its feature modules (`tools.ts`, `timeline.ts`, `snapshots.ts`, `decorations.ts`, `flow.ts`, `memory.ts`, `plan.ts`, `pymodules.ts`, `kernelstate.ts`, `pinboard.ts`, `turn.ts`), plus `askline.ts`, `chat.ts`, `drawer.ts`, `usage.ts`, `inspector.ts`, `comparator.ts`, `selection.ts`, `mentions.ts`, `mergediff.ts`, `modelmenu.ts`, `extract.ts`, `catalog.ts`, `connection.ts`, `util.ts`. Browser end-to-end suites live in `labextension/e2e/`. The built output in `src/cellmate/labextension/` is committed: rebuild with `jlpm run build:prod` after frontend changes.
- **`src/cellmate/magics.py` & `bridge.py`** — Legacy IPython `%load_ext cellmate` (`%%claude`, `%%agy`) magics for terminal IPython or VS Code notebooks.

## License

[MIT](LICENSE)
