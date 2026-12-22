# Cellmate Usage Guide & Reference Manual

This guide covers every workflow in **cellmate**—from launching notebooks on local or remote GPU environments to multimodal paper reproduction, `@`-context grounding, non-blocking prompt queueing, cross-agent peer verification, reproducibility auditing, hypothesis branching, and distilling clean reports or scripts.

> New here? Start with [Getting started](getting-started.md). For task-oriented workflows see [Recipes](recipes.md); for every `cm` flag see the [`cm` reference](cli.md); for what the agent can do and sees each turn see [Agent tools & context](agent-tools.md). All pages: [docs index](README.md).

---

## 1. Launching Notebooks & Managing Environments (`cm`)

### Basic Notebook Lifecycle

Run `cm` inside any folder:

```bash
cm                  # creates today's dated notebook: 2026-12-21.ipynb (then -2, -3 …)
cm train-ablation   # opens train-ablation.ipynb (creating it if it doesn't exist)
cm exp/vit.ipynb    # opens or creates exp/vit.ipynb inside a subfolder of the project
```

- **Project scoping**: `cm` finds your git root (via `git rev-parse --show-toplevel`, falling back to the current directory) and starts **one background JupyterLab server per project** bound to `127.0.0.1` with a random 48-hex-char token stored mode `0600` in `~/.local/state/cellmate/servers/`.
- **Tab reuse**: If you already have a JupyterLab browser tab open and visible for that project, running `cm another-nb` opens `another-nb.ipynb` directly inside that window over `/cellmate/open`; otherwise it launches a new browser tab.
- **Dated notebook hygiene**:
  - After the first completed turn in a dated notebook (`2026-12-21.ipynb`), cellmate suggests a descriptive name based on your prompt (e.g. `2026-12-21-sales-region.ipynb`) with **Rename**, **Another name**, or **Keep the date**.
  - If you open a dated notebook and never write anything in its cells, the next `cm` run removes the empty file once it is closed so dated files never pile up. Named notebooks (`cm eda`) are never auto-deleted.
- **Idle shutdown**: Servers shut down automatically after 1 hour with no active kernels/open notebooks; kernels of closed tabs are culled after 24 hours.

### How Python Environments Are Chosen

`cm` inspects your environment in the following priority order and writes a project-local `python3` kernelspec (discovered first via `JUPYTER_PATH`) with the project root prepended to `PYTHONPATH`:

1. **`--python PATH`**: An explicit Python binary (`--python /opt/envs/ml/bin/python`) or environment directory (`--python ../shared/.venv`). Symlinks inside virtualenvs are preserved so `pyvenv.cfg` works normally.
2. **Active virtualenv**: `$VIRTUAL_ENV/bin/python`.
3. **Project virtualenv**: `.venv/bin/python`, `venv/bin/python`, or `env/bin/python` at the project root.
4. **Active Conda environment**: `$CONDA_PREFIX/bin/python` (both named Conda environments and an active `base` environment).
5. **A new project `.venv` on first run**: When none of the above exists, `cm` creates `.venv/` at the project root with `uv`. If the project has a `pyproject.toml` with a `[project]` table, it runs `uv sync`, so the kernel gets the repo's dependencies. Otherwise it seeds the venv with `ipykernel`, `numpy`, `pandas` and `matplotlib`, linked from uv's cache when that cache is on the same filesystem. uv writes `.venv/.gitignore`, so `git status` stays clean. `cm` never creates a venv in `$HOME` or `/`, and `cm --no-venv` skips this step.
6. **Automatic `ipykernel` overlay**: If the detected Python environment does not have `ipykernel` installed, `cm` creates a lightweight overlay venv under `~/.local/share/cellmate/projects/<slug>/overlay` with `ipykernel` and a `_cellmate_project.pth` file pointing via `site.addsitedir(...)` to your environment's `site-packages` (so editable installs and `.pth` hooks work without installing anything into your project venv).
7. **Fallback general kernel**: With `--no-venv` (or without `uv`), `cm` uses cellmate's own environment (`numpy`, `pandas`, `matplotlib`) and notes this in the startup line.

Because every `.ipynb` file saves a standard `"name": "python3"` kernelspec in its metadata, committed notebooks open cleanly on GitHub, VS Code, Colab, or another researcher's machine.

### Server Administration & Remote SSH / GPU Servers

```bash
cm --status         # list all running project servers, URLs, and open notebooks
cm --logs           # print the last 60 lines of this project's server log
cm --port 8890      # start (or verify) this project's server on port 8890
cm --no-open        # print the authenticated Lab URL without opening a browser
cm --stop           # gracefully shut down this project's server and kernels
cm --stop all       # shut down every running cellmate server on this machine
```

**Working over SSH (remote GPU boxes, Slurm interactive nodes, JarvisLabs)**:
When `SSH_CONNECTION` or `SSH_CLIENT` is set in your shell environment, `cm` automatically:
1. Skips calling `webbrowser.open` on the remote host.
2. Selects a **deterministic per-project port** (`18800 + sha1(root) % 1000`, unless `--port` is passed) so your local SSH tunnel or editor port-forward keeps working across `cm --stop` restarts.
3. Prints the exact SSH port-forwarding command to run on your laptop:
   ```text
   → 2026-12-21.ipynb · llm-study/.venv (Python 3.12) · remote SSH session
     http://127.0.0.1:19204/lab?token=...
     ssh -N -L 19204:127.0.0.1:19204 user@192.168.1.50
   ```

### Searching & Auditing Your Project Lab-Book from the Terminal

```bash
# List all notebooks in the repo sorted by recency (● marks open notebooks)
cm --list

# Search across requests, agent notes, code cells, text outputs, and RESEARCH.md / .cellmate/notes.md
cm --search "weight_decay"
cm -s "ZeroDivisionError"

# Run the static Reproducibility Doctor across one notebook or the whole project (exits 1 on errors)
cm --check
cm --check ablation.ipynb

# Distill a notebook without opening JupyterLab
cm --export md ablation.ipynb                 # -> ablation-report.md + ablation-report_figures/
cm --export py ablation.ipynb -o train.py     # -> runnable `# %%` script train.py

# Branch an existing notebook up to cell 8 and open the branch
cm --fork ablation.ipynb ablation-rope --up-to 8

# Inspect Antigravity 5-hour & weekly subscription quota buckets + installed agent CLIs
cm --usage
```

---

## 2. Asking Questions & Choosing Models

![A completed research turn with margin thread and ask line](notebook.png)

There are **three ways** to talk to an agent inside a notebook:

1. **The Ask Line at the bottom of the notebook (`Ctrl/Cmd+Shift+K`)**
   - Replaces JupyterLab's empty bottom footer. Press `Enter` to submit, `Shift+Enter` for a new line, `Alt+↑` / `Alt+↓` to cycle through your prompt history, and `Escape` (or `↑` when empty) to return to notebook command mode.
   - Submitting inserts your request as a Markdown cell connected by a vertical **margin thread** to every code and note cell the agent produces during that turn.
2. **Inline on any cell or multi-cell selection (`Ctrl/Cmd+K`)**
   - Focus a cell—or select several cells in command mode (`Shift+↓` / `Shift+Click`)—and press `Ctrl/Cmd+K`.
   - An inline ask line opens right in the cell's header (`"Ask Claude about these 3 selected cells"`).
   - If all the agent does is edit the target cell, **no extra request cell is added**—the change appears directly as a diff inside that cell! If the agent adds new cells below or edits other cells, a request cell and margin thread are created automatically right below the target cell.
3. **Request cells in command mode (`P`)**
   - Press `P` on any cell in command mode to turn it into an unsent request cell (hollow bead, `"A request for Claude, not sent yet. Send"`). Write multi-paragraph markdown or equations and press `Shift+Enter` (or click **Send**).
   - **Editing & redoing**: Double-click any finished request cell, edit your wording, and press `Shift+Enter`—cellmate automatically undoes the old turn's cells/edits and runs the updated request.
   - **Run All safety**: `Run All Cells` and multi-cell `Shift+Enter` runs detect batch execution and render request cells as plain markdown without ever re-sending them to an agent.

### Picking Agents, Models & Effort / Thinking Levels

![Model, effort/thinking level, and New conversation menu](model-menu.png)

Click the chip inside the ask line (e.g. `Opus 5.5` or `Gemini Neon, high`) to open the model menu:
- **Dynamic CLI discovery**: Claude models and supported `--effort` levels (`low`, `medium`, `high`, `xhigh`, `max`) are queried from `claude -p`'s `initialize` control response; Antigravity model families and `Thinking` levels come from `agy acp`'s `configOptions` (cached in `~/.local/state/cellmate/catalog.json` for instant startup and refreshed in the background).
- **Per-notebook memory**: Switching between Claude and Antigravity remembers the last model and effort level you used for each agent in that notebook.
- **New conversation**: Clears the saved conversation IDs for the current notebook (`cellmate:reset` in the Command Palette or `/reset` in the ask line) so the next prompt starts with fresh context while keeping all cells and kernel variables untouched. (If you duplicate a `.ipynb` file while the original is open, cellmate automatically isolates the copy into a fresh conversation so the two tabs never clobber one another.)

---

## 3. Slash Commands (`/`)

![Slash commands palette in the ask line](slash-commands.png)

Typing `/` at the start of the end-of-notebook ask line opens the command menu (`↑`/`↓` to navigate, `Enter` or `Tab` to pick):

- **`/verify [focus]`**: Launches a peer-review turn with the *other* installed agent (Antigravity reviews Claude; Claude reviews Antigravity). With no extra text, it verifies the most recent turn; with `[focus]` (e.g. `/verify check fold leakage across user_id`), it audits the notebook with that specific focus using `peek()`.
- **`/paper <equation or section>`**: Guides paper-to-code reproduction—pairs naturally with a pasted screenshot of an equation or algorithm table. The agent writes down shapes and hyperparameters first, calls `ask_researcher` for any unspecified detail that changes behavior, and implements with shape assertions and a toy sanity test.
- **`/ablate <factor>`**: Runs a controlled ablation holding baseline constants fixed, produces a comparison table/plot against the baseline, and logs the conclusion via `log_finding`.
- **`/clean`**: Instructs the agent to run `check_reproducibility()` and resolve any ghost variables, out-of-order cells, stale edits, or missing random seeds.
- **`/distill`**: Synthesizes the notebook's experiments, key metrics, and caveats into a concise markdown summary cell.
- **`/extract [module.py]`**: Moves the functions and classes in the active cell(s) into a `.py` module (see [Keeping Helper Code Out of the Notebook](#10-keeping-helper-code-out-of-the-notebook)). With a path, it extracts straight there; without one, a dialog offers the companion `helpers/<notebook>_helpers.py` or a `src/` module.
- **`/modularize [pkg-dir]`**: Has the agent move the notebook's reusable code into `src/*.py` (or `pkg-dir`) and open a clean `<name>-driver.ipynb` that imports it and reproduces the key results. The original notebook is kept.
- **`/fork [branch-name]`**: Branches the notebook up to the currently active cell into `<branch-name>.ipynb` and opens it in a new tab.
- **`/checkpoint [label]`**: Saves a restorable out-of-band snapshot of the notebook into the Research Drawer's Checkpoints timeline.
- **`/export [md|py]`**: Immediately exports `<notebook>-report.md` (default) or `<notebook>.py` and offers an **Open** toast button.
- **`/chat [question]`**: Toggles the General Research Chat window (`Ctrl/Cmd+Shift+I`), or opens it and immediately submits `<question>` without adding cells to the notebook.
- **`/drawer`**: Toggles the right-side Research Drawer (`Ctrl/Cmd+Shift+L`).
- **`/rewind [N|here]`**: Deletes the last turn and puts its prompt back in the ask line to edit; `/rewind 3` deletes the last three turns, `/rewind here` everything below the active cell. The agent starts a fresh context (see [Going Back](#9-going-back-delete-rewind--a-clean-agent-context)).
- **`/reset`**: Starts a new agent conversation in the current notebook.

---

## 4. Multimodal Images, `@`-Mentions & ML/GPU Kernel Context

![Pasted image attachment pill and live @-mention autocomplete menu](mentions-and-images.png)

### Pasting & Dropping Images

- Press `Ctrl/Cmd+V` with an image on your clipboard (e.g., a cropped equation or Table 2 from an arXiv PDF, a TensorBoard/W&B screenshot, or a whiteboard sketch) or drag an image file (`PNG`, `JPEG`, `WebP`, up to 6 per turn) onto the ask line.
- Thumbnail pills appear at the top of the ask box (`×` removes an image).
- When sent, images are saved directly inside the request Markdown cell's standard `nbformat` `attachments` dictionary (`![paste-1.png](attachment:paste-1.png)`) and forwarded as native multimodal image blocks to Claude Code or Antigravity.

### `@`-Mention Autocomplete

Type `@` at the start of a prompt or after whitespace to search and insert:

| Badge | Syntax | What It Sends to the Agent |
|---|---|---|
| `VAR` | `@model`, `@sales` | Names the live kernel variable (whose type, shape, dtype, device, params, or columns are listed in `<notebook_context>`). |
| `CELL` | `@[1]`, `@[14]` | Attaches that cell's full source code and outputs into `context.attached`, even when asking from the bottom of the notebook. |
| `NB` | `@2026-12-20-baseline.ipynb` | Parses that notebook on disk and injects a `<referenced_notebook>` digest (its requests, markdown findings, and code/output outline) into `<notebook_context>`. |
| `FILE` | `@src/model.py`, `@data/sales.csv` | Inserts the exact workspace-relative path so the agent reads the right file immediately without exploratory globbing. |

### Automatic `<notebook_context>` & PyTorch / GPU Introspection

Before every turn (when the kernel is idle), cellmate runs a zero-history inspection snippet and prepends `<notebook_context>`:
- Notebook path, kernel working directory, project root, kernel display name, and whether the kernel restarted since the agent's last turn.
- **CUDA GPU line** (when `torch` is already imported and CUDA is active): `GPU: NVIDIA H100 — 14.2 / 80.0 GB allocated (cuda:0)`.
- **ML-aware variable summary**:
  - `torch.nn.Module`: class name, parameter count (`124.40M params`), device (`cuda:0`), and `train` / `eval` mode.
  - `torch.Tensor` / NumPy arrays: `shape`, `dtype`, non-CPU `device`, `grad` (`requires_grad=True`), and `[HAS NaN!]` / `[HAS Inf!]` alerts on floating-point tensors (`<= 1M` elements).
  - Pandas DataFrames: `shape=(rows, cols)` and column names.
- **Stale-edited cells**: Any code cell you edited after executing without re-running yet, so the agent knows its displayed output reflects older code.
- **Cells run since last turn**: Full code and outputs (including parsed HTML/Pandas `Styler` tables, Markdown/LaTeX outputs, SVG text labels, and Plotly figure summaries) for up to 12 cells you executed manually since the agent's previous turn.
- **First-turn context**: Full notebook cell outline, branch lineage (`forked_from`), and `<project_research_notes>` from `RESEARCH.md` or `.cellmate/notes.md`.

---

## 5. Inline Diffs, Clarifying Choice Chips & Non-Blocking Long Runs

### Reviewing Edits & Risky Code

![In-editor CodeMirror unified merge diff waiting for approval](fix-approval.png)

- **Cell edits, hunk controls & keyboard approvals**: Proposed edits to your own code or markdown cells appear directly in the cell's editor via CodeMirror's unified merge view (red deleted lines, green added lines with word-level highlights, and collapsed unchanged stretches on long cells). Click **`Revert hunk`** on any individual chunk you want to discard, tweak code right inside the editor, and press **`Alt+Enter`** (or **`Ctrl/Cmd+Enter`** inside the waiting cell) to **Accept and run**—or **`Alt+Backspace`** to **Reject** with an optional note.
- **Highlight-to-Ask & Plot Region Cropping**:
  - Highlight any slice of text in a cell output, table, stack trace, or rendered Markdown cell to open a floating **`Ask inline` · `Ask in Chat`** pill with the exact lines quoted.
  - Hold **`Alt` and drag** over any figure (or click **`Crop & Ask`** below a plot) to draw a region rectangle and attach the cropped PNG + `@[cell]` straight into `AskLine` or Research Chat.
- **Per-cell runtime, peak ΔVRAM & `>20s` OS desktop notifications**:
  - Every executed code cell records a subtle footer pill (`85 ms` or `3.40 s · peak 14.2 GB (+1.6 GB VRAM)`), persisted in cell metadata across reloads.
  - Cells or agent turns running longer than `notifyLongRunsSeconds` (default `20` seconds) that finish while JupyterLab is unfocused fire an OS desktop notification—clicking it focuses the tab and scrolls straight to the finished cell.
- **Risky `run_cell` calls**: Shell commands, file deletions/moves, package installs, and overwrites of existing (or computed-path) files pause with an amber footer bar (`Run (Alt+↵)` / `Skip (Alt+⌫)` + optional reason). Declining removes the unexecuted cell cleanly and passes your reason back to the agent so it adapts.

### Clarifying Choice Chips & Non-Blocking Prompt Queue

![Inline clickable choice chips and non-blocking queued follow-up prompt](choice-chips-and-queue.png)

- **Clickable choice chips (`ask_researcher`)**: Instead of ending a turn early with a prose question, the agent can call `ask_researcher(question, options, allow_multiple?)`. Click an option chip, press number keys **`1`–`6`** directly on your keyboard, or type custom instructions and press `Enter` to resume the turn immediately with zero chat clutter left behind.
- **Queueing follow-ups during long runs**: While a training cell or agent turn is running, `AskLine` displays a live status strip (`● Claude: Running a cell  2 min 14 s  [Stop]`) while keeping the input box editable. Press `Enter` to queue one or more follow-up steps (`Queued #1`, `Queued #2`):
  - **Edit** pulls a queued prompt (and its attached images) back into the ask box.
  - **Remove** deletes it from the queue.
  - If the running turn finishes with `ok`, the next queued prompt starts automatically. If the running turn errors or is stopped by you, the queue **pauses** (`Paused` + **Send now**) so dependent steps don't cascade blindly after a failure.
- **Browser tab status badges**: When you switch to another browser tab or PDF viewer during a long run, the JupyterLab tab title updates to `● …` (running), `? …` (waiting for your approval or choice-chip answer), `✓ …` (completed while away), or `! …` (stopped with error), clearing automatically once you focus the tab.
- **Turn folding, Steps, Undo & Retry**:
  - Hover any completed request cell to reveal `Collapse` (hides intermediate code cells while keeping the concluding markdown note visible), `N steps` (expandable model reasoning + `peek()` code/outputs + read/search log), `Verify with …`, `Fork`, `Retry`, and `Undo`.
  - **Undo** reverses every notebook mutation from that turn: deletes cells it added, restores cells it deleted (with original outputs and execution counts), moves reordered cells back to their original indices, restores edited cells and their pre-edit outputs, and reverts `.py` modules it wrote. It also clears the turn from the agent's context. **Delete** removes the request too, and **Rewind here** removes everything below the turn.

---

## 6. Cross-Agent Peer Verification & The Research Drawer

![Research Drawer open alongside a cross-agent verification turn and pinned figure](research-drawer.png)

### Cross-Agent Verification (`Verify with Claude / Antigravity`)

When both `claude` and `agy` are installed, every finished turn offers **Verify with Claude** (if Antigravity ran it) or **Verify with Antigravity** (if Claude ran it). Clicking it inserts a verification turn (marked with a square margin bead) directly below the turn and instructs the reviewer agent to run read-only `peek()` assertions in the live kernel—checking tensor shapes, broadcasting traps (`(N, 1)` vs `(N,)`), train/val/test index overlap, NaNs/Infs, silent row drops, `model.eval()` / `torch.no_grad()`, seed determinism, and equation fidelity—reporting a concise, evidence-backed verdict note.

### Using the 3-Tab Research Drawer (`Ctrl/Cmd+Shift+L`)

![Dwell DataFrame hover card alongside the Inspect tab's SVG variable sparkline and A/B Figure Swipe Comparator](inspector-and-comparator.png)

![Checkpoints timeline in the Research Drawer's Notebook tab](checkpoints-drawer.png)

Press `Ctrl/Cmd+Shift+L` (or type `/drawer`, or click the thread icon in JupyterLab's right sidebar strip) to open the **Research Workbench** drawer. A fixed **Quick Actions** bar (`Check`, `Fork`, `+ Snapshot`, `Report .md`, `Script .py`) sits above three focused tabs:

1. **`Notebook` Tab — Turns & Outline + Checkpoints Timeline**:
   - **Turns & Outline**: Jump to any markdown `#` heading or agent turn (auto-expanding if folded), or **Fold turns** / **Expand turns** across the entire notebook.
   - **Checkpoints Timeline**: Out-of-band snapshots stored in `~/.local/state/cellmate/projects/<slug>/checkpoints/` (never bloating git commits). Auto-saved before `/clean` and before turns that edit/delete/move your cells, or manually via **`+ Snapshot`** / `/checkpoint [label]`. Each snapshot offers **`Restore`** (which auto-saves a `"Before restore"` safety snapshot first!) and **`Fork`** (opens the snapshot as a new `.ipynb` tab).
2. **`Inspect` Tab — Live Variables, Dwell Hover Cards & Pinned A/B Comparator**:
   - **Live Variables & ~450ms Dwell Hover Cards**: Filterable list of live kernel variables (`!` badge if any tensor/array contains `NaN`/`Inf`). Click any variable—or hover ~450ms over its identifier inside any code cell or Markdown note—to view min/mean/std/quantiles + an inline **SVG histogram sparkline** (for tensors/arrays), column dtypes/null counts + a **3-row preview table** (for DataFrames), or parameter counts/layers (for `nn.Module`), with 1-click `@var` and `Ask in Chat`.
   - **Pinned Results & A/B Figure Comparator**: Pin any 2+ plots to unlock an interactive A/B comparator right inside the drawer (plus a 1-click full-resolution **`Expand`** lightbox) with **`Swipe`** split-curtain, **`Blend`** opacity cross-fade, **`Diff`** pixel-difference heatmap (`% pixels differ`), and **`Compare inline` / `Compare in Chat`**.
3. **`Project` Tab — Project Lab Notes & Notebooks**:
   - **Project Lab Notes (`RESEARCH.md` / `.cellmate/notes.md`)**: Shared persistent markdown pad auto-synced across tabs and injected into `<notebook_context>` on the first turn of new notebooks.
   - **Project Notebooks**: Quick switcher showing recent `.ipynb` files with live open indicators (`●`) and 1-line summaries.

---

## 7. General Research Chat Window & Live Quota / Hardware Telemetry

### General Research Chat (`Ctrl/Cmd+Shift+I` or `/chat`)

![Side-by-side Research Chat window with LaTeX math, read-only kernel peek, and Run in notebook action](research-chat.png)

When you want to brainstorm experimental designs, ask conceptual or mathematical questions, or explore hypotheses about your live kernel variables **without creating request/code cells in your notebook**, open **Research Chat**:

- **Persisted Multi-Tab Threads & `Open as notebook`**:
  - Click **`+`** in the chat tab strip to spin up separate threads (e.g., *Paper Math* vs. *Loss Debugging*); tabs auto-title from your first question, can be renamed by double-clicking, and persist across server restarts in `~/.local/state/cellmate/projects/<slug>/chats.json` without dirtying `git status`.
  - Click **`Open as notebook`** in the chat header to promote the active thread into a clean `.ipynb` file—splitting Markdown/LaTeX prose and fenced Python blocks into alternating Markdown and runnable Code cells—and open it immediately in JupyterLab.
- **Opening & Docking**:
  - Press `Ctrl/Cmd+Shift+I`, type `/chat [question]` in the notebook's ask line, or click the chat bubble icon in JupyterLab's right sidebar strip.
  - Click **`Split`** in the chat header to dock Research Chat 50/50 side-by-side next to your active notebook in the main work area; click **`Sidebar`** (or close the split tab) to return it to the right sidebar.
- **`+ Notebook` Read-Only Context Toggle**:
  - Enabled by default whenever a notebook is open (displaying `+ <notebook-name>`).
  - Attaches `<notebook_context>` (your active/selected cell, live kernel variable shapes/dtypes/VRAM, and any `@[cell]` or `@notebook.ipynb` mentions) and exposes **strictly read-only** `peek()` and `read_notebook()` MCP tools—mutating tools (`run_cell`, `edit_cell`, `delete_cell`, `move_cell`, `insert_markdown`) are absent from the chat agent's MCP schema and blocked on the server.
  - Click the `+ <notebook-name>` pill to toggle notebook attachment off for pure general Q&A.
- **Native Markdown, LaTeX & 1-Click Notebook Bridge**:
  - Responses stream through JupyterLab's native Markdown + MathJax/LaTeX renderer alongside a collapsible **`Thinking · N lookups`** trace.
  - Every code block features **`Copy`**, **`Insert cell`** (inserts below the active notebook cell without executing), and **`Run in notebook`** (inserts below the active cell and executes immediately in the kernel).
  - Click **`Insert as note`** on any assistant reply to insert the full formatted Markdown derivation into your active notebook.
  - Supports the same model & effort/thinking selector, `@`-mention autocomplete, and pasted/dropped images as `AskLine`. Click **`Clear`** to reset the chat conversation.

### Antigravity Quota, Claude Rate Limits & System Usage Popover

![Clickable Quota & System Usage popover above the status bar](usage-popover.png)

- **Status bar summary**: Displays concise live telemetry at the bottom left of JupyterLab—for example:
  `GPU 68% · 14.2/24.0 GB    Claude 34% 5h · 12% wk    Antigravity 44% 5h · 28% wk · 2% ctx`
  (turning amber when any 5-hour quota reaches ≥80%, weekly quota reaches ≥90%, or GPU VRAM reaches ≥90%).
- **Detailed Quota Popover**: Click the status bar item to open the **Quota & System Usage** popover:
  - **Antigravity**: Queries `agy usage --json` (on startup, after Antigravity turns, and when clicking **Refresh**) to render 5-hour and weekly progress bars, `% used / % left`, and relative reset countdowns for both **`Gemini Models`** and **`Claude and GPT models`**, plus your subscription tier badge (from `agy acp`) and the active notebook's context token meter.
  - **Claude Code**: Shows 5-hour and 7-day rate-limit utilization bars and reset time.
  - **Compute & Memory**: Shows per-GPU VRAM and compute utilization meters (`nvidia-smi`) and System RAM usage.
- **Terminal check**: Run `cm --usage` from any shell to print Antigravity's 5-hour and weekly quota pools and agent CLI availability without opening a browser.

---

## 8. Reproducibility Doctor, Forking & Distilling Artifacts

![Reproducibility Doctor catching an edited-since-run cell, ghost variable, and missing seed](reproducibility-doctor.png)

### What the Reproducibility Doctor Checks

Clicking **Check** in the Research Drawer (or running `/clean` or `cm --check`) analyzes all code cells in top-to-bottom order using IPython's input transformer, Python's `ast`, execution counts, and the live kernel namespace:

| Diagnostic | Severity | Meaning |
|---|---|---|
| `ghost_var` | Error | Cell `i` reads a variable that no cell `<= i` defines, while that variable currently exists in live kernel RAM (e.g. from a cell you deleted or edited earlier). Restarting the kernel will break `Run All`. |
| `defined_later` | Error | Cell `i` reads a variable that is only defined in a later cell `j > i` below it. |
| `undefined_var` | Error | Cell `i` reads an unbound name not defined in any cell above it or in Python builtins. |
| `syntax_error` | Error | Cell `i` contains invalid Python/IPython syntax. |
| `stale_edit` | Warning | Cell `i` was edited after its last execution (`Edited since [N]`), so its displayed outputs and kernel state are out of date. |
| `out_of_order` | Warning | Execution counts decrease moving down the notebook (e.g. `[5]` above `[2]`). |
| `unexecuted` | Warning | A non-empty code cell above executed cells has never been run (`[ ]`). |
| `missing_seed` | Warning | Stochastic/ML calls (`torch.randn`, `nn.*`, `DataLoader`, `np.random.*`, `random.*`) appear with no seed call (`manual_seed`, `np.random.seed`, `default_rng`, `random.seed`, `set_seed`, etc.) anywhere in the notebook. |

Clicking any issue card in the drawer jumps straight to the offending cell; clicking **Fix with agent** asks the active agent to call `check_reproducibility()` and clean up the issues so the notebook runs top to bottom.

---

## 9. Going Back: Delete, Rewind & a Clean Agent Context

Once a dead end is in an agent's conversation it keeps steering the agent, even after the cells are gone. cellmate treats the notebook as the record. Whenever turns are removed, the agent's session is reset. The next turn starts fresh from the cells that remain: it gets a note that the notebook was rewound, the outline, and the live kernel state.

![Hovering a request shows Rewind here and Delete; the Drawer outlines the turns](going-back.png)

| To… | Do | What happens |
|---|---|---|
| Remove one turn | Hover the request → **Delete**, or **×** on the turn in the Drawer outline | Request and answer cells removed, its cell/`.py` edits reverted, agent context reset |
| Go back to a point | Hover a request → **Rewind here**, **Rewind** in the Drawer outline, or *Rewind notebook & agent context to active cell* in the command palette | Everything below that turn removed, latest turn first, so edits to earlier cells and `.py` files revert cleanly |
| Reword the last prompt | `/rewind` | Last turn removed; its prompt (and images) back in the ask line |
| Remove several | `/rewind N`, `/rewind here` | Last N turns, or everything below the active cell |
| Keep cells, forget the conversation | `/reset` or **New conversation** | No cells change |

- **Deleting a request cell yourself** (`D, D`, cut) clears that turn from the agent's context but leaves its answer cells, since you may have cut the request to paste it elsewhere. A toast offers to delete them, and to revert the turn's `.py` edits.
- **Every destructive step saves a checkpoint first.** The toast's **Undo** puts the notebook back exactly as it was, and the checkpoint stays in the Drawer's timeline. `.py` files reverted by a delete or rewind are not re-applied by Undo.

  ![The toast after deleting a turn, with Restart & Run and Undo](rewind-toast.png)
- **Kernel state**: deleting cells doesn't un-run them. **Restart & Run** in the toast restarts the kernel and re-runs the remaining cells, and `/clean` or **Check** flags ghost variables.
- **Research Chat**: hover one of your messages → **Edit & rewind** (drop it and everything after it, and put it back in the input box) or **×** (drop it and everything after it). The next reply starts a fresh agent session seeded only with the messages you kept.

---

## 10. Keeping Helper Code Out of the Notebook

Code that's useful but isn't part of the story has three homes:

1. **Folded helper cells** (the notebook stays self-contained). The agent passes `helper=True` for cells that only define bulky utilities, and you can click **Fold as helper** on any code cell. The cell collapses to a one-line signature bar (`ƒ plot_ablation_grid(df, baseline) · class MetricMeter (74 lines)`, with **Expand** and **Extract to .py**). It still runs with **Run All** and appears in the `.py` script export. The Markdown report moves it into a collapsible *Appendix: Helper Definitions*.
2. **Project modules written by the agent.** By default the agent keeps code in the notebook. It writes `.py` files, only through `write_module` / `edit_module`, when you ask for a module, `@`-mention a `.py` file, run `/extract` or `/modularize`, or when it's fixing or extending a local module the notebook already imports. Each write appears on the turn as a module card (path, new or changed functions and classes, diff, **Open split**). New files are written immediately. Edits to an existing file the agent didn't create wait for approval as an inline diff (`Alt+Enter` accept, `Alt+Backspace` reject; toggle with `askBefore.editProjectFiles`). Paths must be project-relative `.py` files, and code with a syntax error is refused. Turn **Undo** reverts `.py` changes.
3. **Extract to .py** (`/extract`, or the button on a code cell). This opens a dialog to choose the companion `helpers/<notebook>_helpers.py` or a `src/` module, new or appended. AST analysis carries over the imports and constants the definitions use from earlier cells. The cell is replaced by `from … import …` and re-run. `/modularize` does this for the whole notebook and opens a clean `<name>-driver.ipynb`.

Supporting this:

- **Hot reload**: the kernel runs `%autoreload 2`, and modules cellmate writes are reloaded immediately. Project `.py` files are watched. When one changes after a cell importing from it last ran, the cell shows `src/model.py updated since [4] · Re-run`, flagging objects (e.g. a `model = MyNet()`) built from the old code.
- **`@file.py:Symbol` mentions** (`@src/model.py:RotaryAttention`) put that definition's source into the agent's context.
- **The Drawer's Project tab** lists project modules and their functions and classes. Click one to open the file split-screen at that line, or **@** to mention it.
- The kernel's `PYTHONPATH` includes the project root and, if present, `src/`.

---

## 11. Configuration Settings & Troubleshooting

### Settings (`Settings → Settings Editor → Cellmate`)

```json
{
  "agent": "claude",
  "claudeModel": "",
  "claudeEffort": "",
  "agyModel": "",
  "agyEffort": "",
  "askBefore": {
    "shell": true,
    "delete": true,
    "install": true,
    "overwrite": true,
    "editMyCells": true,
    "editProjectFiles": true
  },
  "suggestRename": true,
  "notifyLongRunsSeconds": 20
}
```

What each setting does, how to rebind shortcuts, the command-palette commands, and every file and directory cellmate writes are in **[Configuration](configuration.md)**.

### Troubleshooting

- **"Not connected to the notebook server"**: The background JupyterLab server may have shut down after idling with no open kernels, or restarted on a new port. Run `cm` (or `cm --status` / `cm --logs`) in your project folder.
- **Inspecting server & agent errors**: Run `cm --logs` in your project directory to inspect `~/.local/state/cellmate/logs/<project-slug>.log`.
- **Model list shows "Listing Antigravity's models…"**: `agy acp` takes ~1–2 seconds to initialize a session on cold start; once ready, its models and thinking levels populate automatically and are cached in `~/.local/state/cellmate/catalog.json`.
- **Terminal IPython / VS Code notebooks (legacy magics)**: While active development focuses on the JupyterLab extension, you can still run `%load_ext cellmate` in any IPython kernel to use `%%claude [-m MODEL] [-e EFFORT] [-c] [--ask]`, `%%agy [-m MODEL] [-e EFFORT] [-c] [--ask]`, `%claude_code`, and `%claude_reset`.

Every error message cellmate prints, what it means and what to do, plus an FAQ: **[Troubleshooting & FAQ](troubleshooting.md)**.
