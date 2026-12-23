# cellmate

### Claude Code in Jupyter, where the notebook is the chat.

Type under your last cell. The agent writes the next ones, runs them, looks at the plots, and leaves notes worth keeping. Write some code yourself, then ask again: it knows what you ran.

![Asking for a plot, dropping bad rows in a cell of my own, then asking a follow-up that uses the filtered data](https://raw.githubusercontent.com/saketatreya/cellmate/main/docs/demo.gif)

<sub>Real JupyterLab, kernel and interface. The agent's replies are scripted so the recording is repeatable (<a href="https://github.com/saketatreya/cellmate/blob/main/labextension/e2e/demo.mjs">source</a>).</sub>

```bash
uv tool install git+https://github.com/saketatreya/cellmate
cd your-project && cm
```

That opens a notebook on your project's own Python environment. It uses the `claude` CLI you're already signed in to (or `agy`, Google's Antigravity), so there's no API key to set up.

## Why

With a chat panel, your work ends up in two places: the reasoning in the chat, the code in the notebook. You explain what you just ran, and when you close the panel, half the story goes with it.

In cellmate there's only the notebook. You and the agent take turns writing cells in it, and when you're done, the `.ipynb` *is* the record. It's an ordinary notebook that opens on GitHub, in VS Code, or on a colleague's machine without cellmate.

## What that gets you

**It keeps up with you.** Every request comes with your live variables, their shapes and dtypes, and the cells you've run since last time. Drop some rows, rename a column, retrain a model, then just say "now plot that".

**It doesn't make a mess.** Quick looks like `df.head()` run out of sight instead of piling up as cells. You can fold a long answer down to its conclusion.

**It asks where you're looking.** Edits to your cells appear as diffs inside the cell. Questions show up as buttons. Shell commands, installs, deletes and overwrites wait for your OK, and you can fix the code before it runs.

**It knows what's gone stale.** Change something upstream, and the cells below that used the old value are tagged **Out of date**, with a button to re-run them. The agent is told too, so it doesn't build on old numbers.

**You can back out.** Undo removes everything an answer did, including edits to your cells and `.py` files, and takes it out of the agent's memory.

**You can hand it to someone.** `/clean` removes the dead ends, gathers the imports, adds headings and puts the cells in an order that runs top to bottom:

![A notebook after /clean: title, setup cell, results and notes](https://raw.githubusercontent.com/saketatreya/cellmate/main/docs/clean-up.png)

## Small things you'll use every day

- `Ctrl/Cmd+K` asks about one cell. Drag a box on a plot to ask about that part of it.
- **Fix** appears under every traceback.
- `@` mentions a dataframe, cell, file, other notebook, or a page of a PDF.
- Keep typing while a model trains. Your next request waits in line.
- Paste a screenshot of an equation or a chart.
- **Verify** has a second agent check the first one's work in your live kernel.
- On a remote GPU box, `cm` prints the SSH tunnel command for you.
- `cm --check` finds hidden state, out-of-order runs and missing seeds in any notebook.

There's more when you want it: checkpoints, forks, experiment tracking, arXiv papers, report export and a side chat. It's all in the [user guide](https://github.com/saketatreya/cellmate/blob/main/docs/usage.md).

## Questions

**Why not Jupyter AI or Notebook Intelligence?** Both are good, and both support far more models. Their agents work from a chat panel. Notebook Intelligence's Chatbook also puts prompts in cells, with each prompt generating that cell's code. In cellmate, one request can become several cells, with the agent reading each result before writing the next.

**Why not Claude Code in a terminal?** It works well on files. Here it works in your running kernel, on data that's already loaded, and can see the plots.

**Why not marimo?** marimo prevents stale state by design, with its own notebook format. If you can switch, take a look. cellmate is for staying on `.ipynb`.

**What does it cost?** cellmate is free and MIT-licensed. The agent's usage counts against your own plan.

**What leaves my machine?** What the agent CLIs send to their providers: your requests, the cells, outputs and variable summaries that go with them, and any files the agent reads. Nothing else, unless you ask for an arXiv paper. cellmate has no telemetry and never reads your credentials. [Details](https://github.com/saketatreya/cellmate/blob/main/docs/security.md#what-leaves-your-machine).

## Before you install

- Linux or macOS (Windows through WSL), with [uv](https://docs.astral.sh/uv/) and either [Claude Code](https://claude.com/claude-code) or Antigravity signed in.
- Python kernels only, in JupyterLab 4. Keep the notebook's tab open while the agent works.
- **It isn't a sandbox.** The agent runs code in your kernel, as you. The approval check catches common dangers, not every possible one, and agents can read files and fetch web pages without asking. Use it on projects you trust, and read the [security notes](https://github.com/saketatreya/cellmate/blob/main/docs/security.md).

## Docs

[Getting started](https://github.com/saketatreya/cellmate/blob/main/docs/getting-started.md) ·
[User guide](https://github.com/saketatreya/cellmate/blob/main/docs/usage.md) ·
[Recipes](https://github.com/saketatreya/cellmate/blob/main/docs/recipes.md) ·
[`cm` reference](https://github.com/saketatreya/cellmate/blob/main/docs/cli.md) ·
[Configuration](https://github.com/saketatreya/cellmate/blob/main/docs/configuration.md) ·
[Troubleshooting](https://github.com/saketatreya/cellmate/blob/main/docs/troubleshooting.md) ·
[Architecture](https://github.com/saketatreya/cellmate/blob/main/docs/architecture.md) ·
[Development](https://github.com/saketatreya/cellmate/blob/main/docs/development.md)

[MIT](https://github.com/saketatreya/cellmate/blob/main/LICENSE). An independent project, not affiliated with Anthropic, Google or Project Jupyter.
