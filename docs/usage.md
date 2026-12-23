# cellmate user guide

This is the full manual for using cellmate day to day. It covers every part of the interface: what each button, shortcut, slash command, menu, toast and setting does, what happens behind the scenes when you use it, and the edge cases worth knowing. Read it once from the top to learn the tool, then come back to individual sections as a reference.

Other pages go deeper on particular subjects:

- [Getting started](getting-started.md): installing cellmate and a guided first session.
- [Recipes](recipes.md): step-by-step workflows for common research tasks.
- [`cm` command reference](cli.md): every flag of the launcher, what it prints and what it writes.
- [Configuration](configuration.md): settings, shortcuts, and every file cellmate writes.
- [Security & approvals](security.md): exactly what the risk checker flags, and its limits.
- [Agent tools & context](agent-tools.md): the tools the agents call, and what they see at the start of each turn.
- [Notebook format](notebook-format.md): what cellmate stores in your `.ipynb` files.
- [Troubleshooting & FAQ](troubleshooting.md): error messages and common questions.

**Conventions used here**

- **Ctrl/Cmd** means Ctrl on Linux and Windows and Cmd on macOS. **Alt** is Option on macOS.
- *The agent* is whichever of Claude Code or Antigravity is answering. The interface uses the agent's name ("Claude", "Antigravity"); the examples here say "Claude".
- Labels are written in **bold** exactly as they appear on screen. Text you type is in `code`.
- Screenshots come from a demo project. Your model names, timings and numbers will differ.

---

## Contents

**Part 1: Getting around**

- [Core ideas](#core-ideas)
- [Starting cellmate with `cm`](#starting-cellmate-with-cm)
- [A tour of the screen](#a-tour-of-the-screen)

**Part 2: Working with the agent**

- [Asking for the next step](#asking-for-the-next-step)
- [Asking about a specific cell](#asking-about-a-specific-cell)
- [Writing request cells yourself](#writing-request-cells-yourself)
- [Choosing the agent, model and effort](#choosing-the-agent-model-and-effort)
- [Giving the agent context](#giving-the-agent-context)
- [Papers as sources](#papers-as-sources)
- [Reviewing and approving changes](#reviewing-and-approving-changes)
- [Answering the agent's questions](#answering-the-agents-questions)
- [While the agent works](#while-the-agent-works)
- [After a turn](#after-a-turn)
- [Plans and predictions](#plans-and-predictions)
- [Experiment memory: runs, findings and search](#experiment-memory-runs-findings-and-search)
- [Slash commands](#slash-commands)

**Part 3: Keeping the notebook healthy**

- [Going back: undo, retry, delete and rewind](#going-back-undo-retry-delete-and-rewind)
- [Checkpoints](#checkpoints)
- [Reproducibility](#reproducibility)
- [Cleaning up a notebook (`/clean`)](#cleaning-up-a-notebook-clean)
- [Forking and branching](#forking-and-branching)
- [Helper code and Python modules](#helper-code-and-python-modules)

**Part 4: Panels**

- [The Research Drawer](#the-research-drawer)
- [Inspecting variables](#inspecting-variables)
- [Pinned results and the A/B comparator](#pinned-results-and-the-ab-comparator)
- [Research Chat](#research-chat)
- [Quota and hardware in the status bar](#quota-and-hardware-in-the-status-bar)

**Part 5: Sharing results**

- [Exporting a report or a script](#exporting-a-report-or-a-script)
- [Summaries, findings and lab notes](#summaries-findings-and-lab-notes)

**Part 6: Reference**

- [Settings](#settings)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Command palette](#command-palette)
- [Messages you may see](#messages-you-may-see)
- [Legacy IPython magics](#legacy-ipython-magics)

---

# Part 1: Getting around

## Core ideas

A handful of terms come up throughout this guide.

**Project.** Wherever you run `cm`, you are in a project: the enclosing git repository, or the current folder if there is none. Each project gets one background JupyterLab server and one kernel environment. It also has its own lab notes, checkpoints and Research Chat history.

**Notebook and kernel.** Notebooks are ordinary `.ipynb` files with the stock `python3` kernelspec, so they open in any Jupyter, VS Code or Colab. The kernel runs your project's Python environment. The agent's code runs in that same kernel, so anything it defines (a dataframe, a model, a tensor on the GPU) is there for you afterwards, and the agent can see everything you defined.

**Turn.** A request and everything the agent does to answer it. A turn starts when you send the request. It ends when the agent finishes, when you stop it, or when it fails.

**Request cell.** Your request is saved as a markdown cell in the notebook and marked as a request in the cell's metadata. A dot in the left margin, the *bead*, marks it.

**Answer cells.** The code cells the agent adds and runs, and the *note* cells (short markdown) it writes between them. A vertical line in the margin, the *margin thread*, runs from the request's bead down through all of its answer cells.

**Bead states.**

| Bead | Meaning |
|---|---|
| Coloured, pulsing | The agent is working on this turn |
| Amber | Waiting for you: an approval or a question |
| Grey | Finished |
| Hollow ring | A draft that hasn't been sent, or a turn that was stopped or undone |
| Red | The turn failed with an error |
| Square instead of round | A verification turn (from `/verify` or **Verify with …**) |

**Conversation (session).** Each agent keeps one conversation per notebook, so a follow-up such as "now do the same per region" needs no re-explaining. The conversation id is saved in the notebook's metadata, so the conversation survives reloading the page and restarting the server. Claude and Antigravity have separate conversations in the same notebook.

**The notebook is the record.** Whenever turns are removed from the notebook (by undo, delete, rewind, restoring a checkpoint or cleaning up), cellmate resets the agent's conversation. The next turn starts a fresh conversation from the cells that remain, plus a note saying what happened. A dead end you removed therefore can't keep steering the agent.

**A turn runs in your browser tab.** The agent's tools act through the page: the notebook's tab inserts the agent's cells, runs them in the kernel and sends the results back. So a turn needs the notebook open in a browser tab until it finishes. Switching to another tab or window, or minimising the browser, is fine (see [Working in other tabs](#working-in-other-tabs)). **Closing or reloading the tab, or letting the computer sleep, stops the turn.** A cell that was already running keeps running in the kernel. When you open the notebook again, the conversation is still there: click **Retry** on the request or send a follow-up.

**Python only.** cellmate works with Python kernels. Everything it reads from your code (the live variables, the reproducibility check, out-of-date tracking, module extraction) assumes Python, and other languages such as R or Julia aren't supported.

**What the agent can do.** The agent acts on the notebook only through a fixed set of tools:

- run a new code cell;
- *peek* (run code without adding a cell);
- edit, delete or move cells;
- add a markdown cell;
- read the notebook;
- ask you a multiple-choice question;
- propose a plan and wait for your go-ahead, then record whether its prediction held;
- check reproducibility;
- log an experiment run (its config and metrics) to the project's run registry;
- record a finding, tied to the cells whose output supports it;
- search the whole project: notebooks, findings, runs and lab notes;
- write or edit project `.py` modules.

Claude Code also has its read-only built-in tools, for reading and searching files. Neither agent can create, change or delete files any other way. Code that runs shell commands, installs packages, or deletes or overwrites files waits for your OK. So do edits to cells you wrote. See [Reviewing and approving changes](#reviewing-and-approving-changes), and [Agent tools & context](agent-tools.md) for the full tool list.

---

## Starting cellmate with `cm`

### Opening a notebook

Run `cm` from a terminal in your project folder:

```bash
cm                  # a new notebook named after today's date: 2026-12-23.ipynb (then -2, -3, …)
cm eda              # open eda.ipynb in the current folder, creating it if needed
cm eda.ipynb        # the same as `cm eda`
cm exp/vit          # open exp/vit.ipynb; folders are created as needed
```

`cm` prints one line describing what it did, followed by the server's URL:

```text
→ eda.ipynb · sales-study/.venv (Python 3.12) · opened in your JupyterLab window
  http://127.0.0.1:41873/lab?token=3f9c…
```

The middle part names the kernel's environment. The last part says where the notebook opened:

- **opened in your JupyterLab window**: a JupyterLab tab for this project was open and visible, so the notebook opened in it as a new tab.
- **opened in your browser**: a new browser tab.
- **remote SSH session**: see [Working on a remote machine](#working-on-a-remote-machine).
- **Nothing**, when you passed `--no-open`.

A new notebook starts with one empty code cell. Its kernelspec is the stock `python3` one, so it opens anywhere.

### Which Python the kernel uses

`cm` picks the kernel's Python in this order:

1. `--python PATH`: an interpreter, or an environment folder (`cm --python ../shared/.venv`).
2. The virtualenv active in your shell (`$VIRTUAL_ENV`).
3. `.venv/`, `venv/` or `env/` at the project root.
4. The active Conda environment (`$CONDA_PREFIX`).
5. **A new `.venv` at the project root**, created once with uv:
   - If `pyproject.toml` has a `[project]` table, `cm` runs `uv sync`, so the kernel gets the repository's dependencies.
   - Otherwise it installs `ipykernel`, `numpy`, `pandas` and `matplotlib`.
   - uv writes `.venv/.gitignore`, so the venv stays out of `git status`.
   - `cm` skips this step with `--no-venv`, when uv isn't installed, and in your home folder or `/`.
6. cellmate's own environment (with numpy, pandas and matplotlib), as a fallback.

If the chosen environment lacks `ipykernel`, `cm` doesn't install anything into it. It builds a small overlay environment that has `ipykernel` and can see all of your packages.

The kernel's `PYTHONPATH` starts with the project root, then `src/` if it exists. So `import mypkg` works from a notebook in any subfolder without an editable install.

The kernel shows in JupyterLab's toolbar as, for example, `Python 3.12 (.venv)`. The notebook file still records a plain `python3` kernel, so a colleague can open it with their default kernel. The full rules are in [Kernel environment selection](cli.md#kernel-environment-selection).

### The project server

The first `cm` in a project starts a JupyterLab server in the background. It listens on `127.0.0.1` only, with a random port and a random token. Later `cm` runs in the same project reuse it, even from a different subfolder.

- **Shutdown:** the server stops by itself after an hour with no running kernels. An open notebook keeps its kernel running, so it keeps the server up.
- **Idle kernels:** a kernel that has been idle for a day is shut down, but only when no browser tab is connected to it.
- **Managing servers:**

  ```bash
  cm --status        # running cellmate servers: project root, URL and open notebooks
  cm --logs          # the last 60 lines of this project's server log
  cm --stop          # stop this project's server and its kernels
  cm --stop all      # stop every cellmate server on this machine
  cm --port 8890     # start this project's server on a fixed port
  cm --no-open       # print the URL instead of opening a browser
  ```

### Dated notebooks: naming and cleanup

A plain `cm` makes a new dated notebook every time, so cellmate keeps dated notebooks from piling up:

- **A name is offered after the first answer.** When the first turn in a dated notebook finishes, a toast proposes a name built from your request, for example **Name this notebook 2026-12-23-sales-by-region.ipynb?** Its buttons:
  - **Rename** accepts it.
  - **Another name** opens a dialog to type your own.
  - **Keep the date** stops the offer for that notebook.

  Turn the offer off with the `suggestRename` setting.
- **Untouched dated notebooks are deleted.** A dated notebook that `cm` created is deleted on a later `cm` run (or `cm --stop`) only if all its cells are still empty and it isn't open. Once you type anything into it, it is never deleted. Notebooks opened by name (`cm eda`) and forks are never deleted.

### Working on a remote machine

When you run `cm` inside an SSH session, it:

- doesn't try to open a browser on the remote machine;
- uses a stable port for the project, so your tunnel keeps working across restarts;
- prints the tunnel command to run on your laptop:

```text
→ ablation.ipynb · llm-study/.venv (Python 3.12) · remote SSH session
  http://127.0.0.1:19142/lab?token=…
  ssh -N -L 19142:127.0.0.1:19142 researcher@10.0.3.17
```

Run the `ssh -N -L …` line on your laptop and open the URL in your local browser. The agent CLIs (`claude`, `agy`) must be installed and logged in on the remote machine, because that is where they run. See [Remote machines over SSH](cli.md#remote-machines-over-ssh).

### Terminal commands for a project

These work without opening JupyterLab:

```bash
cm --list                          # the project's notebooks, newest first (● = open)
cm --search "weight_decay"         # search requests, notes, code, text outputs and lab notes (-s)
cm --check                         # reproducibility check of every notebook (exit 1 on errors)
cm --check ablation.ipynb          # …or of one notebook
cm --export md ablation.ipynb      # write ablation-report.md + ablation-report_figures/
cm --export py ablation.ipynb -o train.py   # write a runnable # %% script
cm --fork ablation.ipynb rope --up-to 8     # copy the first 8 cells into rope.ipynb and open it
cm --usage                         # Antigravity quota, and which agent CLIs are installed
```

Each is described in the [`cm` reference](cli.md#project-commands).

---

## A tour of the screen

![A notebook turn: the request, the margin thread, code, a chart and a note, and the ask line at the bottom](notebook.png)

cellmate adds the following to JupyterLab:

- **The ask line.** The box at the bottom of every notebook, where JupyterLab normally shows "Click to add a cell". You type requests here. It shows the active agent and model on a chip at its right end.
- **Request cells and answer cells.** These are joined by the margin thread, with a bead on each request.
- **The request footer.** A line under each request with the model, time taken and number of cells, plus buttons (Collapse, Steps, Verify, Rewind here, Fork, Retry, Undo, Delete). The buttons appear when you hover over the request.
- **Output actions.** A line under code cells. It shows the run time and, when relevant, **Edited since [N]**, **Out of date**, **Fold as helper**, **Extract to .py**, **Pin**, **Crop & Ask** and **Ask about output**. It also appears on hover.
- **Fix bar.** Under a cell whose output is an error: **Fix with Claude** and **Ask about it**.
- **The Research Drawer.** A side panel for the turn outline, checkpoints, live variables, pinned figures, findings, runs, papers, lab notes, project modules and notebooks. Open it with Ctrl/Cmd+Shift+Y or the thread icon in the right sidebar.
- **Research Chat.** A side conversation that never adds cells. Open it with Ctrl/Cmd+Shift+O or the chat-bubble icon in the right sidebar.
- **The status bar item.** Bottom left: GPU or RAM use, and Claude and Antigravity quota. Click it for details.
- **The browser tab title.** While you're looking at another tab, the title gets a prefix: ● while the agent works, ? when it's waiting for you, ✓ when it finished, ! when it stopped with an error.

All cellmate commands are in the command palette (Ctrl/Cmd+Shift+C) under **Cellmate**. The shortcuts are listed in [Keyboard shortcuts](#keyboard-shortcuts).

---

# Part 2: Working with the agent

## Asking for the next step

The ask line at the bottom of the notebook asks for *the next step*: the agent's cells go at the end of the notebook.

### Using the ask line

1. Click the ask line, or press **Ctrl/Cmd+Shift+Enter** from anywhere in the notebook. The placeholder reads *Ask Claude for the next step (@ files/vars, / commands, paste images)*.
2. Type your request. The box grows as you type, up to about ten lines.
3. Press **Enter** to send it. **Shift+Enter** adds a new line instead.

Other keys in the ask line:

| Key | Does |
|---|---|
| **Alt+↑** / **Alt+↓** | Step back and forward through the requests you've sent from this notebook (this session). Your unsent text is kept and comes back when you step past the newest. |
| **Escape** | Leave the ask line and return to the notebook in command mode. |
| **↑** in an empty ask line | The same as Escape, so arrowing up from the ask line goes back into the notebook. |
| **@** | Mention a variable, cell, file, notebook or function. See [Giving the agent context](#giving-the-agent-context). |
| **/** at the very start | The slash-command menu. See [Slash commands](#slash-commands). |
| **Ctrl/Cmd+V** with an image | Attach the image. |

If you press Enter with only images attached and no text, the request becomes *Analyze the attached image.*

### What happens when you send

1. Your text (and any images) is inserted as a **request cell** at the end of the notebook. Empty code cells just above it are removed first, such as the one a new notebook starts with.
2. cellmate collects **context** for the agent: the live variables in the kernel (when it's idle), the cells you ran since the agent's last turn, cells you edited without re-running, any cells you mentioned, and more. The full list is in [Giving the agent context](#giving-the-agent-context).
3. The request goes to the agent, and the bead starts pulsing.
4. **A live status line** appears above the ask line, for example *● Claude: Running a cell  1 min 12 s  [Stop]*. The same status shows in the request's footer. The status is one of:
   - **Thinking**, or **Thinking — "…"** with the latest line of the model's reasoning;
   - **Running a cell**, while one of its cells executes;
   - **Looking at …**, while it peeks at something without adding a cell;
   - what it is doing with a project file, such as **Created src/model.py**;
   - **Waiting for your OK to run a cell**, **…to delete a cell**, **Waiting for you to review a change** (or **…your OK on a change** when the change is risky), **Waiting for you to review src/x.py**, or **Waiting for your answer** for a question. The timer pauses, and a **Show** link appears; see [Finding what's waiting for you](#finding-whats-waiting-for-you);
   - **Stopping**, after you click Stop.
5. As the agent works, its **code cells** appear below the request and run in your kernel, with outputs and plots, as with any cell. Its **notes** (whatever it writes outside its tools) become short markdown cells between them. Notes are meant to read like a lab notebook: what a result shows, what looks suspect, what it decided and why.
6. When it finishes, the bead turns grey and the footer shows a summary such as *Opus 5.5, 42 s, 3 cells*. See [After a turn](#after-a-turn).

Each request needs a connection to the server. If you see *Not connected to the notebook server*, the server has stopped. Run `cm` again in the project folder and the page reconnects.

Keep the notebook's tab open until the turn finishes. Closing or reloading it stops the turn (see [Core ideas](#core-ideas)).

### Writing good requests

- **Say what you want to learn, not just what to run.** "Is revenue seasonal? Plot monthly totals per region" gives the agent a goal to check its results against.
- **Name things with `@`.** `@sales_df` or `@[4]` removes guesswork about which dataframe or cell you mean.
- **Paste the source.** For a paper equation, a reference plot or a table, paste a screenshot. The agent sees the image.
- **Ask before expensive work.** The agent is told to ask before large downloads or long training runs, but saying "use 1% of the data first" helps.
- **One step at a time works best.** A turn can be long, but short turns are easier to review, undo and verify. Queue the next step while the current one runs (see [While the agent works](#while-the-agent-works)).

---

## Asking about a specific cell

To ask about one cell (fix it, explain it, change it, or build on it), ask *on the cell*:

1. Click into the cell, or select it in command mode.
2. Press **Ctrl/Cmd+K**. An ask line opens in the cell's header, with the placeholder *Ask Claude to change this cell, explain it, or build on it*.
3. Type and press **Enter**. **Escape** closes the line and returns to the cell.

**Several cells at once.** Select several cells in command mode (Shift+↑/↓ or Shift+click), then press Ctrl/Cmd+K. The placeholder becomes *Ask Claude about these 3 selected cells*, and all of them are attached to the request. The line opens on the last one.

**Where the answer goes.**

- **If the agent only changes the cell you asked about**, no request cell is added. The change appears as a diff inside the cell for you to accept (see [Reviewing and approving changes](#reviewing-and-approving-changes)). Once accepted, a line under the cell says what changed, for example *Claude: vectorised the loop*, with **Undo the change** and **Dismiss**. **Undo the change** restores the old code and its old outputs.
- **If it adds cells, or edits other cells**, a request cell is created right below the cell you asked about, and its new cells go below that. The cell you asked about is still edited in place.
- **If it only answers** (for example you asked "why is this slow?"), the answer appears as a request cell with a note right below the cell.
- **If it changes nothing and says nothing**, a toast says *Claude finished without changing anything.*
- **If the cell was empty**, it is replaced by the request cell, and the answer goes below it as usual.

While it works, a live bar in the cell's header shows the status and a **Stop** link.

**From an error.** When a cell's output is an error, a bar under it offers:

- **Fix with Claude**, which asks *Fix the error in this cell.* about that cell, so the fix arrives as a diff for you to accept;
- **Ask about it**, which opens the cell's ask line.

**From an output.** **Ask about output** in a cell's output actions opens the same line. To quote a specific part of an output, select it with the mouse (see [Highlight to ask](#highlight-to-ask)).

The ask line on a cell supports `@` mentions and images, but not slash commands. A `/command` typed there is sent to the agent as plain text.

---

## Writing request cells yourself

You can also write a request as a cell in the notebook. This is useful for long, carefully worded requests with markdown, equations or pasted images.

1. Select any cell in command mode and press **P**. The cell becomes a markdown request cell in edit mode. Its bead is a hollow ring and its footer says *A request for Claude, not sent yet.* with a **Send** link.
2. Write the request. Markdown, LaTeX (`$…$`, `$$…$$`) and images pasted into the cell all work. Images become ordinary notebook attachments and are sent to the agent with the text.
3. Press **Shift+Enter** in the cell, or click **Send**.

A request cell placed in the middle of the notebook keeps its answer below it there.

**Editing a request and asking again.** Double-click a finished request to edit its text, then press **Shift+Enter**. cellmate undoes the old answer and sends the new wording from the same cell. Pressing Shift+Enter on a request whose text you *didn't* change only renders it. To send it again unchanged, use **Retry** in its footer.

**Run All is safe.** Running many cells at once never sends requests: **Run All**, **Run All Above/Below**, and Shift+Enter over a multi-cell selection just render them as markdown. If a batch run passes an edited request, a toast says *Requests are sent one at a time: press Shift+Enter on the request itself.* Request cells are plain markdown, so other Jupyter tools show them as text.

---

## Choosing the agent, model and effort

![The model menu with agents, models, effort levels and New conversation](model-menu.png)

The chip at the right end of the ask line shows the current choice, for example **Opus 5.5** or **Gemini Neon, high**. Hover over it to see the agent's full name; click it to open the menu:

- **One section per agent**, with **Claude Code** and **Antigravity** as headers.
  - An agent that isn't installed shows *Claude Code isn't installed on this machine*.
  - **Default model** uses the agent's own default (your Claude Code setting, or Antigravity's default).
  - Below it are the models the agent's CLI reports, some grouped into family submenus.
  - While Antigravity starts up, the section shows *Listing Antigravity's models…* for a second or two. The list is cached for next time.
- **Effort** (Claude) or **Thinking** (Antigravity): a submenu with **Default** and the levels the chosen model supports, such as Low, Medium, High, Xhigh and Max.
- **New conversation**: start a fresh conversation in this notebook (see below). It appears once the notebook has a conversation and no turn is running.

How choices are remembered:

- **Per notebook.** The choice is saved in the notebook's metadata, so each notebook keeps its own agent and model. Switching agents remembers the last model and effort you used with each one in that notebook.
- **Defaults** for notebooks without a saved choice come from the settings: `agent`, `claudeModel`, `claudeEffort`, `agyModel` and `agyEffort` (see [Settings](#settings)).
- **Switching agents mid-notebook is fine.** Each agent keeps its own conversation. The other agent's first turn sees the notebook's outline and cells like any first turn.

### Starting a new conversation

**New conversation** in the model menu, `/reset` in the ask line, or *Start a new agent conversation* in the command palette all do the same thing:

- They drop the saved conversation for this notebook, so the next request starts fresh.
- Cells, outputs and kernel variables are not touched.
- A toast confirms *Started a new conversation. Cells and kernel variables are unchanged.*
- If a turn is running, you're asked to stop it first.

Use it when the conversation has gone off course and you want to keep the cells. To remove cells as well, see [Going back](#going-back-undo-retry-delete-and-rewind).

If you duplicate a notebook file while the original is open, cellmate gives the copy its own fresh conversation, so the two don't write into one.

---

## Giving the agent context

### What the agent always gets

At the start of every turn, cellmate sends a `<notebook_context>` block ahead of your text. It holds:

- the notebook's path, the kernel's working directory, the project root and the kernel's name;
- whether the kernel **restarted** since the agent's last turn;
- the **live variables** in the kernel, read while the kernel is idle, summarised for ML work:
  - `torch.nn.Module`: class, parameter count, device, train/eval mode;
  - tensors and arrays: shape, dtype, device, `requires_grad`, and a **[HAS NaN!]** / **[HAS Inf!]** flag;
  - DataFrames: shape and column names;
- a **GPU** line (device, memory allocated) when PyTorch is imported and CUDA is in use;
- a note if the kernel is **busy** (for example, you're running a long cell);
- **cells you ran since its last turn**, with their code and outputs. This means the agent knows what you did by hand;
- **cells you edited but haven't re-run**, so it knows their outputs are out of date;
- **cells that are out of date** because something they depend on changed after they ran, and why (see [Out of date](#out-of-date));
- any cells you **attached** (the cell you asked about, selected cells, `@[N]` mentions) in full;
- **papers you mention**, with the text of the pages you point at (see [Papers as sources](#papers-as-sources));
- a note asking for a **plan first**, or saying none is needed, when `/plan` or the `planFirst` setting calls for it (see [Plans and predictions](#plans-and-predictions));
- on the first turn of a conversation:
  - the **outline** of the notebook: every cell's id, type, first line and output summary (later turns can call `read_notebook` for it);
  - the project's **lab notes**. Notes longer than about 4,000 characters keep their beginning and their most recent part, and the agent is told how much was left out and where the full file is, so it reads it when older entries matter;
  - the project's **memory**: findings (marked when their evidence has changed), the best runs for the main metrics, and the latest runs (see [Experiment memory](#experiment-memory-runs-findings-and-search));
  - where the notebook was **forked from**, if it was;
  - a note if the notebook was just **rewound** or **cleaned up**.

The full description, including size limits, is in [What the agent sees each turn](agent-tools.md#what-the-agent-sees-each-turn).

### `@` mentions

![The @-mention menu and an attached image in the ask line](mentions-and-images.png)

Type `@` at the start of the line, or after a space or an opening bracket or quote, to open the mention menu. Keep typing to filter it. Use **↑**/**↓** to move, **Enter** or **Tab** to insert, and **Escape** to close the menu. It shows eight matches at a time.

| Tag | You type | The agent gets |
|---|---|---|
| `var` | `@sales_df` | The name of a live kernel variable, whose summary is already in the context. |
| `cell` | `@[4]` | The full source and outputs of that cell, attached to the request. |
| `sym` | `@src/model.py:RotaryAttention` | The source of that function or class from a project module. |
| `nb` | `@2026-12-20-baseline.ipynb` | A digest of another notebook: its requests, notes, and an outline of its code and outputs. |
| `file` | `@data/sales.csv`, `@src/train.py` | The exact project-relative path, so the agent reads the right file without searching. |
| `file` (PDF) | `@papers/attention.pdf`, `@papers/attention.pdf#p5` | The paper's title, authors and page count, and the text of the page you point at (`#p5`, or `#p5-7` for a range) or of its opening pages. See [Papers as sources](#papers-as-sources). |

How `@[N]` finds its cell: `N` is first matched against execution counts (the `[4]` beside a code cell that has run). If no cell ran with that count, it is the Nth cell from the top. Request cells aren't offered in the menu.

Mentions work in the notebook's ask line, in the ask line on a cell, and in Research Chat.

### Images

You can attach images to a request in three ways:

- paste one with **Ctrl/Cmd+V**, such as a cropped equation, a table from a paper, a TensorBoard screenshot or a whiteboard photo;
- drag image files onto the ask line;
- use **Crop & Ask** on a plot (see [Crop & Ask](#crop--ask-on-plots)).

- Up to **6 images** per request; PNG, JPEG and WebP.
- Each appears as a thumbnail pill above the text. **×** removes it.
- When sent, the images are stored in the request cell as standard notebook attachments, so the notebook keeps them. They also go to the agent as images it can see.
- If the clipboard holds both text and an image (as some apps put there), both are pasted.

Drop or paste a **PDF** instead and it is saved in the project's `papers/` folder and mentioned in the request; see [Papers as sources](#papers-as-sources).

### Highlight to ask

Select at least three characters of text with the mouse in a cell's **output** (a table, a stack trace, printed numbers) or in a **rendered markdown** cell. A small pill appears next to the selection:

- **Ask inline** opens the cell's ask line with the selection quoted.
- **Ask in Chat** opens Research Chat with `@[N]` and the selection quoted.

It doesn't appear inside code editors.

### Crop & Ask on plots

To ask about part of a figure:

1. Hold **Alt** and drag a rectangle over any plot in an output, or click **Crop & Ask** under the plot and then drag. A hint reads *Drag across plot region to crop & ask (Esc to cancel)*.
2. Release. A selection smaller than 12 pixels is ignored.
3. Pick **Ask inline** or **Ask in Chat**. The cropped region is attached as an image, together with the cell reference.

**Escape** cancels.

### Lab notes

Each project has one shared notes file:

- `RESEARCH.md` at the project root if that file exists;
- `.cellmate/notes.md` otherwise.

Use it for hypotheses, settings that worked, and ideas you've ruled out. The agent gets it at the start of every new conversation, in any notebook of the project. When the file grows past about 4,000 characters, the agent gets its beginning and its most recent part, plus the path, and is told to read the whole file when older entries could matter. Edit it in the Drawer's **Project** tab. The agent appends to it when it records a finding (see [Experiment memory](#experiment-memory-runs-findings-and-search)).

---

## Papers as sources

Keep the papers you work from in the project's `papers/` folder, and point the agent at the exact page you mean.

### Adding a paper

- **From arXiv.** Start a request with `/paper` and an arXiv id or link: `/paper 1706.03762 eq. 1, scaled dot-product attention`. The id can also be written `arxiv:1706.03762`, or as an `arxiv.org/abs/…` or `arxiv.org/pdf/…` link, and old-style ids such as `hep-th/9901001` work too. cellmate downloads the PDF to `papers/1706.03762-attention-is-all-you-need.pdf`, reads the title, authors and year from the arXiv API, and replaces the id in your request with a mention of the file. A paper that's already in `papers/` isn't downloaded again.
- **From the Drawer.** Paste an id or link into the box in the **Papers** section of the Drawer's Project tab and click **Add** (or press Enter).
- **A PDF file.** Drag it onto the ask line, or paste it. It is saved in `papers/` under a tidied version of its name (a number is added if the name is taken), and `@papers/name.pdf` is inserted at the cursor.
- **By hand.** Any PDF you copy into `papers/` (subfolders included) is listed and can be mentioned.

What cellmate knows about each paper is kept in `.cellmate/papers.json`. Files over 60 MB are refused.

### Pointing at a page

`@papers/attention.pdf` mentions the paper; add `#p5` for page 5, or `#p5-7` for a range. For each mentioned paper (up to three per request), the agent gets:

- the title, authors, year and page count;
- the text of the pages you pointed at, or of the first four pages if you didn't name any, up to 12,000 characters;
- a note to read the PDF with its own file tools when it needs more;
- how to cite it.

The page text comes from `pdftotext` (part of poppler: `apt install poppler-utils`, `brew install poppler`) or the `pypdf` Python package, whichever is installed. Without either, the agent still gets the path, the title and the page you meant, and reads the file itself.

### Citations and references

When a note relies on a paper, the agent cites the page as a link, such as `[Attention, p. 5](papers/attention.pdf#page=5)`. Clicking the link opens the PDF. The exported Markdown report ends with a **References** section that lists every paper the notebook cites or mentions, with authors, title, year and the arXiv link (or the file's path). See [Exporting](#exporting-a-report-or-a-script).

The Drawer's **Papers** section lists the project's papers with their authors, year and page count. **Mention** puts `@papers/….pdf ` into the ask line (add `#p5` after it for a page), and **Open** opens the PDF in a tab.

---

## Reviewing and approving changes

The agent changes the notebook freely in its own cells. Some things wait for you:

- edits to cells it didn't create in the current turn;
- deleting such cells;
- code that the risk checker flags;
- edits to an existing project `.py` file.

Each one shows a bar with buttons and keyboard shortcuts. The bead turns amber and the tab title gets a `?`.

### Finding what's waiting for you

The status line above the ask line, and the request's footer, say what the turn is waiting for: *Claude: Waiting for your OK to run a cell*, *Waiting for you to review a change*, *Waiting for your answer*, and so on. Both also show **Show**. The bar may be far up the notebook, for example when the agent edits an early cell during `/clean`. **Show** scrolls to it, focuses its first button, and briefly highlights it.

cellmate also makes sure the bar can be seen:

- if its cell is inside a collapsed turn, that turn is expanded;
- if it's a folded helper cell, the helper is unfolded, so you can read the code or the diff before you approve it;
- the notebook scrolls to the bar when it appears, even if the cell was far off-screen.

### Edits to your cells

![A proposed change shown as a diff inside the cell, waiting for approval](fix-approval.png)

When the agent wants to change a cell you wrote, or one from an earlier turn:

1. The cell's editor switches to a **diff view**: removed lines in red, added lines in green with changed words highlighted, and long unchanged stretches collapsed.
2. A bar above the cell explains the change, for example *Claude: use the held-out split for the metric.* or *Claude suggests this change.*
3. You can:
   - click **Revert hunk** on any change to discard that part;
   - **edit the code yourself** right in the editor before accepting. The agent is told what you changed;
   - click **Accept and run**, or press **Alt+Enter** (or **Ctrl/Cmd+Enter** inside the cell), to keep the change and re-run the cell. For markdown cells, or when the agent asked not to re-run, the button says **Accept**;
   - click **Reject**, or press **Alt+Backspace**, to restore the old text. Type a reason in *Why not? (optional, goes to the agent)* first if you like; the agent reads it and adapts. Pressing Enter in the reason box also rejects.

Accepted edits are recorded on the turn, so **Undo** on the turn puts the old code and its old outputs back.

Turn off reviews of edits with the `askBefore.editMyCells` setting. Edits are then applied directly, and they can still be undone.

### Deleting your cells

When the agent wants to delete a cell it didn't create this turn, a bar says *Claude wants to delete this cell.*

- **Delete cell** (**Alt+Enter**) lets it go ahead.
- **Keep** (**Alt+Backspace**, with an optional reason) refuses.

This is also controlled by `askBefore.editMyCells`. Deleted cells are recorded with their outputs, so **Undo** on the turn restores them.

### Risky code

Before a cell runs, the server checks its code statically, parsing Python and shell commands. Code in these categories waits for you:

| Category | Examples | Setting |
|---|---|---|
| Runs a shell command | `!pip list`, `subprocess.run(...)`, `os.system(...)`. Read-only commands such as `ls`, `head`, `cat`, `nvidia-smi` don't count. | `askBefore.shell` |
| Deletes or moves files | `os.remove`, `shutil.rmtree`, `Path.unlink`, `!rm`, `!mv` | `askBefore.delete` |
| Installs packages | `%pip install`, `!uv pip install`, `!conda install` | `askBefore.install` |
| Overwrites a file | Writing to a file that already exists, or to a path computed at run time. Files the agent created itself don't count. | `askBefore.overwrite` |

The cell is added, but it doesn't run. A bar under it reads, for example, *Runs only with your OK: it installs packages (pip install torch). You can edit the code first.*

- **Run** (**Alt+Enter**) runs it, including any edits you made to the code.
- **Skip** (**Alt+Backspace**) removes the cell without running it. Your optional reason goes to the agent, which is told to adapt, for example by finding another way or asking you.

Approvals also apply when the agent edits a cell and the new code is risky. Peeks are never allowed to be risky: the server refuses any peek that would change files. The precise rules, and what the checker can't catch, are in [Security & approvals](security.md).

### Edits to project `.py` files

When the agent edits a `.py` file that already existed and that it didn't create, a bar under the request shows the diff with the agent's summary, for example *Claude proposes updating src/data.py: drop rows with missing timestamps*. Its buttons:

- **Accept module edit** (**Alt+Enter**) writes the change.
- **Reject** (**Alt+Backspace**, optional reason) refuses it.
- **Open file** opens the file side by side.

New files are written without asking. Turn reviews of module edits off with `askBefore.editProjectFiles`. See [Helper code and Python modules](#helper-code-and-python-modules).

### What never asks

- The agent's edits to cells it created **in the same turn**.
- Peeks, which can't change anything.
- Moving cells (undoable with the turn).
- Edits and deletes during `/clean`, which is undone as a whole with one click. Risky code still asks.

### The automatic checkpoint

The first time in a turn that the agent edits, deletes or moves one of your cells, cellmate saves a checkpoint labelled **Before: \<your request\>**. It's in the Drawer if you ever need the earlier notebook back (see [Checkpoints](#checkpoints)).

---

## Answering the agent's questions

![Choice chips from ask_researcher and a queued follow-up](choice-chips-and-queue.png)

When a choice would change the experiment (which metric, which split, a detail the paper leaves out), the agent asks with clickable options instead of guessing. A bar appears under the request, or in the header of the cell you asked about:

- The title reads *Claude asks: Which validation split should I use?*
- Up to six **choice chips** follow, numbered 1–6:
  - click one, or press its number key (when you're not typing in an editor or text box), to answer;
  - if the question allows several answers, clicking toggles chips, and **Answer** sends the selection.
- A text box lets you write your own answer: *Or type a custom answer and press Enter…* (or *Optional extra instructions…* with several answers). **Send** or **Enter** sends it.

The turn waits until you answer, with the bead amber and the tab title prefixed with `?`. Your answer goes straight back to the agent, which continues the same turn. The question leaves no cell behind. Stopping the turn cancels the question.

---

## While the agent works

### Stopping

Click **Stop** in the live status line, in the request's footer, or in the bar on the cell you asked about. You can also use the command palette's *Stop the agent*. Stopping:

- cancels any open approval or question;
- interrupts the kernel if one of the agent's cells is running (like pressing **I, I**);
- tells the agent to stop, and marks the turn **Stopped.**

The notebook's own interrupt (the toolbar's stop button, or **I, I** in command mode) also stops the agent if it's running.

Cells already added stay, with whatever output they produced. To remove them, **Undo** or **Delete** the turn.

### Queueing the next steps

The ask line stays usable during a turn. Its placeholder becomes *Queue the next step while Claude works (Enter to queue, @ mention, / commands)*.

1. Type a follow-up and press **Enter**. It appears above the ask line as **Queued #1**, then **Queued #2**, and so on.
2. Each queued item has **Edit**, which puts it back in the ask line with its images, and **Remove**.
3. When the turn finishes **successfully**, the next queued request starts by itself.
4. If the turn **fails or is stopped**, the queue **pauses**. The first item is marked **Paused** with a **Send now** button, so later steps don't run on top of a failure. Fix things, then click **Send now**, or Edit/Remove the items.

Requests from a cell's ask line (Ctrl/Cmd+K) and `/verify` queue the same way. Slash commands that act immediately, such as `/checkpoint`, `/drawer`, `/chat` and `/export`, still run at once while a turn is going. `/rewind` and `/reset` ask you to stop the turn first. `/clean` is queued.

### Working in other tabs

While a turn runs, you can read a paper in another tab. Leave the notebook's own tab open, though: closing or reloading it stops the turn.

- **The tab title** shows **●** while the agent works and **?** when it's waiting for you. When it finishes, it shows **✓**, or **!** if it stopped with an error. The prefix clears when you come back.
- **Desktop notifications**: if a turn or a cell you ran takes longer than `notifyLongRunsSeconds` (default 20 seconds) and finishes while the JupyterLab window is in the background, you get a system notification. Examples are *Claude finished* and *Cell [12] finished (4 min 3 s)*. Clicking it focuses the window and scrolls to the cell. The browser asks for permission the first time a cell runs. Set the threshold to `0` to turn notifications off.

### Run time and GPU memory per cell

Every code cell that runs, yours or the agent's, gets a small pill in its output actions:

- a quick cell shows just its run time, such as `85 ms`;
- with PyTorch on CUDA, it adds peak GPU memory and the change during the run, such as `3.40 s · peak 14.2 GB (+1.6 GB VRAM)`.

The value is stored in the cell's metadata, so it stays after a reload. Hover over the pill for a description.

---

## After a turn

### The request footer

When a turn ends, its request footer summarises it. The summary is one of:

- *Opus 5.5, 42 s, 3 cells* (model, time, number of cells added);
- **Stopped.**;
- **Undone.**;
- *Claude stopped: \<error\>*, for a failure. A toast shows the error too.

Hover over the request to see its buttons. Which ones appear depends on the turn:

| Button | Appears when | Does |
|---|---|---|
| **Collapse** / **Expand (N hidden)** | The turn added cells | Hides the turn's intermediate cells. The concluding note stays visible, so the finding still reads. The state is saved in the notebook. |
| **N steps** / **N steps, M to check** / **Reasoning** | The agent peeked, read files or reasoned | Opens a list of the turn's steps: **Model reasoning** (the model's thinking, if it shared it), each peek with its code and output, and each file it read or searched. Warnings (items "to check") are highlighted. |
| **Verify with Antigravity** / **Verify with Claude** / **Verify** | The turn finished and changed something | Asks the other agent to check this turn; see below. It says **Verify** when the other agent isn't installed, and the same agent reviews. |
| **Rewind here** | There are cells below this turn | Keeps everything through this turn and deletes everything below it. |
| **Fork** | Always | Opens a new notebook with everything up to the end of this turn. |
| **Retry** | Always | Undoes the answer and sends the same request again. |
| **Undo** | The turn changed something | Reverses everything the turn did and keeps the request. |
| **Delete** | Always | Removes the request and its answer, reverting its changes. |

The last four are explained in [Going back](#going-back-undo-retry-delete-and-rewind). No buttons appear on any request while a turn is running.

### Verifying a turn with the other agent

![The Research Drawer next to a verification turn](research-drawer.png)

Checking a result with a second model catches mistakes that one model makes and then believes. Click **Verify with …** on a turn, or type `/verify` with nothing after it to verify the latest turn:

1. A verification request (square bead) is inserted **right after that turn**. It is sent to the other agent with the turn's request, code and edited cells attached.
2. The reviewer is told to audit the turn by running read-only `peek` checks in the live kernel, not by trusting the prose. It checks:
   - tensor shapes and silent broadcasting;
   - train/validation/test overlap and leakage;
   - NaNs, Infs and silently dropped rows;
   - `model.eval()`, `torch.no_grad()` and device consistency;
   - seeds;
   - fidelity to any equation or spec.

   Then it checks the statistics behind each claim:
   - whether a difference is larger than run-to-run noise (several seeds or folds, or else the difference is called unestablished);
   - whether metrics come with standard errors or confidence intervals, and whether n is large enough for the precision claimed;
   - whether the test set was used for model selection, early stopping, thresholds or tuning;
   - whether baselines got the same data, budget and tuning effort;
   - whether the best of many variants was reported without correction;
   - for a turn with a plan, whether its prediction was resolved fairly.
3. It writes one evidence-backed verdict note, and adds code cells only if you ask it to fix something.

`/verify some focus` reviews the whole notebook with that focus, for example `/verify check for leakage across user_id`. Verification turns can be undone, retried and deleted like any other turn.

---

## Plans and predictions

For work that costs real time (a training run, a sweep, a large download, a GPU job, or a request that needs more than a few steps or changes direction), the agent first proposes a plan and says what it expects to happen. Nothing runs until you approve.

### The plan card

The plan appears under the request:

- the **goal**;
- numbered **steps**;
- an **estimate** of time and compute;
- **Predicts:** the outcome it expects, stated so the results could prove it wrong, such as *validation accuracy improves 2–5 points over the 0.912 baseline* rather than *we will learn more*.

The turn waits, with the status *Waiting for you to approve the plan*, an amber bead and a **Show** link.

- **Go** approves it. Anything you type in the box first goes to the agent with the approval, such as *use three seeds, not one*.
- **Change** sends what you typed back as what should change. The agent revises the plan and proposes it again.
- **Stop** cancels the turn.

### The outcome

Once the results are in, the agent records whether the prediction **held**, **failed** or was **inconclusive**, citing the numbers. It can do this only for a plan you approved. The outcome shows:

- on the request, as a line such as *Plan · 4 steps · Predicts: validation accuracy improves… · Prediction held* (click it to see the whole plan);
- next to the turn in the Drawer's **Turns & Outline**;
- in the exported report, after the request.

A failed prediction is worth keeping: it records where your picture of the problem was wrong.

### When the agent plans

The `planFirst` setting decides:

| Value | The agent |
|---|---|
| `auto` (default) | plans before expensive or open-ended work, and skips it for quick, cheap steps |
| `always` | plans before every request |
| `never` | doesn't plan unless you ask |

`/plan <request>` asks for a plan on that one request, whatever the setting. Verification and clean-up turns never plan.

---

## Experiment memory: runs, findings and search

Lab notes are free text. cellmate also keeps two structured records for the whole project, so today's results can be compared with last week's notebook, and so each finding knows which output supports it. Both are plain files in the project: `.cellmate/runs.jsonl` and `.cellmate/findings.jsonl`.

### Runs

When the agent finishes an experiment run (training, an evaluation, one point of a sweep), it logs it with a name, its metrics (`val_acc`, `loss`, …), the config that matters (`lr`, `seed`, …) and an optional note. cellmate adds the notebook, the cell that produced the numbers, the time, and the git commit, marked when there were uncommitted changes. You can also ask: *log this run*.

The **Runs** section of the Drawer's Project tab shows them, newest first:

- pick the metric to show at the top. **↑** means higher is better and **↓** lower is better: names containing `loss`, `err`, `rmse`, `mse`, `mae`, `perplexity`, `ppl`, `wer`, `cer`, `fid`, `time` or `latency` count as lower-is-better;
- each run has a bar and its value, and the best value is in green;
- click a run's name to jump to the cell that produced it, opening its notebook if needed;
- tick two or more runs to **compare** them: a table of the config values that differ between them, and every metric, with the best of each highlighted;
- **×** deletes a run, after asking;
- the latest 15 are shown; **Show all** lists the rest.

### Findings

A finding is a takeaway the agent records, as one of three kinds: a **result**, an idea **ruled out**, or an **open question**. It's recorded when you ask (*log this as a finding*), after `/ablate`, or when the agent establishes something worth keeping. The agent names the cells whose output supports it, and cellmate stores a fingerprint of those outputs.

Each finding goes to `.cellmate/findings.jsonl`, and a line goes into the lab notes saying where the evidence is:

```
- Smaller learning rate helps: val_acc 0.94 (evidence: sweep.ipynb [3])  *[2026-12-23 14:33]*
```

If the evidence changes later, because you re-ran that cell and got different output or deleted it, the finding is flagged **evidence changed** or **evidence gone**. The finding itself isn't changed or deleted; the flag tells you to look at it again. The check runs whenever cells run in the evidence's notebook.

The **Findings** section of the Drawer's Project tab lists them with their kind, any flag, the note, and the notebook, cell and date. The badge counts flagged findings (*3 · 1 to re-check*). Click a finding to jump to its evidence, and **×** to delete it (its line in the lab notes stays).

### What the agent knows

At the start of every new conversation, in any notebook of the project, the agent gets a summary of this memory: the findings by kind (flagged ones marked), the best runs for the main metrics, and the latest runs. A notebook you start tomorrow begins from what you've already learned.

### Searching the project

The agent can search the project, in a turn or in Research Chat: findings, runs, lab notes, and every notebook's cells and outputs. Every word must match, and undone turns are skipped. Ask things like *what have we tried for the learning rate?* or *where did we compute the calibration error?* In a terminal, `cm --search QUERY` searches the same places.

---

## Slash commands

![The slash-command menu](slash-commands.png)

Type `/` at the very start of the notebook's ask line to open the command menu.

- Keep typing to filter it. It shows nine commands at a time.
- **↑**/**↓** move through it; **Enter** or **Tab** picks a command.
- Picking a command that takes arguments puts `/command ` in the line for you to finish. Add instructions, or press **Enter** again to run it as it is.
- Commands without arguments (`/distill`, `/drawer`, `/reset`) run as soon as you pick them.
- A command whose whole name you typed yourself, such as `/clean` followed by **Enter**, runs.
- To give `/distill` a focus, type the line yourself, such as `/distill only the ablations`. The menu closes as soon as you type a space.

Slash commands work only in the ask line at the end of the notebook. An unknown command, such as `/foo bar`, is sent to the agent as ordinary text.

| Command | What it does |
|---|---|
| `/verify [focus]` | Without text: verify the latest turn with the other agent. With text: peer-review the whole notebook with that focus. See [Verifying a turn](#verifying-a-turn-with-the-other-agent). |
| `/plan <request>` | Ask for a plan with a prediction before anything runs, for this request only. See [Plans and predictions](#plans-and-predictions). |
| `/paper [arXiv id] <equation or section>` | Reproduce something from a paper. With an arXiv id or link, the PDF is downloaded into `papers/` first and mentioned (see [Papers as sources](#papers-as-sources)). The agent first writes down the equations, tensor shapes and hyperparameters, and asks you (with choice chips) about anything ambiguous that affects results. Then it implements step by step, with shape and invariant assertions and a toy sanity check. Pair it with `@papers/x.pdf#p5` or a pasted screenshot of the equation. |
| `/ablate <factor>` | Run a controlled ablation varying `<factor>` with every baseline setting held fixed. The agent compares against the baseline in a table or plot and records the takeaway in the lab notes. |
| `/clean [instructions]` | Tidy the whole notebook in place: remove dead ends, scratch and request cells, add headings, order cells to run top to bottom. One Undo puts it back. See [Cleaning up a notebook](#cleaning-up-a-notebook-clean). |
| `/distill [focus]` | Add one self-contained markdown summary cell: key setup, metrics and findings, caveats and next steps. |
| `/extract [module.py]` | Move the functions and classes in the active or selected code cells into a `.py` module. With a path, it goes straight there; without one, a dialog opens. See [Extract to .py](#extracting-definitions-to-a-py-file). |
| `/modularize [pkg-dir]` | Make a clean driver notebook whose reusable code lives in `.py` modules. See [Modularizing a notebook](#modularizing-a-notebook). |
| `/fork [name]` | Copy the notebook up to the active cell into a new notebook and open it. Without a name, a dialog suggests `<notebook>-branch`. |
| `/checkpoint [label]` | Save a checkpoint. Without a label, a dialog suggests *Snapshot (N cells)*. |
| `/export [md\|py]` | Write `<notebook>-report.md` (the default) or `<notebook>.py` next to the notebook. A toast offers **Open**. See [Exporting](#exporting-a-report-or-a-script). |
| `/chat [question]` | Open Research Chat, and send `question` there if given. Nothing is added to the notebook. |
| `/drawer` | Open or close the Research Drawer. |
| `/rewind [N\|here]` | Remove the last turn and put its request back in the ask line. `/rewind 3` removes the last three turns; `/rewind here` removes everything below the active cell. See [Going back](#going-back-undo-retry-delete-and-rewind). |
| `/reset` | Start a new conversation, keeping all cells. |

What each prompt-sending command actually tells the agent is listed in [Slash commands and buttons that send prompts](agent-tools.md#slash-commands-and-buttons-that-send-prompts).

---

# Part 3: Keeping the notebook healthy

## Going back: undo, retry, delete and rewind

Exploration produces dead ends. cellmate makes them cheap to back out of, and makes sure the agent forgets them too.

![Hovering a request shows Rewind here and Delete; the Drawer outlines the turns](going-back.png)

### The options at a glance

| To… | Do this | What happens |
|---|---|---|
| Take back one answer but keep the request | **Undo** on the request | The turn's cells are removed and its edits, deletions, moves and `.py` changes are reversed. The request stays, marked **Undone.** The agent's conversation is reset. |
| Get a different answer to the same request | **Retry** on the request | Undo (conversation reset included), then the same request is sent again from the same cell. |
| Ask again with different wording | Edit the request cell, then **Shift+Enter** | Undo (conversation reset included), then the new wording is sent. |
| Remove a turn completely | **Delete** on the request, or **×** on the turn in the Drawer outline | Undo, then the request cell is removed too. The conversation is reset. |
| Reword the last request | `/rewind` | The last turn is deleted, and its text and images go back into the ask line for you to edit and resend. |
| Remove several recent turns | `/rewind 3` | The last three turns are deleted, newest first. |
| Go back to a point | **Rewind here** on a request, **Rewind** in the Drawer outline, `/rewind here`, or *Rewind notebook & agent context to active cell* in the palette | Everything below that point is deleted. Turns are undone newest first, so their edits to earlier cells and `.py` files revert cleanly. |
| Keep the cells, forget the conversation | `/reset`, or **New conversation** in the model menu | No cells change. |
| Tidy everything at once | `/clean` | See [Cleaning up a notebook](#cleaning-up-a-notebook-clean). |

### Exactly what Undo reverses

Undo on a turn:

- deletes every cell the turn added;
- restores every cell it deleted, with its original outputs and execution count, at its original position;
- moves every cell it moved back where it was;
- restores the original text of every cell it edited, and its outputs from before the edit;
- reverts the `.py` modules it created or changed. A file it created is removed, and a changed file gets its earlier contents back.

**Every one of these resets the agent's conversation**, including Retry and re-sending an edited request, so the removed answer can't steer the next one. The next turn is told the notebook was rewound and works from the cells that remain.

### Rewind details

- **Rewind here** on a request keeps the whole of that turn. From a cell that isn't a request (the palette command, `/rewind here`), it keeps everything through the active cell, or through the end of the turn that cell belongs to.
- If there's nothing below, a toast says *Already at the latest cell — click Delete on this turn to remove it too.*
- Rewind refuses while a turn is running: *Stop the running agent turn before rewinding.*

### Undo toasts and kernel state

Every delete and rewind first saves a checkpoint, then shows a toast:

![The toast after deleting a turn, with Restart & Run and Undo](rewind-toast.png)

- *Deleted the turn and cleared it from the agent's context.*
- *Rewound (2 turns, 7 cells removed) · fresh agent context.*
- *Rewound last 3 turns · fresh agent context.*

Their buttons:

- **Undo** / **Undo rewind** put the notebook back exactly as it was, including the deleted requests. A checkpoint labelled *Before undo* is saved first, in case you clicked an old toast and would lose newer work. `.py` files that were reverted are not re-applied by Undo.
- **Restart & Run** restarts the kernel and runs the remaining cells top to bottom.

Restart & Run exists because **deleting cells doesn't un-run them**. Variables those cells created stay in the kernel until it restarts. The agent is told not to build on them, and **Check** in the Drawer flags code that still depends on them (see [Reproducibility](#reproducibility)).

### Deleting a request cell by hand

If you delete a request cell yourself (**D, D**, cut, or the Delete key in command mode):

- the turn is cleared from the agent's conversation;
- its answer cells are **left in place**, because you may have cut the request to paste it elsewhere;
- a toast offers to remove them: *Deleted the request and cleared it from the agent's context. Its answer is still here.* with a button such as **Delete 3 answer cells + revert src/data.py**. That removal has its own **Undo**.

### Going back in Research Chat

Hover over one of your messages in Research Chat:

- **Edit & rewind** drops it and everything after it, and puts its text back in the input box.
- **×** drops it and everything after it.

The next reply starts a fresh agent session seeded only with the messages you kept.

---

## Checkpoints

![The Checkpoints timeline in the Drawer's Notebook tab](checkpoints-drawer.png)

A checkpoint is a complete snapshot of a notebook: cells, outputs and metadata. Checkpoints are stored outside your project, in `~/.local/state/cellmate/projects/<project>/checkpoints/`, so they never show up in git.

### Saving checkpoints

**By hand:**

- **+ Snapshot** in the Drawer's quick actions;
- **+ Checkpoint** in the Drawer's Checkpoints section;
- `/checkpoint [label]`;
- *Save notebook checkpoint snapshot* in the palette.

Without a label, a dialog asks for one, suggesting *Snapshot (N cells)*. A toast confirms *Saved checkpoint "…"*.

**Automatically**, before anything that removes or rewrites cells:

| Label | Saved before |
|---|---|
| Before: \<request\> | the first edit, delete or move of your cells in a turn |
| Before deleting turn | **Delete** on a turn |
| Before rewind | **Rewind here** / `/rewind here` |
| Before rewinding N turns | `/rewind N` |
| Before deleting answer cells | removing the answer of a request you deleted by hand |
| Before clean up | `/clean` |
| Before reproducibility fix | **Fix with agent** in the Check report |
| Before Extract to \<path\> | **Extract to .py** |
| Before undo | an Undo from a delete, rewind or clean-up toast |
| Before restore (*safety*) | restoring a checkpoint |

An automatic checkpoint is skipped when the notebook is identical to the latest checkpoint. Each notebook keeps its **20 most recent** checkpoints; older ones are dropped.

### Using checkpoints

Each card in the timeline shows a tag (**manual**, **auto** or **safety**), the label, the time, the number of cells, and these buttons:

- **Restore**: put this snapshot back into the open notebook, in place. The current state is saved first as a *Before restore* safety checkpoint, so a restore can itself be undone. Restoring resets the agent's conversation. A toast confirms *Restored "…" (previous state saved in Checkpoints).* You can't restore while a turn is running.
- **Fork**: open the snapshot as a new notebook next to the current one, to compare or to carry on from there.
- **×**: delete the checkpoint.

The Notebook tab shows the number of checkpoints as a badge.

---

## Reproducibility

A notebook that ran fine interactively can still fail from a fresh kernel. Cells may have run out of order, code may depend on a deleted cell's variable, or a cell may have been edited after it ran. Even without a fresh kernel, re-running one cell can leave cells below it showing results computed from old values. cellmate watches for this in four ways.

### Edited since [N]

When you change a code cell after running it, its output actions show **Edited since [N]**. The displayed output belongs to the older code. Running the cell clears the tag. The agent is told about such cells too.

### Out of date

When you re-run a cell that changes something other cells used, the cells below it still show results computed from the old value. cellmate keeps track of which names each cell defines and uses, and which data files it reads, and tags those cells in their output actions:

- **Out of date: x changed by [5]**: a cell above redefined `x` after this cell ran;
- **Out of date: uses y from [2]**: it reads `y` from a cell that is itself out of date;
- **Out of date: data.csv changed on disk**: a file it read has changed since it ran.

Changing an object in place counts as changing it: `df["col"] = …`, `model.fc = …`, `x += 1` and `del x` all change the name. Only cells *above* count, because a cell further down that redefines a name doesn't change what an earlier cell computed.

- **Re-run** runs that cell; **Re-run all N** runs every out-of-date cell, top to bottom.
- A cell you edited since it ran shows **Edited since [N]** instead.
- Files are checked when a cell runs and when you come back to the window.
- Restarting the kernel clears all tags, since nothing has run in the new kernel yet.

The agent is told which cells are out of date and why, so it doesn't build on a stale result.

### Check (the reproducibility doctor)

![The Check report: an edited-since-run cell, a ghost variable and a missing seed](reproducibility-doctor.png)

Click **Check** in the Drawer's quick actions, or run *Check notebook reproducibility* from the palette. It also runs as `cm --check` and as the agent's `check_reproducibility()` tool. It reads all code cells top to bottom (IPython syntax, magics and `!` lines included) and compares them with execution counts and the variables live in the kernel.

The report appears at the top of the Drawer: a summary line (✓ or !) and one row per issue. **Click a row to jump to its cell.**

#### What the reproducibility doctor checks

| Issue | Severity | Meaning |
|---|---|---|
| `ghost_var` | Error | A cell uses a variable that no cell above it defines, but that exists in the kernel, typically left by a cell you deleted or changed. Restart & Run All would fail here. |
| `defined_later` | Error | A cell uses a variable that is defined only in a cell further down. |
| `undefined_var` | Error | A cell uses a name defined nowhere above it and not a builtin. |
| `syntax_error` | Error | The cell doesn't parse. |
| `stale_edit` | Warning | The cell was edited after it last ran, so its output and the kernel's state are out of date. |
| `out_of_order` | Warning | Execution counts go down as you move down the notebook (`[5]` above `[2]`). |
| `unexecuted` | Warning | A non-empty code cell above cells that ran has never been run. |
| `missing_seed` | Warning | Random or ML calls (`torch.randn`, `nn.*` layers, `DataLoader`, `np.random.*`, `random.*`) with no seed call (`manual_seed`, `np.random.seed`, `default_rng`, `random.seed`, `set_seed`, …) anywhere in the notebook. |

**Fix with agent** (shown when there are issues) saves a *Before reproducibility fix* checkpoint. It then asks the agent to run the check itself and fix what it reports, so the notebook runs cleanly top to bottom. The fixes are ordinary turn changes, shown as diffs and undoable.

### Proving it: Restart & Run

The final test is running the notebook in a fresh kernel. Use JupyterLab's *Kernel → Restart Kernel and Run All Cells*, or **Restart & Run** in the toasts after a delete, rewind or clean-up. Run All never sends request cells.

---

## Cleaning up a notebook (`/clean`)

After a long session a notebook fills up with failed attempts, re-runs, quick `df.head()` looks, debugging notes and one request cell per turn. `/clean` turns it back into a document you can read and share from top to bottom.

![After /clean: a title, one setup cell with the imports, the results, and the toast with What changed, Restart & Run all and Undo](clean-up.png)

### Starting a clean-up

Use any of these:

- type `/clean` in the ask line, or add instructions after it, such as `/clean keep the EDA plots` or `/clean merge the two training sections`;
- click **Clean up** in the Drawer's quick actions;
- run *Clean up notebook (remove dead ends, tidy, keep results)* from the palette.

A notebook with no code says *Nothing to clean up yet: this notebook has no code.* While a turn is running, `/clean` is queued, and the palette command is unavailable.

### What the agent does

The active agent does the clean-up with its notebook tools, in place:

1. It reads the whole notebook first.
2. **It removes:**
   - dead ends: failed or abandoned attempts, cells that errored and were fixed later, versions replaced by a later cell;
   - scratch the story doesn't need: quick looks, duplicates, empty cells;
   - notes that narrate debugging or are out of date.
3. **It tidies:**
   - merges cells that belong to one step;
   - gathers imports, constants and seeds into one setup cell near the top;
   - orders cells so they run top to bottom;
   - runs `check_reproducibility()` at the end.
4. **It adds** a title, a short intro, section headings, and a line under each key result.
5. **It keeps** every result that matters (final figures, tables, metrics, and the cells they depend on) and the findings in the notes.
6. **It doesn't** change what is computed, add new analysis, or touch `.py` files.

To spare long-running cells, the agent can apply cosmetic edits without re-running them.

### How it differs from a normal turn

- **No per-cell confirmations.** Deleting and editing your cells doesn't ask, because the whole clean-up is undone in one click. Risky code (shell, installs, deleting or overwriting files) still pauses for approval.
- **No note cells.** What the agent says isn't added to the notebook. Its closing summary goes into the toast instead.

### When it finishes

1. **Every request cell is removed**, along with blank cells.
2. **The remaining cells lose their per-turn bookkeeping.** The notebook becomes a plain document, and from then on all cells count as yours, so later agent edits to them show as diffs. Helper-cell folding and run-time pills are kept.
3. **The agent starts a fresh conversation.** Its next turn is told the notebook was cleaned up and works from the cells that remain. That makes `/clean` a good point to shed a long, cluttered conversation and carry on.
4. **A toast stays open** until you close it: *Cleaned up: 15 → 7 cells.* followed by the start of the agent's summary. Its buttons:
   - **What changed** opens the agent's full summary in a dialog.
   - **Restart & Run all** restarts the kernel and runs everything, to prove the notebook runs from scratch.
   - **Undo** puts back the notebook exactly as it was, requests and all, with no trace of the clean-up.

The notebook from before is also saved as a **Before clean up** checkpoint. **Fork** on it in the Drawer opens the original next to the cleaned version.

**If the clean-up fails or you stop it**, nothing is flattened and the requests stay. A toast says *Clean-up stopped. The notebook is only partly cleaned up.* (or names the error) and offers **Undo clean-up**.

### Alternatives

- For a snapshot to send rather than a notebook to keep working in, use `/export md`, which writes a Markdown report.
- To move reusable code out of the notebook, use `/modularize`, which writes `.py` modules and a clean driver notebook.
- To fix only the run-top-to-bottom problems, use **Check** then **Fix with agent**.

---

## Forking and branching

A fork is a new notebook containing a copy of the current one up to some point. Use it to try an alternative without disturbing the original.

| Fork from | Use |
|---|---|
| The active cell | `/fork [name]`, **Fork** in the Drawer's quick actions, or *Fork notebook from active cell* in the palette |
| The end of a turn | **Fork** on the request |
| A checkpoint | **Fork** on the checkpoint card |
| The terminal | `cm --fork source.ipynb [name] [--up-to N]` |

What a fork contains and how it behaves:

- **Name:** without a name, a dialog (*Fork notebook up to current cell*) suggests `<notebook>-branch`. If the name is taken, `-2`, `-3`, … is added. The fork is saved next to the original.
- **Contents:** the cells up to and including the chosen one, with their outputs, the request cells and their bookkeeping.
- **Conversation:** the fork does **not** inherit the agent conversation. Its first turn starts fresh and is told which notebook it was forked from.
- **Kernel:** the fork opens in a new tab with **its own kernel**. Its outputs are copies, but its kernel starts empty, so run the cells (*Run All*) before building on them.
- **Lineage:** the Drawer shows **Branched from \<notebook\>** at the top of the fork. Click the name to open the parent.

---

## Helper code and Python modules

Code that matters to the work but not to the story (plotting utilities, metric classes, data loaders) can live in three places.

### Folded helper cells

The notebook stays self-contained, but bulky definitions collapse to one line:

```text
ƒ plot_ablation_grid(df, baseline) · class MetricMeter  (74 lines)   Expand  Extract to .py  ×
```

- **Which cells fold:**
  - the agent's cells that it marks as helpers;
  - the agent's cells of 22 or more lines that only define functions or classes, which fold automatically.
  - On any cell of your own that defines functions or classes, click **Fold as helper** in its output actions.
- **Expand** / **Fold helper** shows or hides the code. **Extract to .py** moves it into a module (below). **×** turns the cell back into a regular code cell.
- **Export:** folded helpers still run with Run All and appear in the `.py` export. The Markdown report moves them into a collapsible *Appendix: Helper Definitions*.

### Extracting definitions to a `.py` file

**Extract to .py** appears in the output actions of any cell that defines functions or classes. It is also on the helper bar, and available as `/extract` and *Extract active cell functions/classes to .py module* in the palette. With several code cells selected, all of them are extracted together.

The **Extract Cell Code to Python Module** dialog shows the definitions it found, and offers two destinations:

- **Companion**: `helpers/<notebook>_helpers.py`, one module per notebook. Non-identifier characters become `_`, and a name starting with a digit gets `nb_` in front, so `2026-12-23.ipynb` becomes `helpers/nb_2026_12_23_helpers.py`.
- **Project**: a module in your package, named after the first definition, such as `src/mypkg/attention.py`. The package folder is `src/<pkg>` if `src/` holds exactly one package, `src/` otherwise, or a single top-level package.

You can also type any project-relative path, or click **Append to existing:** chips for modules the project already has. A preview line shows what the cell becomes: *Replaces cell with: from helpers.x import …*. Tick *Ask agent to generate & run a sanity pytest for extracted functions* if you want tests.

Click **Extract & import**. Then:

1. A *Before Extract to \<path\>* checkpoint is saved.
2. The definitions are written to the module (new or appended). The imports and constants they use from earlier cells are carried over, found by analysing the code.
3. The cell is replaced by `from <module> import …` and re-run. Other selected cells that held only extracted code are removed.
4. A toast says *Extracted f, g → path* with **Open split**, which opens the module side by side.
5. With the pytest box ticked, the agent writes `tests/test_<module>.py`, runs it, and checks the assertions.

`/extract path/to/module.py` skips the dialog and extracts straight to that path.

### Modules written by the agent

By default the agent keeps code in the notebook. It writes `.py` files, always through its `write_module`/`edit_module` tools, when:

- you ask it to put code in a module;
- you `@`-mention a `.py` file;
- you run `/extract` or `/modularize`;
- it fixes or extends a local module the notebook already imports.

Each write appears on the turn as a **module card**: **created** or **updated**, the path (click it to open the file side by side), the functions and classes involved, **Diff** to show the change inline, and **Open split**.

- **New files** are written immediately.
- **Edits to existing files** wait for approval as a diff (see [Edits to project .py files](#edits-to-project-py-files)), unless `askBefore.editProjectFiles` is off. Files the agent created itself are exempt.
- Paths must be project-relative `.py` files, and code with a syntax error is refused.
- **Undo** on the turn reverts its module changes.

### Hot reload and stale cells

- The kernel runs `%autoreload 2`, and modules cellmate writes are reloaded at once, so new code is used without a restart.
- Project `.py` files are watched for changes, including changes you make in an editor. When a module changes after a cell that imports from it last ran, the cell shows **src/model.py updated since [4] · Re-run**. Objects built from the old code, such as `model = MyNet()`, are still the old version until you re-run the cell. **Re-run** reloads the module and re-executes the cell.
- `@src/model.py:RotaryAttention` puts a definition's source into the agent's context.
- The Drawer's **Project** tab lists the project's modules with their functions and classes (see [The Research Drawer](#the-research-drawer)).

### Modularizing a notebook

`/modularize [pkg-dir]` turns an exploratory notebook into a package plus a short driver notebook, keeping the original:

1. The notebook is copied to `<name>-driver.ipynb`, which opens in a new tab. A toast says *Created clean driver notebook …*.
2. In the driver, the agent moves reusable code (data loaders, model and math components, metrics, plotting utilities) into `<pkg-dir>/*.py` modules. `<pkg-dir>` defaults to your package folder as above, usually `src/`.
3. It replaces the bulky cells with imports and short experiment steps, deletes dead-end cells, and runs the driver top to bottom to check the results still reproduce.

The original notebook isn't changed.

---

# Part 4: Panels

## The Research Drawer

Open and close the Drawer with **Ctrl/Cmd+Shift+Y** (which works even while you type in the ask line or Chat), with `/drawer`, with the thread icon in JupyterLab's right sidebar, or with *Toggle Cellmate Research Drawer* in the palette. It always shows the notebook you're looking at.

The top of the Drawer, titled **Research Workbench**, holds:

- **Branched from \<notebook\>**, on forks;
- the **quick actions**:

  | Button | Does |
  |---|---|
  | **Check** | Run the reproducibility check; the report appears below the buttons ([Reproducibility](#reproducibility)). |
  | **Clean up** | Start `/clean` ([Cleaning up a notebook](#cleaning-up-a-notebook-clean)). |
  | **Fork** | Fork from the active cell ([Forking](#forking-and-branching)). |
  | **+ Snapshot** | Save a checkpoint and switch to the Notebook tab. |
  | **Report .md** | Export a Markdown report ([Exporting](#exporting-a-report-or-a-script)). |
  | **Script .py** | Export a `# %%` Python script. |

- the **Check report**, when you've run one.

Below are three tabs. The Drawer remembers the last one you used.

### Notebook tab

**Turns & Outline** lists every request and every markdown heading (`#` to `####`), in notebook order.

- Click an entry to jump to it; folded turns expand when you jump into them.
- Each turn shows its first line, a bead for its state, and the model and time, or *working* / *waiting* while it runs.
- Finished turns have **Rewind** (when there are cells below) and **×** (delete), which work like the request footer's buttons.
- **Fold turns** / **Expand turns** collapses or expands every turn in the notebook at once.

**Checkpoints** is the snapshot timeline, with **+ Checkpoint** ([Checkpoints](#checkpoints)).

### Inspect tab

![A DataFrame hover card, the Inspect tab's variable details with a histogram, and the A/B comparator](inspector-and-comparator.png)

- **Live Variables** lists the kernel's variables with a short summary each. See [Inspecting variables](#inspecting-variables).
- **Pinned Results** shows the plots and outputs you pinned, and the A/B comparator. See [Pinned results](#pinned-results-and-the-ab-comparator).

The tab's badge shows **!** when a tensor or array contains NaN or Inf, and otherwise the number of pins.

### Project tab

- **Findings**: the project's findings, with flags when their evidence changed. Click one to jump to its evidence. See [Findings](#findings).
- **Runs**: the run registry, with a metric picker, bars and a comparison of the runs you tick. See [Runs](#runs).
- **Papers**: the PDFs in `papers/`, a box to add one from arXiv, and **Mention** and **Open** on each. See [Papers as sources](#papers-as-sources).
- **Project Lab Notes**: an editor for `RESEARCH.md` or `.cellmate/notes.md` (its path is shown). Changes save automatically half a second after you stop typing (*Saving…*, then *Saved*). They sync to other open windows, and the agent gets the notes at the start of every new conversation.
- **Project Modules**: the project's Python modules, with their functions and classes.
  - **▸** expands a module.
  - Click a function or class to open the file side by side at that line.
  - **@** inserts `@path:Symbol` into the ask line.
  - **Split** opens the module side by side.
  - **Refresh** rescans.
- **Project Notebooks**: the project's notebooks, newest first, with a one-line summary each. A filled dot marks ones that are open. Click one to open it. **Refresh** rescans.

---

## Inspecting variables

### The Live Variables list

The Inspect tab lists the kernel's variables, refreshed after every cell that runs. **Refresh** forces a re-read. With three or more variables, a filter box appears: *Filter variables (name, shape, NaN)…*. It matches names and summaries, so typing `nan` finds tensors with NaNs. Variables with NaN or Inf are highlighted.

Click **▸** next to a variable for a full inspection:

- **Tensors and arrays:** shape, dtype, device, `grad`, memory, then min / max / mean / std and the 5th, 50th and 95th percentiles, with a small histogram. A warning line flags NaN or Inf.
- **DataFrames:** rows × columns, each column's dtype and null count, and a three-row preview table.
- **`nn.Module`:** parameter count (and trainable count), device, train/eval mode, and its top-level layers.
- **Other objects:** a short `repr`.

**@** inserts `@name` into the ask line.

### Hover cards

Rest the mouse for about half a second on a variable's name in any code cell, or on `inline code` in a rendered markdown cell. If that name is a live variable, a card with the same inspection pops up. Its buttons are **@name**, which mentions it in the ask line, and **Ask in Chat**. The card closes when you move away.

Inspection runs small, silent snippets in the kernel and only works while the kernel is free, not while one of the agent's cells is running.

---

## Pinned results and the A/B comparator

### Pinning

Under any cell with a plot or text output, click **Pin** (it becomes **Pinned ✓**; click again to unpin). A toast says *Pinned to Research Drawer (Ctrl/Cmd+Shift+Y).* The pin is a copy of the output, labelled with the cell number and first line, and it stays visible in the Inspect tab while you scroll elsewhere. Pins are saved in the notebook's metadata.

Each pin card has:

- **Jump** to scroll to its cell;
- **Compare** to attach it to the ask line (the image plus `@[N]`) so you can ask about it;
- **×** to unpin.

### Comparing two figures

With two or more figures pinned, the comparator appears above the pins:

- Two dropdowns choose **Figure A** (baseline) and **Figure B**. **A↔B** swaps them.
- **Swipe** shows A and B split by a draggable divider (*Split 50%*).
- **Blend** cross-fades between them with a slider.
- **Diff** shows a pixel-difference heatmap and *N% pixels differ*.
- **Expand** opens a full-window comparator (*Pinned Figure Comparator (A vs B)*). **Close (Esc)** leaves it.
- **Compare inline** puts both images and their cell references in the notebook's ask line, starting *Compare Figure A (…) vs Figure B (…)*. **Compare in Chat** does the same in Research Chat.

---

## Research Chat

![Research Chat with LaTeX, a read-only peek and Run in notebook](research-chat.png)

Research Chat is a side conversation for brainstorming, derivations and conceptual questions. It never adds cells to your notebook unless you click a button to do so.

### Opening it

Open it with **Ctrl/Cmd+Shift+O** (which also works from the ask line), with the chat-bubble icon in the right sidebar, with `/chat`, or with *Toggle Cellmate Research Chat* in the palette. `/chat <question>` opens it and sends the question.

It opens in the right sidebar. **Split** docks it in the main area next to your notebook, 50/50. **Sidebar** (or closing the split tab) puts it back.

### The header

- **The notebook pill**, such as **+ eda.ipynb**: attaches the active notebook as **read-only** context. Click it to toggle between that and **+ Notebook off**. It shows **No notebook** when none is open. When attached:
  - the chat gets the notebook's context (active cell, live variables, mentioned cells and notebooks);
  - it can call two read-only tools: `read_notebook` and `peek`.

  The chat agent has no tools that run, edit, delete or move cells, and the server blocks any attempt.
- **Open as notebook**: turn the current thread into a new `.ipynb`. Prose becomes markdown cells and fenced Python blocks become code cells. The notebook opens straight away, and a toast says *Promoted chat to …*.
- **Split** / **Sidebar**: where the panel is docked.
- **Clear**: clear this tab's messages and start a fresh conversation.

### Tabs

- **+** starts a new chat tab. Tabs are titled from their first question.
- Double-click a tab to rename it. **×** closes it (shown when there's more than one).
- A dot marks a tab whose reply is still streaming.
- Tabs and their messages persist across reloads and server restarts. They're stored in `~/.local/state/cellmate/projects/<project>/chats.json`, outside git.

### Asking

The composer is the same ask line as in the notebook: **Enter** sends, `@` mentions, pasted or dropped images, **Alt+↑/↓** history, and a model chip.

- Chat's agent and model choice is separate from the notebook's and is remembered in your browser.
- Slash commands don't apply in Chat.
- One reply runs at a time. Sending another first says *Wait for the current chat reply or press Stop first.*

### Replies

- Replies render as markdown, with LaTeX math.
- **Thinking · N lookups** expands to show the model's reasoning and each lookup (peeks, notebook reads, file searches).
- Every code block has:
  - **Copy**;
  - **Insert cell**, which inserts it below the active notebook cell without running it;
  - **Run in notebook**, which inserts it there and runs it in the kernel.
- **Insert as note** inserts the whole reply into the notebook as a markdown cell, below the active cell.

To take back a message, use **Edit & rewind** or **×** (see [Going back in Research Chat](#going-back-in-research-chat)).

---

## Quota and hardware in the status bar

![The Quota & System Usage popover](usage-popover.png)

The status bar item at the bottom left summarises your limits, for example:

```text
GPU 68% · 14.2/24.0 GB    Claude 34% 5h · 12% wk    Antigravity 44% 5h · 28% wk · 2% ctx
```

- **GPU** shows the first GPU's utilisation and memory (**2×GPU** when there are several). Without a GPU, it shows **RAM** used/total.
- **Claude** shows your Claude Code 5-hour and weekly rate-limit use. It appears after your first Claude turn, since that's when Claude Code reports it.
- **Antigravity** shows its 5-hour and weekly quota and, for the active notebook, how full the conversation's context is (**ctx**).

The item turns **amber** when any of these holds:

- a GPU's memory is at 90% or more;
- RAM (without a GPU) is at 92% or more;
- a 5-hour quota is at 80% or more;
- a weekly quota is at 90% or more;
- Claude reports that you're rate-limited.

Hover over the item for details. Click it for the **Quota & System Usage** popover:

- **Antigravity**: bars for each model group's 5-hour and weekly quota (percent used and left, and when each resets), your subscription tier, and the notebook's context meter. **Refresh** queries Antigravity again. It is also queried at startup and after each Antigravity turn.
- **Claude Code**: 5-hour and 7-day bars, with the reset time.
- **Compute & Memory**: utilisation and memory for each GPU (from `nvidia-smi`), and system RAM.

`cm --usage` prints Antigravity's quota in a terminal.

---

# Part 5: Sharing results

## Exporting a report or a script

Use `/export md`, `/export py`, **Report .md** or **Script .py** in the Drawer, or `cm --export md|py notebook.ipynb [-o PATH]` in a terminal. From JupyterLab, the export uses the notebook as currently shown, including unsaved changes, and a toast offers **Open**.

### Markdown report: `<notebook>-report.md`

Written next to the notebook, overwriting any earlier report of the same name. It contains:

- a title from the notebook's name;
- markdown cells as they are, with images from attachments extracted;
- **request cells as quotes**: `> **Request (Opus 5.5):** …`, followed by the approved **plan** and its outcome when the turn had one;
- code in `python` blocks, followed by text outputs in `text` blocks;
- figures saved as files in `<notebook>-report_figures/` (`fig-1.png`, `fig-2.svg`, …) and linked;
- for **collapsed turns**, only the request and the concluding note; the intermediate cells are left out;
- **folded helper cells** moved to a collapsible *Appendix: Helper Definitions* at the end;
- a **References** section listing the papers the notebook cites or mentions ([Papers as sources](#papers-as-sources)).

Collapse the exploratory turns before exporting, or run `/clean` first, to get a tighter report.

### Python script: `<notebook>.py`

A runnable script in the `# %%` cell format, which VS Code, PyCharm and Jupytext understand:

- code cells become `# %%` blocks, with IPython magics and `!` lines commented out so the file is valid Python;
- markdown cells become commented `# %% [markdown]` blocks, and request cells are prefixed `Request:`;
- undone turns and empty cells are skipped.

---

## Summaries, findings and lab notes

- **`/distill [focus]`** asks the agent for one self-contained markdown cell summarising the notebook so far: setup, key metrics and findings, caveats and next steps. Add a focus to narrow it, such as `/distill only the ablations`.
- **Findings.** When you ask ("log this as a finding"), or after `/ablate`, the agent records a result, a ruled-out idea or an open question with its `log_finding` tool, tied to the cells that show it. It's saved in `.cellmate/findings.jsonl` and appended to the lab notes as a bullet with where its evidence is and a timestamp, for example `- Weight decay above 0.1 hurts val loss (evidence: ablation.ipynb [7])  *[2026-12-23 14:02]*`. The notes file is created (titled *Project Research Notes*) if it doesn't exist. See [Experiment memory](#experiment-memory-runs-findings-and-search).
- **Runs.** Experiment runs, with their config and metrics, are kept in `.cellmate/runs.jsonl` and compared in the Drawer; see [Runs](#runs).
- **The lab notes** are shared by every notebook in the project and included at the start of every new conversation, so findings carry over to tomorrow's notebook. Edit them in the Drawer's Project tab, or in any editor.
- **Searching:** `cm --search QUERY` searches findings, runs, the lab notes, and every notebook's requests, notes, code and text outputs. The agent can search the same places; see [Searching the project](#searching-the-project).

---

# Part 6: Reference

## Settings

Open *Settings → Settings Editor → Cellmate*, or edit the JSON in the Advanced Settings Editor. Changes apply immediately.

| Setting | Default | Meaning |
|---|---|---|
| `agent` | `"claude"` | The agent for notebooks that haven't picked one: `"claude"` or `"agy"`. |
| `claudeModel` | `""` | Default Claude model id (`opus`, `sonnet`, `claude-opus-5-5`, …). Empty means your Claude Code default. |
| `claudeEffort` | `""` | Default Claude effort: `low`, `medium`, `high`, `xhigh`, `max`. Empty means Claude Code's default. |
| `agyModel` | `""` | Default Antigravity model family (`gemini-4-neon`, …). Empty means Antigravity's default. |
| `agyEffort` | `""` | Default Antigravity thinking level (what the model offers). Empty means its default. |
| `askBefore.shell` | `true` | Ask before running shell commands (read-only ones such as `ls`, `head`, `nvidia-smi` are fine). |
| `askBefore.delete` | `true` | Ask before deleting or moving files. |
| `askBefore.install` | `true` | Ask before installing packages. |
| `askBefore.overwrite` | `true` | Ask before overwriting existing files. |
| `askBefore.editMyCells` | `true` | Show edits to your cells as diffs to accept, and ask before deleting them. |
| `askBefore.editProjectFiles` | `true` | Show edits to existing project `.py` files as diffs to accept. |
| `planFirst` | `"auto"` | When the agent proposes a plan before running anything: `"auto"` (before expensive or open-ended work), `"always"` or `"never"`. `/plan` asks for one on a single request. See [Plans and predictions](#plans-and-predictions). |
| `suggestRename` | `true` | Offer a name for dated notebooks after the first answer. |
| `notifyLongRunsSeconds` | `20` | Desktop notification for cells and turns longer than this that finish while the window is in the background. `0` turns notifications off. |

A notebook's own model choice (from the chip) overrides the defaults. More on settings, shortcuts and files is in [Configuration](configuration.md).

---

## Keyboard shortcuts

**Notebook and panels**

| Shortcut | Where | Does |
|---|---|---|
| **Ctrl/Cmd+K** | Notebook | Ask about the active or selected cells (the ask line opens on the cell) |
| **Ctrl/Cmd+Shift+Enter** | Notebook | Jump to the ask line at the end |
| **P** | Command mode | Turn the active cell into a request cell |
| **Shift+Enter** | A request cell | Send it (or re-send it if you changed the text) |
| **Ctrl/Cmd+Shift+Y** | Anywhere | Open or close the Research Drawer |
| **Ctrl/Cmd+Shift+O** | Anywhere | Open or close Research Chat |
| **I, I** | Command mode | Interrupt the kernel, which also stops the agent |

**In an ask line**

| Shortcut | Does |
|---|---|
| **Enter** | Send, or queue while a turn runs |
| **Shift+Enter** | New line |
| **Alt+↑** / **Alt+↓** | Previous / next sent request |
| **Escape** | Back to the notebook (closes a cell's ask line) |
| **↑** (empty line) | Back to the notebook |
| **@** | Mention menu |
| **/** (at the start, notebook ask line only) | Slash-command menu |
| **↑** / **↓**, **Enter** / **Tab**, **Escape** | Move through, pick from, or close a menu |

**Approvals and questions**

| Shortcut | Does |
|---|---|
| **Alt+Enter** | Accept / Run / Delete cell / Accept module edit |
| **Ctrl/Cmd+Enter** inside the waiting cell | Accept |
| **Alt+Backspace** | Reject / Skip / Keep |
| **Enter** in the reason box | Reject with that reason |
| **1**–**6** | Pick a choice chip (outside text boxes and editors) |

**Figures**

| Shortcut | Does |
|---|---|
| **Alt+drag** on a plot | Crop a region to ask about |
| **Escape** | Cancel a crop, or close the comparator's expanded view |

To rebind the first five, open *Settings → Settings Editor → Keyboard Shortcuts* and search for "cellmate". See [Keyboard shortcuts](configuration.md#keyboard-shortcuts).

---

## Command palette

Open the palette with **Ctrl/Cmd+Shift+C**. These commands are under **Cellmate**:

| Command | Same as |
|---|---|
| Ask the agent about this cell | Ctrl/Cmd+K |
| Turn this cell into a request to the agent | P |
| Ask the agent for the next step | Ctrl/Cmd+Shift+Enter |
| Stop the agent | **Stop** (only while a turn runs) |
| Start a new agent conversation | `/reset` (only when there's a conversation and no turn running) |
| Fork notebook from active cell | `/fork` |
| Save notebook checkpoint snapshot | `/checkpoint` |
| Extract active cell functions/classes to .py module | `/extract` |
| Rewind notebook & agent context to active cell | `/rewind here` (not while a turn runs) |
| Clean up notebook (remove dead ends, tidy, keep results) | `/clean` (not while a turn runs) |
| Check notebook reproducibility | **Check** in the Drawer |
| Toggle Cellmate Research Drawer | Ctrl/Cmd+Shift+Y |
| Toggle Cellmate Research Chat | Ctrl/Cmd+Shift+O |

---

## Messages you may see

Toasts appear at the bottom right. Most close by themselves; the clean-up and rename toasts stay until you act on them or close them.

| Message | Meaning and what to do |
|---|---|
| *Not connected to the notebook server. If it stopped, run `cm` in a terminal again.* | The server stopped (idle shutdown, `cm --stop`, a reboot). Run `cm` in the project; the page reconnects. |
| *Claude stopped: \<error\>* | The turn failed. The message says why: the CLI isn't logged in, the quota ran out, the connection dropped, and so on. See [Troubleshooting](troubleshooting.md#agents). |
| *Claude: \<note\>* (warning) | The agent CLI reported something, such as a retry or a fallback model. The text is also listed in the turn's steps. |
| *The agent is still working on the last request. Stop it first.* | You tried to send a request cell while a turn is running. Wait, stop the turn, or queue from the ask line. |
| *Requests are sent one at a time: press Shift+Enter on the request itself.* | A batch run passed an edited request; requests are never sent by Run All. |
| *Claude finished without changing anything.* | A cell request ended with no change and no answer. |
| *Stop the running request before starting a new conversation.* / *Stop the running agent turn first.* | Reset, delete, rewind, restore and Undo-from-toast need the turn stopped. |
| *Already at the latest cell — click Delete on this turn to remove it too.* | Rewind had nothing below the point to remove. |
| *No agent turns in this notebook to rewind.* | `/rewind` found no requests. |
| *Nothing to clean up yet: this notebook has no code.* | `/clean` needs at least one non-empty code cell. |
| *Select a code cell containing functions or classes to extract.* | `/extract` without a code cell selected. |
| *Checkpoint not found.* | The checkpoint was deleted, or the notebook was renamed (checkpoints belong to a path). |
| *Kernel restart failed: …* | Restart & Run couldn't restart the kernel. Restart it from the Kernel menu. |
| *Couldn't rename the notebook: …* | The suggested name exists, or the file can't be renamed. Use **Another name**. |
| *Couldn't fetch the paper: …* | `/paper` or the Drawer's **Add** couldn't download from arXiv: no network, a wrong id, or arXiv didn't return a PDF. Check the id, or download the PDF yourself and drop it on the ask line. |
| *Couldn't add x.pdf: that file isn't a PDF* | The dropped file doesn't start like a PDF. Files over 60 MB are refused too. |

More, including messages `cm` prints, are in [Troubleshooting & FAQ](troubleshooting.md).

---

## Legacy IPython magics

Before the JupyterLab extension, cellmate was a set of IPython magics, and they still work in terminal IPython, VS Code notebooks and plain Jupyter:

```python
%load_ext cellmate
```

```python
%%claude [-m MODEL] [-e EFFORT] [-c] [--ask]
plot revenue by month
```

- `%%agy` takes the same options for Antigravity.
- `-m` picks the model and `-e` the effort.
- `-c` continues the previous conversation.
- `--ask` asks before running the generated code.
- `%claude_code` and `%claude_reset` are also available.

They don't have the turn threading, diffs, Drawer or Chat described in this guide. Development focuses on the JupyterLab extension.
