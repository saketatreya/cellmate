# Recipes

Workflows for common research tasks. Each one lists the steps and the features that help. The [user manual](usage.md) explains each feature in full.

- [First look at a new dataset](#first-look-at-a-new-dataset)
- [Reproduce an equation or algorithm from a paper](#reproduce-an-equation-or-algorithm-from-a-paper)
- [Debug a training run that goes wrong](#debug-a-training-run-that-goes-wrong)
- [Run a controlled ablation and record the result](#run-a-controlled-ablation-and-record-the-result)
- [Keep working while a long run trains](#keep-working-while-a-long-run-trains)
- [Get a second opinion on a result](#get-a-second-opinion-on-a-result)
- [Back out of a dead end](#back-out-of-a-dead-end)
- [Try two approaches side by side](#try-two-approaches-side-by-side)
- [Fix or change one cell](#fix-or-change-one-cell)
- [Move helper code into a package](#move-helper-code-into-a-package)
- [Make a notebook run top to bottom](#make-a-notebook-run-top-to-bottom)
- [Clean up a messy notebook](#clean-up-a-messy-notebook)
- [Share results](#share-results)
- [Work on a remote GPU machine](#work-on-a-remote-gpu-machine)
- [Build on earlier notebooks](#build-on-earlier-notebooks)
- [Think something through without touching the notebook](#think-something-through-without-touching-the-notebook)

---

## First look at a new dataset

```bash
cd ~/research/churn && cm eda
```

1. Ask for the shape of the data first, not conclusions:
   ```text
   Load @data/customers.parquet. Show shape, dtypes, missing values per column and 5 sample rows.
   ```
   `@` autocompletes project files, so the agent opens the right file straight away instead of searching for it.
2. Read the note cell under the output. The agent is told to point out what looks suspect, such as duplicated IDs, constant columns, impossible values, or leakage-prone fields.
3. Follow up in small steps ("Plot the distribution of `tenure` by `churned`", "Is `last_login` ever after `churn_date`?"). Each step becomes its own turn, so each one can be undone on its own.
4. Hover over a variable name in any code cell for about half a second to see a summary: dtypes, null counts and a three-row preview for DataFrames; min/mean/std and a histogram for arrays. The Drawer's **Inspect** tab (`Ctrl/Cmd+Shift+L`) lists all live variables.
5. When something is settled, save it for later notebooks:
   ```text
   Save to the lab notes: 3% of rows have tenure < 0 — data entry bug, filter them.
   ```
   The agent calls `log_finding`, which appends a dated bullet to `RESEARCH.md` (or `.cellmate/notes.md`). New notebooks in this project see the lab notes on their first turn.

---

## Reproduce an equation or algorithm from a paper

1. Get the paper into the project. For an arXiv paper, give its id to `/paper` and it's downloaded into `papers/`:
   ```text
   /paper 2104.09864 Eq. 13–15: rotary position embedding applied to q and k
   ```
   For any other PDF, drop it on the ask line; it's saved in `papers/` and mentioned for you. Point at the page that matters with `#p5`:
   ```text
   /paper @papers/roformer.pdf#p5 Eq. 13–15: rotary position embedding applied to q and k
   ```
   The agent gets that page's text (with `pdftotext` or `pypdf` installed) and reads the rest of the PDF when it needs to.
2. For an equation whose layout matters, also crop it from the PDF and paste it into the ask line (`Ctrl/Cmd+V`), up to 6 images per request.
   The agent first writes down the equations, tensor shapes and hyperparameters. Where the paper leaves something open that changes the result, it asks with **choice chips** instead of guessing. Answer with a click, the `1`–`6` keys, or a typed answer.
3. The implementation comes with shape assertions and a toy sanity check (for example, "rotating by position 0 is the identity").
4. If you have the paper's figure or a baseline curve, paste it next to your result and ask "Does our curve match Figure 4? What's different?". Or pin both plots in the Drawer and compare them with **Swipe**, **Blend** or **Diff**.
5. Ask the other agent to check the work: **Verify with Antigravity** (or Claude) on the turn. See [Get a second opinion](#get-a-second-opinion-on-a-result).
6. Notes that rely on the paper cite the page (`[RoFormer, p. 5](papers/roformer.pdf#page=5)`), and **Report .md** ends with a References section.

---

## Debug a training run that goes wrong

**The loss goes to NaN.**

1. Each turn, the agent's context lists the variables in your kernel, with `[HAS NaN!]` or `[HAS Inf!]` next to float tensors and arrays that contain them (up to 1M elements). It also shows the model's parameter count, device and train/eval mode, and GPU memory. So you can just ask:
   ```text
   The loss went NaN around step 1200. Find out where it first appears.
   ```
2. The agent uses `peek()` to check gradients, activations and inputs without adding cells. You can read those checks under **N steps** on the request. Only the cells that matter stay in the notebook.
3. If it proposes changing your training cell, the change arrives **as a diff inside that cell**. Read it, revert hunks you don't want, and press `Alt+Enter` to accept and run, or `Alt+Backspace` to reject with a reason.

**A cell raised an exception.** Click **Fix with Claude** (or Antigravity) under the traceback. The fix arrives as a diff on that cell. **Ask about it** opens an ask line on the cell if you'd rather discuss it first.

**Something looks off in an output.** Select the text in the output or traceback. An **Ask inline · Ask in Chat** pill appears with the lines quoted. For a plot, hold `Alt` and drag over the region you mean (or click **Crop & Ask**) to attach just that part.

---

## Run a controlled ablation and record the result

1. Make sure the baseline is in the notebook and has run.
2. Run:
   ```text
   /ablate warmup steps: 0, 500, 2000
   ```
   Because it's a multi-run job, the agent first proposes a **plan** with a prediction (for example, *2,000 warmup steps lowers final val loss by at least 0.02*). Click **Go**, or type a change and click **Change**.
   It keeps every other setting fixed, runs the variants, logs each one as a **run** (config and metrics), compares them with the baseline in a table or plot, records the takeaway as a **finding** tied to the cell that shows it, and says whether the prediction held.
3. Check the results in the Drawer's **Project** tab: under **Runs**, pick the metric and tick the variants to see exactly which settings differ; under **Findings**, the takeaway with a link to its evidence. The lab notes get a line too.
4. If you later re-run that comparison and the numbers change, the finding is flagged **evidence changed** so you know to look again.
5. Find it later from any notebook (ask *what did we learn about warmup?*) or from the terminal:
   ```bash
   cm --search warmup
   ```

---

## Keep working while a long run trains

1. Start the training cell yourself, or ask the agent to.
2. The ask line stays usable while it runs. Type the next steps and press `Enter`: they're **queued** (`Queued #1`, `Queued #2`), each with **Edit** and **Remove**.
   ```text
   When training finishes, plot train/val loss on one figure with a log y-axis.
   ```
3. Switch to something else. The browser tab title shows `●` while working, `?` if the agent needs your input, then `✓` when done or `!` on error. A run of 20 seconds or more that finishes while the tab is in the background sends a desktop notification (`notifyLongRunsSeconds`). Clicking it takes you to the cell.
4. If a turn errors or you stop it, the queue **pauses** rather than running steps that depended on it. Fix the problem and click **Send now**.
5. Each code cell's footer records how long it ran and the peak change in CUDA memory (`3.40 s · peak 14.2 GB (+1.6 GB VRAM)`). The status bar shows GPU utilisation and memory.

Press `I, I` (or the toolbar's ■) to interrupt the kernel. It stops the agent too.

---

## Get a second opinion on a result

With both `claude` and `agy` installed:

1. Hover over the turn and click **Verify with Antigravity** (on Claude turns) or **Verify with Claude** (on Antigravity turns). `/verify` does the same for the latest turn.
2. The reviewer receives the turn's request and cells. It checks invariants in your live kernel with read-only `peek()` calls: shapes and silent broadcasting, train/val/test overlap, NaNs and silently dropped rows, `model.eval()`/`torch.no_grad()`, devices, seeds, and fidelity to the stated equation. Then it writes one verdict note right below the turn. A verification request is drawn with a square bead.
3. For a narrower review across the whole notebook:
   ```text
   /verify check that the validation split never sees users from the training split
   ```

---

## Back out of a dead end

An abandoned attempt stays in the agent's context and keeps steering its suggestions, even after you delete the cells. cellmate's controls for going back also reset the agent's conversation, so the next turn starts from what's actually in the notebook.

| Situation | Do |
|---|---|
| The last request was badly worded | `/rewind`: the turn is removed and your prompt is back in the ask line to reword. |
| One turn in the middle was a mistake | Hover over it and click **Delete**. |
| Everything after some point was a mistake | Hover over the last good turn and click **Rewind here**. |
| Several recent turns | `/rewind 3`, or `/rewind here` to go back to the active cell. |
| The cells are fine, but the conversation has drifted | **New conversation** in the model menu, or `/reset`. |

After deleting or rewinding:

- The toast's **Undo** puts the notebook back exactly as it was. A checkpoint is also saved in the Drawer.
- The toast's **Restart & Run** restarts the kernel and re-runs the remaining cells, which clears variables that only deleted cells had made.

![The toast after deleting a turn](rewind-toast.png)

In Research Chat, hover over one of your messages: **Edit & rewind** drops it and everything after it and puts it back in the input box; **×** just drops them.

---

## Try two approaches side by side

1. Hover over the last turn both approaches share and click **Fork**, or use `/fork rope-variant` (from the active cell), or from the terminal:
   ```bash
   cm --fork ablation rope-variant --up-to 12
   ```
   The fork keeps the cells and outputs, gets its own agent conversation, and records where it came from (shown as *Branched from …* in the Drawer).
2. Work in both notebooks. Each has its own kernel and agent, and both can run at the same time.
3. To compare figures, **Pin** a plot in each notebook (the footer button under a figure). Then open the Drawer's **Inspect** tab and use **Swipe**, **Blend**, or **Diff** (a pixel-difference heatmap with the percentage of pixels that differ). **Compare inline** or **Compare in Chat** sends both images to an agent.
4. Before trying something risky in place, save a snapshot with `/checkpoint before refactor` or **+ Snapshot**, and **Restore** it from the Drawer if needed.

---

## Fix or change one cell

1. Click into the cell and press `Ctrl/Cmd+K` (or select several cells first).
2. Ask about it in place: "vectorize this", "why is this slow?", "add a docstring and type hints".
3. If the agent only changes this cell, no request cell is added: you get a diff in the cell to accept or reject. If it needs new cells, they go right below the cell.

To write a longer request with markdown or LaTeX, press `P` on any cell in command mode to turn it into a request cell, write it, and press `Shift+Enter`. Editing an answered request and pressing `Shift+Enter` again undoes the old answer and asks again.

---

## Move helper code into a package

**Keep the notebook self-contained, but tidy.** Click **Fold as helper** on a cell that only defines functions or classes. It collapses to a one-line signature bar and still runs. The agent does this on its own for long definition-only cells.

**Extract a cell's definitions:**

1. Select the cell(s) and type `/extract` (or click **Extract to .py** on a cell).
2. Choose the companion module `helpers/<notebook>_helpers.py`, or a module under `src/`, new or existing.
3. The functions and classes, plus the imports and constants they use from earlier cells, are written to the module. The cell is replaced by `from … import …` and re-run.

**Turn the whole notebook into a package plus a driver:**

```text
/modularize src/churn
```

This forks the notebook into `eda-driver.ipynb`. In the driver, the agent moves reusable code into `src/churn/*.py` with `write_module`, replaces the bulky cells with imports, removes dead ends, and runs the driver top to bottom to check the results still reproduce. The original notebook isn't touched.

Afterwards:

- Modules are hot-reloaded (`%autoreload 2`). If a module changes after a cell that imports from it last ran, that cell shows `src/churn/features.py updated since [4] · Re-run`.
- `@src/churn/features.py:build_features` in a request puts that function's source into the agent's context.
- The Drawer's **Project** tab lists the project's modules and their functions and classes. Clicking one opens the file beside the notebook.

---

## Make a notebook run top to bottom

1. Click **Check** in the Drawer, or run `cm --check eda` in a terminal. The doctor lists:
   - ghost variables (used, but defined only by cells that no longer exist);
   - names used before they're defined;
   - out-of-order execution counts;
   - unexecuted cells above executed ones;
   - cells edited since they last ran;
   - missing random seeds.
2. Click an issue to jump to the cell. Click **Fix with agent** to have the agent fix them.
3. Prove it: **Kernel → Restart Kernel and Run All Cells**. Request cells don't re-send during Run All.
4. Add `cm --check` to CI or a pre-commit hook. It exits with status 1 if any notebook has an error.

---

## Clean up a messy notebook

A long session leaves failed attempts, re-runs, `df.head()` looks, debugging notes and a request cell for every turn. To get back to a readable notebook:

1. Type `/clean`, optionally with instructions: `/clean keep the EDA plots, merge the two training sections`. Or click **Clean up** in the Drawer.
2. Watch it work. It deletes, merges and moves cells and adds a title and headings without asking about each one. Risky code still pauses.
3. When it's done, the request cells are gone and the notebook reads as a document. Click **What changed** in the toast for the agent's summary.
4. Click **Restart & Run all** in the toast to prove the cleaned notebook runs from a fresh kernel.
5. Not what you wanted? **Undo** in the toast puts back the notebook exactly as it was. The **Before clean up** checkpoint in the Drawer does the same later, and **Fork** on it opens the original beside the cleaned one.

The agent starts a fresh conversation after the clean-up, so it's also a good way to shed a long context: clean up, then carry on from the tidy notebook. To share a fixed snapshot instead, see [Share results](#share-results).

---

## Share results

| To share | Do |
|---|---|
| A written summary inside the notebook | `/distill` (optionally with a focus): the agent writes a markdown summary of the setup, findings and caveats. |
| A report | `/export md`, **Report .md** in the Drawer, or `cm --export md eda`: `eda-report.md` plus `eda-report_figures/`. Undone turns are dropped, collapsed turns keep only their concluding note, and helper code goes in an appendix. |
| A script | `/export py`, **Script .py**, or `cm --export py eda -o train.py`: a `# %%` script with magics commented out. |
| The notebook | Run `/clean` first to drop dead ends and request cells (see [Clean up a messy notebook](#clean-up-a-messy-notebook)). Commit the `.ipynb` as it is. It uses a stock `python3` kernelspec and opens anywhere. See [Notebook format](notebook-format.md) for the metadata it carries. |

---

## Work on a remote GPU machine

```bash
ssh gpu-node
cd ~/llm-study && cm ablation
```

`cm` sees that it's running over SSH. It doesn't try to open a browser, it uses a stable port for the project, and it prints the tunnel command:

```text
→ ablation.ipynb · llm-study/.venv (Python 3.12) · remote SSH session
  http://127.0.0.1:19142/lab?token=…
  ssh -N -L 19142:127.0.0.1:19142 you@10.0.3.17
```

Run the `ssh -N -L …` line on your laptop (use your SSH alias in place of the address if you have one), then open the URL. The port stays the same across `cm --stop` and restarts, so the tunnel can stay up.

Tips:

- The agent CLIs must be installed and logged in **on the remote machine**.
- If your laptop sleeps or the tunnel drops, a cell that's already running keeps running in the remote kernel. An agent turn, though, stops when its browser tab disconnects. If you plan to disconnect, let the long cell start, then ask for the follow-up analysis after you reconnect.
- The server stops only an hour after the last kernel goes away, so an open notebook's kernel and variables are still there when you reconnect.

---

## Build on earlier notebooks

- **Mention another notebook** in a request (`@2026-12-20-baseline.ipynb`). The agent gets a digest of it: its requests, notes, and a code outline with short outputs.
- **Mention a cell** with `@[4]` to attach its code and outputs, even when asking from the bottom of a long notebook.
- **Lab notes** (`RESEARCH.md` or `.cellmate/notes.md`) are shared by every notebook in the project, and the agent reads them on the first turn of each conversation. Edit them in the Drawer's Project tab, or ask the agent to save a finding.
- **Project memory:** every new conversation starts with the project's findings, its best runs and the latest runs, so a fresh notebook knows what's been tried. The Drawer's **Runs** compares runs from every notebook.
- **Ask the agent to look:** *have we tried label smoothing before?* It searches findings, runs, notes and every notebook's cells and outputs with `search_project`.
- **Find things** yourself across the project with `cm --list` and `cm --search QUERY`, or the notebook switcher in the Drawer's Project tab.

---

## Think something through without touching the notebook

Open **Research Chat** (`Ctrl/Cmd+Shift+I`, or `/chat <question>`). It's a side conversation that never adds or changes cells. Use it to derive something in LaTeX, plan an experiment, or ask about your data.

- With **+ notebook** on, the chat sees the active notebook's context and can look at your live variables with read-only `peek()` and `read_notebook()`.
- Every code block in a reply has **Copy**, **Insert cell** and **Run in notebook**. Every reply has **Insert as note**.
- Use **+** for separate threads. They're saved per project, outside git.
- **Open as notebook** turns a productive thread into a new `.ipynb`, with prose as markdown cells and Python blocks as code cells.
- **Split** docks the chat beside the notebook; **Sidebar** puts it back.
