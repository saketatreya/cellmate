# Agent tools & context

The agents act on your notebook only through a set of **notebook tools**. cellmate serves them as an MCP server named `notebook`. This page lists each tool: its arguments, what happens in the notebook, what needs your approval, and what the agent gets back. It also covers what the agent is told, what it sees at the start of each turn, and how conversations are kept.

- [The tools at a glance](#the-tools-at-a-glance)
- [Tool reference](#tool-reference)
- [Tools in Research Chat](#tools-in-research-chat)
- [The agents' built-in tools](#the-agents-built-in-tools)
- [What the agent is told](#what-the-agent-is-told)
- [What the agent sees each turn](#what-the-agent-sees-each-turn)
- [Slash commands and buttons that send prompts](#slash-commands-and-buttons-that-send-prompts)
- [Turns, conversations and sessions](#turns-conversations-and-sessions)

---

## The tools at a glance

| Tool | Changes | Runs in | Asks you first when… |
|---|---|---|---|
| `run_cell(code, helper?)` | adds a code cell and runs it | your kernel | the code is risky (shell, delete, install, overwrite) |
| `peek(code)` | nothing (no cell) | your kernel | never; risky code is **refused** |
| `edit_cell(cell_id, code, run?)` | rewrites a cell, re-runs it | your kernel | it's your cell (shown as a diff), or the new code is risky |
| `insert_markdown(markdown, after_cell_id?)` | adds a markdown cell | the browser | never |
| `delete_cell(cell_id)` | removes a cell | the browser | it's your cell |
| `move_cell(cell_id, after_cell_id)` | reorders cells | the browser | never (Undo moves it back) |
| `read_notebook(cell_ids?, include_outputs?)` | nothing | the browser | never |
| `ask_researcher(question, options, allow_multiple?)` | nothing (choice chips) | the browser | always: it *is* a question |
| `propose_plan(steps, prediction, goal?, estimate?)` | nothing (a plan card) | the browser | always: it waits for **Go** |
| `resolve_prediction(outcome, evidence)` | records the plan's outcome on the request | the browser | never |
| `check_reproducibility()` | nothing | browser + server | never |
| `log_run(name, metrics, config?, notes?, cell_id?)` | appends to `.cellmate/runs.jsonl` | the server | never |
| `log_finding(note, kind?, evidence_cell_ids?)` | appends to `.cellmate/findings.jsonl` and the lab notes | the server (the browser fingerprints the evidence) | never |
| `search_project(query)` | nothing | the server | never |
| `write_module(path, code, summary?)` | creates or replaces a project `.py` | the server | the file already existed and the agent didn't create it (shown as a diff) |
| `edit_module(path, old_string, new_string, summary?)` | edits a project `.py` | the server | same as `write_module` |

"Your cell" means any cell the current turn didn't create, including cells from earlier agent turns.

---

## Tool reference

### `run_cell`

| Argument | Type | Notes |
|---|---|---|
| `code` | string, required | Python in IPython syntax: `%magics` and `!shell` work. |
| `helper` | boolean | `true` for cells that only define bulky utility functions or classes. |

**In the notebook:** a code cell is inserted below the agent's previous cell in this turn. The first one goes below the request cell, or below the target cell for a `Ctrl/Cmd+K` request. It's tagged with the turn, scrolled into view, and run in your kernel. Helper cells collapse to a one-line signature bar (`ƒ plot_grid(df, col) · class Meter`). This happens when `helper=true`, and also, without the flag, for any cell that only defines functions or classes and is at least 22 lines long.

**Approval:** the server checks the code with the [risk checker](security.md#what-the-risk-checker-flags). If it finds a risk whose `askBefore` setting is on, the cell waits with an amber **Run (Alt+↵) / Skip (Alt+⌫)** bar and an optional reason box. You can edit the code before clicking Run. If you Skip, the cell is removed.

**Result for the agent:**

- `[cell 1a2b3c4d]`, then the text output: streams, `text/plain`, HTML tables converted to text, LaTeX/markdown, SVG labels, Plotly figure summaries. ANSI colour codes are stripped, and progress bars keep only their final state. Output longer than 20,000 characters keeps its beginning and end, with a `[N chars truncated]` marker in between. Tracebacks keep their last 40 lines.
- Up to 4 figures, as images.
- If you edited the code before running it: "The researcher edited your code before running it. It now reads: …".
- If it raised: `[the code raised an error]` plus the traceback, and the result is marked as an error.
- If you interrupted it: an instruction to stop and wait for you.
- If you skipped it: "The researcher declined this: *your reason*. Don't retry it as is."

### `peek`

| Argument | Type |
|---|---|
| `code` | string, required |

Runs code in the kernel **without adding a cell** and without storing it in IPython history. Use it for quick looks such as `df.head()`, `.dtypes`, a tensor's `.shape` or `.device`, a NaN check, or listing a folder. The look shows up under **N steps** on the request, with its code and output.

The server refuses `peek` outright if the code has *any* risk, or writes or appends to *any* file, even a new one. The agent is told to use `run_cell` instead, which asks where needed. These refusals don't depend on your `askBefore` settings.

### `edit_cell`

| Argument | Type | Notes |
|---|---|---|
| `cell_id` | string, required | The first 8 characters are enough. |
| `code` | string, required | The cell's new source (code or markdown). |
| `run` | boolean | Default `true`. Re-run the cell after editing (code cells only). |

- **Request cells can't be edited.** The agent gets an error.
- **Its own cells from this turn** are changed immediately.
- **Your cells:** before the first change to one of your cells in a turn, cellmate saves a checkpoint labelled `Before: <your request>`. If `askBefore.editMyCells` is on (or the new code is risky), the change appears **inside the cell's editor as a word-level unified diff**. Each hunk has a **Revert hunk** button, and you can type into the proposed code. `Alt+Enter` accepts (and runs), `Alt+Backspace` rejects (with an optional reason).
- The original source, outputs and execution count are kept, so **Undo** restores the cell exactly.

**Result:** like `run_cell`, or "Edited; not run." when `run` is false or the cell is markdown. If you changed the proposal before accepting, the agent sees the final code.

### `insert_markdown`

| Argument | Type | Notes |
|---|---|---|
| `markdown` | string, required | |
| `after_cell_id` | string | Omit to place it below the agent's previous cell. `""` puts it at the top of the notebook. |

Use it for headings, equations (`$$…$$`) and tables at a specific spot. The agent's ordinary prose doesn't need this tool: it becomes note cells automatically.

### `delete_cell`

| Argument | Type |
|---|---|
| `cell_id` | string, required |

- Cells created in this turn are removed immediately.
- **Your cells**: after a checkpoint, the cell shows "*Agent* wants to delete this cell" with **Delete cell / Keep** (if `askBefore.editMyCells` is on). The deleted cell's source, outputs and execution count are kept, so Undo puts it back at its original position.
- Request cells can't be deleted.

### `move_cell`

| Argument | Type | Notes |
|---|---|---|
| `cell_id` | string, required | |
| `after_cell_id` | string, required | `""` moves it to the top. |

Used to put cells into a working top-to-bottom order. Moves of your cells are recorded (after a checkpoint), so Undo puts them back.

### `read_notebook`

| Argument | Type | Notes |
|---|---|---|
| `cell_ids` | string[] | Only these cells. |
| `include_outputs` | boolean | Default `true`. |

Returns each cell's id, number, type, author (request, agent, or you) and source, plus outputs. Outputs are cut at 4,000 characters per cell in notebooks of 25 cells or fewer, and 800 above that. The whole result is capped at 80,000 characters.

### `ask_researcher`

| Argument | Type | Notes |
|---|---|---|
| `question` | string, required | One short sentence. |
| `options` | string[], required | 2 to 5 short options. |
| `allow_multiple` | boolean | Default `false`. |

Shows clickable **choice chips** on the request cell, with keyboard shortcuts `1`–`6` and a box for a custom answer. The turn pauses (the tab title shows `?`) until you answer, then continues with "Researcher answered: …". Use it when an unspecified paper detail or a methodological choice would change the result. The alternative is the agent guessing, or ending its turn with a question in prose.

### `propose_plan`

| Argument | Type | Notes |
|---|---|---|
| `steps` | string[], required | 2 to 8 short steps, in order. |
| `prediction` | string, required | What the results should show, specific enough to be wrong. |
| `goal` | string | One sentence: what the work should establish. |
| `estimate` | string | Rough time and compute, such as `~10 min on 1 GPU, 2 GB download`. |

Shows a plan card on the request with **Go** and **Change** and a notes box, and the turn waits (status *Waiting for you to approve the plan*). The approved plan is stored in the request cell's metadata (`cellmate.plan`).

**Result:** "The researcher approved the plan. Go ahead…", with your notes when you typed any. **Change** returns "The researcher wants a different plan: *your text*. Revise it and propose again…". If the turn is stopped, it gets the usual stopped message.

The agents are told to call it before expensive or open-ended work: training, anything likely to take more than a couple of minutes, large downloads, GPU jobs, or a request that needs more than about four steps or a new direction. The `planFirst` setting and `/plan` change that per request (see [What the agent sees each turn](#what-the-agent-sees-each-turn)).

### `resolve_prediction`

| Argument | Type | Notes |
|---|---|---|
| `outcome` | string, required | `held`, `failed` or `inconclusive`. |
| `evidence` | string, required | One or two sentences citing the results. |

Records the outcome on the turn's approved plan: the request's plan line, the Drawer's outline and the exported report show it. Refused when the turn has no approved plan. **Result:** "Recorded: the prediction held." (or failed, or was inconclusive).

### `check_reproducibility`

No arguments. The browser collects the cells, the names in the live kernel, and which cells were edited since they last ran. The server's doctor then audits them. The agent gets a summary line and one line per issue, such as `[ERROR] [cell 1a2b3c4d] Cell 5 depends on ghost variable …`. The checks are described in the [user manual](usage.md#what-the-reproducibility-doctor-checks).

### `log_run`

| Argument | Type | Notes |
|---|---|---|
| `name` | string, required | Short and distinguishing, such as `resnet18 lr=3e-4 aug`. |
| `metrics` | object, required | Final metrics, such as `{"val_acc": 0.912, "val_loss": 0.31}`. |
| `config` | object | The settings that distinguish this run: hyperparameters, data, seed. |
| `notes` | string | Anything else worth knowing. |
| `cell_id` | string | The cell that produced it. Defaults to the agent's last `run_cell` or `edit_cell`. |

Appends a record to `.cellmate/runs.jsonl` with the notebook, the cell, the time, the agent, and the git commit (with `dirty` when there were uncommitted changes). Nested config and metrics are flattened (`optim.lr`). Every open Drawer's **Runs** list updates. **Result:** "Logged run 3fa2c1d0 (resnet18 lr=3e-4 aug) in .cellmate/runs.jsonl."

### `log_finding`

| Argument | Type | Notes |
|---|---|---|
| `note` | string, required | One or two sentences, with the key numbers. |
| `kind` | string | `result` (default), `ruled_out` or `open_question`. |
| `evidence_cell_ids` | string[] | Cells in this notebook whose outputs support it. |

When there are evidence cells, the server asks the browser for a fingerprint of each cell's outputs (a hash of the output text and images, ignoring execution counts). The finding goes to `.cellmate/findings.jsonl`, and a bullet goes into the lab notes: `RESEARCH.md` if it exists at the root, otherwise `.cellmate/notes.md`, created with a `# Project Research Notes` heading. The bullet names the evidence and the time: `- weight decay 0.05 beats 0.1 (evidence: abl.ipynb [7])  *[2026-12-22 14:03]*`. Ruled-out ideas and open questions are prefixed *Ruled out:* and *Open question:*.

Later, when a cited cell's output fingerprint changes or the cell is deleted, the browser marks the finding `changed` or `gone`. The Drawer flags it, and the agent's project memory lists it as needing a re-check.

**Result:** "Recorded finding 8c1e02aa in .cellmate/findings.jsonl and .cellmate/notes.md.", plus a note about any cell id that didn't exist. The agents are told to call it when you ask to save a takeaway, after `/ablate`, and for results worth keeping.

### `search_project`

| Argument | Type |
|---|---|
| `query` | string, required |

Searches findings, runs, the lab notes, and every notebook's request cells, notes, code and outputs (undone turns are skipped). Every word of the query must appear. Up to 20 hits come back, each with a snippet around the match, ranked by how often the words occur. Findings weigh most, then runs, notes, request cells and agent notes, then code and outputs:

```
- [finding] finding 3da786e9 (sweep.ipynb): A smaller learning rate helps: val_acc 0.94
- [run] run 1b7f0c2e (sweep.ipynb): lr=0.01 lr=0.01 seed=0 val_acc=0.94 val_loss=0.06
- [request] sweep.ipynb cell 4 [id 9f3c01ab]: experiment lr 0.01
```

Also available in Research Chat.

### `write_module`

| Argument | Type | Notes |
|---|---|---|
| `path` | string, required | Project-relative, for example `src/metrics.py` or `helpers/eda_helpers.py`. |
| `code` | string, required | The whole module. |
| `summary` | string | One line, shown on the module card. |

### `edit_module`

| Argument | Type | Notes |
|---|---|---|
| `path` | string, required | Must exist. |
| `old_string` | string, required | Exact text in the file. Its first occurrence is replaced. |
| `new_string` | string, required | |
| `summary` | string | |

Both module tools run on the server. The browser is only involved for approval.

1. **Path rules:**
   - `.py` is added if missing.
   - `..` is refused, and so is any path through `.git`, `.venv`, `venv`, `env`, `node_modules`, `__pycache__`, `.cellmate`, `dist`, `build` and similar folders.
   - The resolved path must stay inside the project.
   - The file name is made importable: other characters become `_`, and a leading digit gets a `mod_` prefix.
2. **Syntax check:** the result must parse as Python, or the agent gets the `SyntaxError` and line number.
3. **Review:** if the file existed and the agent didn't create it earlier in this notebook's conversation, you see an inline diff with **Accept / Reject**, and you can edit the proposed content. This is controlled by `askBefore.editProjectFiles`. New files are written immediately.
4. **Write:** atomic, through a temp file. The project's module index and every open Drawer update, and the kernel reloads the module (`%autoreload 2` is active).
5. **On the turn:** a **module card** shows the path, the new or changed functions and classes, a diff, and **Open split**. Undo deletes a file the turn created, or restores the previous content of one it changed.

**Result:** `Created src/metrics.py (importable as `metrics`, hot-reloaded in kernel).` The import name accounts for `src/` layouts: `src/pkg/x.py` imports as `pkg.x` when `src/` has no `__init__.py`.

The agents are told to keep notebooks self-contained by default. They should reach for these tools only when you ask for a `.py` file, `@`-mention one, run `/extract` or `/modularize`, or when the notebook already imports a local module that needs extending or fixing.

---

## Tools in Research Chat

The Research Chat agent gets **only `peek`, `read_notebook` and `search_project`**. The server leaves the other tools out of its tool list and refuses them if called anyway. `peek` and `read_notebook` run against the notebook that was active when you sent the message, and only if **+ Notebook** is on. `search_project` runs on the server and works without a notebook. `peek` follows the same rule as in notebooks: refused if the code has any risk or writes any file. Chat never adds or changes cells. Use the **Insert cell**, **Run in notebook** and **Insert as note** buttons for that.

---

## The agents' built-in tools

Besides the notebook tools, each agent CLI has its own built-in tools. cellmate restricts them:

| Agent | Allowed | Not allowed |
|---|---|---|
| Claude Code | `Read`, `Glob`, `Grep`, `WebSearch`, `WebFetch` (passed as `--tools`; together with the notebook tools, also as `--allowedTools`) | Everything else: no `Bash`, `Edit`, `Write`, … Your own MCP servers aren't loaded (`--strict-mcp-config`). |
| Antigravity | Permission requests for reading, searching, fetching and thinking are granted | Terminal commands and other requests are refused, and show up as a warning in **N steps** ("blocked …, only notebook cells may run code"). |

**A known gap:** Antigravity's file-edit tool doesn't ask the client for permission (checked with agy 1.6.1), so cellmate can't block it. Antigravity is told to make every change through the notebook tools, and any direct file edit it makes is flagged as a warning on the turn. See [Security](security.md#known-limits).

Uses of built-in tools appear in **N steps** as activity lines: "read src/model.py", "searched for “AdamW” in src", "searched the web: …".

---

## What the agent is told

cellmate appends its instructions to each CLI's own system prompt (`--append-system-prompt` for Claude; the session prompt for Antigravity). They're in `src/cellmate/server/prompts.py`. In short:

- It's a pair programmer and research collaborator inside your live notebook. Everything it defines persists in your kernel.
- It describes each notebook tool and when to use it: `run_cell` for every step the analysis depends on, `peek` only for looks that change nothing, `edit_cell` to fix a cell instead of adding a corrected copy, the module tools only in the cases listed above, and so on.
- **Prose becomes note cells.** It writes what a lab notebook would keep: what a result shows, what looks suspect (leakage, broadcasting bugs, NaNs, tiny n, a missing `eval()`/`no_grad()`, a result that looks too good), and what it decided and why. It doesn't narrate plans, restate visible output or sign off. It uses `$…$` for math.
- **Code:** one logical step per cell, rerunnable top to bottom on a fresh kernel. It never relies on a peek for state. It looks at data and shapes before assuming them, and labels plot axes.
- **Your things:** it doesn't overwrite or delete your variables or files unless asked. It expects shell commands, deletions, overwrites and installs to need approval and possibly be declined, and adapts if they are. It asks before anything slow or expensive.
- **No side channels:** all work goes through the notebook tools. It doesn't create, edit or delete files any other way.
- **Interrupts:** if a run is interrupted, it stops and waits for you.
- **Plans and memory:** it proposes a plan with a falsifiable prediction before expensive or open-ended work, and resolves the prediction when results are in. It logs experiment runs with `log_run`, records findings with their evidence cells, and searches the project before repeating work that may have been done.
- **Papers:** it uses the papers you mention, reads the PDF with its file tools for more, and cites pages as `[Short title, p. N](papers/x.pdf#page=N)`.

Claude is also told it can read project files and search the web. Antigravity is told it may read and search, but never edit files or run terminal commands with its own tools.

Research Chat uses a different prompt: answer in markdown with `$…$` math and fenced Python blocks, and never modify cells or files.

---

## What the agent sees each turn

Each request starts with a `<notebook_context>` block that the browser and server build just before sending. Your text and any images follow it.

| Part | When |
|---|---|
| Notebook path, kernel working directory (the notebook's folder), project root | Always |
| Kernel name (`Python 3.12 (.venv)`) | Always |
| GPU memory (`NVIDIA H100 — 14.2 / 80.0 GB allocated (cuda:0)`) | When `torch` is already imported and CUDA is active |
| "Branch lineage: forked from …" | First turn of a forked notebook |
| "The researcher rewound the notebook to here…" | First turn after a delete, rewind or Undo reset the conversation |
| "The researcher cleaned up this notebook…" (dead ends, scratch and requests were removed; the cells now in the notebook are the record) | First turn after `/clean` |
| "The kernel was restarted since your last turn…" | After a restart |
| Cells edited since they last ran | When there are any |
| "Out of date: these cells ran before something they depend on changed…", one line per cell with the reason (`x` redefined by `[5]`, reads from an out-of-date cell, `data.csv` changed on disk) | When there are any |
| **Variables in the kernel**: name, type, shape, dtype, device, `requires_grad`, `[HAS NaN!]`/`[HAS Inf!]` for float tensors and arrays up to 1M elements; DataFrame shapes and columns; `nn.Module` parameter counts, device and train/eval mode | When the kernel is idle. When it's busy, a note says so and that the agent's code will queue behind the running cell. |
| `<project_research_notes>`: `RESEARCH.md` / `.cellmate/notes.md`. Over 4,000 characters, the first 40% and the last 60% of that budget are kept, with "[... N characters of older notes omitted here. The full notes are in *path*: read that file when earlier entries could matter.]" between them | First turn of a conversation |
| `<project_memory>`: findings by kind, newest first (up to 8 of each kind, flagged "[evidence has changed since: re-check]" or "[evidence cell was deleted]"); the best three runs for each of the first three metrics; the 5 latest runs. Up to 3,500 characters, then "use search_project" | First turn of a conversation, when the project has findings or runs |
| Notebook outline: one line per cell (number, kind, first line, first error line) | First turn of a conversation |
| `<referenced_notebook>`: a digest of each `@other.ipynb` you mention (requests, notes, code outline with short outputs; up to 6,000 characters) | When mentioned |
| `<referenced_symbol>`: the source of each `@path.py:Symbol` you mention (up to 5, 6,000 characters each) | When mentioned |
| `<paper>`: for each `@papers/x.pdf` (or `#p5`, `#p5-7`) you mention, up to 3: title, authors, year, page count, which page you mean, how to cite it, and the text of those pages or of the first four (up to 12,000 characters, when `pdftotext` or `pypdf` is installed) | When mentioned |
| "Since your last turn the researcher ran:" the code and outputs of up to the last 12 cells you ran yourself (24,000 characters in total; the rest are listed by number) | When you ran cells between turns |
| The cell(s) you asked about with `Ctrl/Cmd+K` or `@[N]` (8,000 characters for one cell, 6,000 each for several) | When attached |

Then:

- **Images** you pasted or dropped: up to 6, PNG, JPEG or WebP. They're sent as native image blocks.
- **A `Ctrl/Cmd+K` request** adds a note that "this", "it" and "here" mean the target cell. It also tells the agent to change that cell with `edit_cell` (you'll see a diff) rather than add a corrected copy, and to add follow-up steps right below it.
- **A verification turn** adds the peer-review instructions (see below).
- **A clean-up turn** (`/clean`) adds the clean-up instructions (see below).
- **Plan first:** `/plan`, or the `planFirst` setting at `always`, adds "(Plan first: before running anything, call propose_plan with your steps, an estimate and a prediction the results could prove wrong, and wait for the researcher's go-ahead. Once results are in, call resolve_prediction.)". At `never` it adds "(No plan needed for this request: don't call propose_plan; just do it.)". Verification and clean-up turns get neither.

The variable listing runs a small snippet in your kernel that doesn't store history and doesn't import `torch` unless your notebook already has.

---

## Slash commands and buttons that send prompts

Some slash commands act directly: `/chat`, `/checkpoint`, `/extract`, `/drawer`, `/rewind`, `/reset`, `/fork` and `/export`. `/clean` is a special turn, described after the table. These ones send a prompt to the agent, with your text substituted:

| Command | Prompt |
|---|---|
| `/verify` (no text, after a turn) | Same as **Verify with …** on the last turn (below). |
| `/verify <focus>` | "Peer-review this notebook (*focus*): verify shapes, leakage, NaNs, eval/seeds, and equations via peek()." Sent to the *other* agent, as a verification turn. |
| `/distill [focus]` | "Distill the experiments and results in this notebook so far into a concise, self-contained markdown summary cell (key setup, metrics/findings, and caveats/next steps)." |
| `/plan <request>` | Your request as is, with the plan-first note above. |
| `/paper [arXiv id] <spec>` | With an arXiv id or link, the PDF is first downloaded into `papers/` and the id is replaced by `@papers/<file>.pdf`, so the paper's text comes with the request. Then: "Reproduce from paper specification: *spec*. First state the equations, tensor shapes, and hyperparameters; call ask_researcher for any ambiguity that affects results; then implement step by step with explicit shape/invariant assertions and a toy sanity check." |
| `/ablate <factor>` | "Run a controlled ablation varying: *factor*. Keep all baseline settings fixed, compare against the baseline in a concise table/plot, and record the takeaway with log_finding." |
| `/modularize [pkg]` | First forks the notebook into `<name>-driver.ipynb` and opens it. Then, in the driver: "Modularize this branched driver notebook into `pkg/`: extract reusable data loaders, model/math components, metrics, and plotting utilities into clean `pkg/*.py` modules using `write_module`, replace the bulky cells in this driver notebook with concise imports + experiment driver steps (removing dead-end scratch cells via `delete_cell`), and execute the driver cells top to bottom to verify reproduction." `pkg` defaults to the project's package folder (`src/<pkg>` if there's exactly one, otherwise `src`). |

**Verify with Claude / Antigravity** (or `/verify` with no text) sends "Verify *Agent*'s turn (“*request*”): check shapes, leakage, NaNs, eval/seed invariants, and assumptions." to the other agent. The turn's request, created cells and edited cells are attached, and the reply is placed right after the turn. The server adds: audit like a rigorous reviewer; don't rely on prose claims; run `peek` checks for shapes and silent broadcasting, leakage, NaNs and silent row drops, `eval()`/`no_grad()`/device consistency, seeds and equation fidelity; don't add cells unless asked to fix something; check the statistics behind each claim (run-to-run noise across seeds or folds, standard errors or confidence intervals, test-set reuse for model selection, fair baselines, uncorrected multiple comparisons, and a fair resolution of any plan's prediction); write one concise, evidence-backed verdict.

**`/clean [instructions]`** (also **Clean up** in the Drawer and *Clean up notebook* in the command palette) sends "Clean up this notebook." plus your instructions as a clean-up turn. The server adds instructions to:

- start with `read_notebook`;
- remove dead ends (failed, abandoned or superseded attempts), scratch (quick looks, duplicates, empty cells) and notes that narrate debugging or are out of date;
- merge cells that belong to one step, and gather imports, constants and seeds into a setup cell near the top;
- order cells to run top to bottom, pass `run=false` when only cosmetics of a slow cell change, and finish with `check_reproducibility()`;
- add a title, a short intro, section headings and a line under each key result;
- keep every result that matters and the findings in the notes; change nothing that is computed, add no analysis, and touch no `.py` files;
- leave the request cells alone, since they're removed automatically, and end with one to three sentences on what changed.

During a clean-up turn, deleting and editing your cells (or earlier turns' cells) doesn't ask first, because a single Undo restores the whole notebook. Risky code still asks. Text the agent writes outside tool calls is shown in the closing toast's **What changed** instead of becoming note cells. When the turn ends `ok`, every request cell and blank cell is removed and the other cells' turn metadata is stripped (helper folding and telemetry stay). Then the conversation is reset, so the next turn gets the "cleaned up" note above. The browser keeps the notebook from before the clean-up, so the toast's **Undo** restores it exactly. It is also saved as the **Before clean up** checkpoint.

**Fix with Claude / Antigravity** under a traceback sends "Fix the error in this cell." as a request on that cell, so the fix arrives as a diff to accept. **Ask about it** opens the `Ctrl/Cmd+K` ask line on the cell. **Fix with agent** in the doctor's report saves a checkpoint, then asks the agent to call `check_reproducibility()` and fix what it reports.

---

## Turns, conversations and sessions

- **One turn at a time per notebook.** While a turn runs, `Enter` in the ask line queues the next request (**Queued #1**, with **Edit** and **Remove**). If the turn ends `ok`, the next queued request starts. If it errors or you stop it, the queue pauses and offers **Send now**.
- **Stopping:**
  - **Claude:** cellmate sends an interrupt, and kills the process if the turn hasn't ended 10 seconds later (the next turn resumes the conversation in a new process).
  - **Antigravity:** cellmate sends `session/cancel`, and kills the process if the turn hasn't ended 15 seconds later.
  - Tool calls still waiting get "Not run: the researcher stopped this turn."
  - Interrupting the kernel (`I, I`) also stops the agent.
- **One CLI process per notebook conversation**, kept alive between turns.
  - Changing the Claude model is a `set_model` request to the running process.
  - Changing Claude's effort restarts the process, which resumes the same conversation.
- **Conversations are saved in the notebook** (`metadata.cellmate.sessions`: one id per agent) and resumed with `--resume` (Claude) or the saved session (Antigravity). Reopening the notebook tomorrow continues where you left off.
  - If the CLI can no longer find the conversation (for example, on another machine), cellmate starts a new one and tells you.
  - If you open a *copy* of a notebook while the original is open, the copy gets fresh conversations, so the two don't write into one conversation.
- **Closing the tab** stops the running turn and cancels pending tool calls. The agent processes are kept for 10 minutes in case you reopen the notebook, then closed.
- **Resetting the conversation** happens on **New conversation**/`/reset`, and also on **Undo, Retry, Delete, Rewind here, `/rewind`**, restoring a checkpoint, deleting a request cell yourself, and after `/clean`. The agent process is closed and the saved ids are cleared, so the next turn starts fresh from what's in the notebook. If the reset came from deleting turns, the next turn's context says the notebook was rewound; after `/clean`, that it was cleaned up. The CLIs can't cut a conversation back to an earlier point, so a fresh conversation is the only way to make the agent forget what was removed.
