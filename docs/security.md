# Security & approvals

cellmate gives an AI agent your live kernel. Whatever code the agent runs, runs as you, with your files, credentials and network. cellmate makes the risky parts visible and asks before them, but **it is not a sandbox**. This page describes exactly what is gated, what is refused, what isn't covered, and what leaves your machine.

- [Summary](#summary)
- [Who can reach the server](#who-can-reach-the-server)
- [What the risk checker flags](#what-the-risk-checker-flags)
- [What pauses for approval](#what-pauses-for-approval)
- [What is refused outright](#what-is-refused-outright)
- [What the agents' own tools may do](#what-the-agents-own-tools-may-do)
- [What leaves your machine](#what-leaves-your-machine)
- [Known limits](#known-limits)
- [Recommendations](#recommendations)

---

## Summary

| | Default behaviour |
|---|---|
| Ordinary analysis code | Runs immediately |
| Shell commands (other than read-only ones), deleting/moving files, installing packages, overwriting files the agent didn't create | Pauses for **Run / Skip** |
| Editing or deleting your cells | Shown as a diff / confirmation; you accept or reject |
| Editing an existing project `.py` file | Shown as a diff; you accept or reject |
| `peek()` with anything risky or any file write | Refused on the server |
| Logging runs and findings (`.cellmate/runs.jsonl`, `.cellmate/findings.jsonl`, a line in the lab notes) | Runs immediately; these are the only files the agent writes outside `.py` modules |
| A plan before expensive work | Waits for **Go** (by default only for expensive or open-ended work; see `planFirst`) |
| The agent editing or deleting your request cells | Refused |
| `.py` writes outside the project, or into `.git`, `.venv`, … | Refused |
| Claude Code's shell, edit and write tools | Not available |
| Antigravity's terminal | Refused |
| **Reading files, environment variables, network access** | **Not gated** |

---

## Who can reach the server

- **JupyterLab** listens on `127.0.0.1` only, with a random 48-hex-character token. The token is kept in the registry file `$XDG_STATE_HOME/cellmate/servers/<slug>.json`, created with mode `0600`.
- **The browser WebSocket** (`/cellmate/ws`) and **`POST /cellmate/open`** use Jupyter's normal authentication. The WebSocket additionally requires permission to execute kernels.
- **The MCP endpoint** (`/cellmate/mcp/<token>`), which the agent CLIs call to use the notebook tools:
  - accepts requests only from `127.0.0.1` or `::1`;
  - needs a per-session token (32 hex characters, unique per notebook or chat tab, gone when that session closes);
  - is never given the token on a command line, where any local user could see it in `ps`. Claude Code gets it in a temp file with mode `0600`; Antigravity gets it over a pipe.
- Over SSH, `cm` only prints a tunnel command. The server still listens on the remote machine's loopback interface only.

Anyone who has the JupyterLab token, or a notebook session's MCP token, can run code as you. Treat the URL that `cm` prints like a password.

---

## What the risk checker flags

Before a `run_cell`, `peek` or `edit_cell` reaches your kernel, the server analyses the code statically (`src/cellmate/server/risk.py`). It first converts IPython syntax (`%magic`, `!cmd`, `%%bash`) to Python, looking inside the code that `%time`, `%timeit`, `%prun`, `%%time`, `%%timeit`, `%%prun` and `%%capture` run, then walks the AST, resolving import aliases (`import shutil as sh`) and string constants assigned earlier in the same code. It produces findings of four kinds.

### `shell`: running programs

- `!cmd`; the cell magics `%%bash`, `%%sh`, `%%script`, `%%perl`, `%%ruby`; the line magics `%system`, `%sx`, `%sc`, `%run`;
- `subprocess.run/call/check_call/check_output/Popen/getoutput/getstatusoutput`, `os.system`, `os.popen`, `os.exec*`, `os.spawn*`, `os.posix_spawn`, `pty.spawn`, `asyncio.create_subprocess_shell/exec`;
- any command line it can't read (a computed command).

Shell command lines are split on `|`, `||`, `&&`, `;`, `&`, newlines, `$(` and backticks. Leading `VAR=value` assignments and the wrappers `sudo`, `nohup`, `time`, `env`, `exec`, `xargs`, `command`, `nice`, `stdbuf` and `timeout` (with their options) are stripped first. A command line is *not* flagged if every command in it is read-only:

- `ls`, `cat`, `head`, `tail`, `less`, `wc`, `du`, `df`, `pwd`, `nvidia-smi`, `which`, `echo`, `grep`/`rg`, `file`, `stat`, `tree`, `nproc`, `free`, `uname`, `hostname`, `date`, `env`, `whoami`, `ps`, `top`, `uptime`, `lscpu`, `lsblk`, `md5sum`/`sha256sum`, `sort`, `uniq`, `cut`, `column`, `jq`, `diff`, `cmp`, `realpath`, `basename`, `dirname`, `readlink`, `zcat`, `nl`, `od`, `xxd`, `hexdump`, `sleep`, and a few more;
- `git status/log/diff/show/rev-parse/ls-files/blame/describe`, and the listing forms of `git branch`, `git tag` and `git remote`;
- `pip list/show/freeze`, `conda list/info`, and `--version` of `python`, `uv`, `nvcc`, `pip` and `conda`.

Any other `git` command is flagged as "changes the repository".

### `delete`: removing, moving or truncating files

- `rm`, `rmdir`, `shred`, `unlink`, `trash`; `mv`, `dd`, `truncate`; `find` with `-delete`, `-exec` or `-execdir`; `%rm`, `%mv`, `%rmdir`;
- `os.remove/unlink/rmdir/removedirs/rename/replace/renames/truncate`, `shutil.rmtree/move`, `send2trash`, and pathlib's `.unlink()`/`.rmdir()`.

### `install`: changing packages

`pip`, `pip3`, `python -m pip`, `uv` (including `uv pip`), `conda`, `mamba`, `micromamba`, `apt`, `apt-get`, `dnf`, `yum`, `brew`, `npm`, `pnpm`, `yarn` or `cargo` followed by `install`, `add`, `remove`, `uninstall`, `upgrade`, `update` or `sync`, and the `%pip`, `%conda`, `%mamba` and `%uv` magics.

### `overwrite`: writing over a file

The checker looks at:

- `open(…)` in a writing mode (`w`, or `+` without `a`), and `Path.open(…)`;
- `Path.write_text/write_bytes`;
- pandas `to_csv/to_parquet/to_excel/to_json/to_pickle/to_feather/to_hdf/to_stata/to_netcdf/to_zarr`;
- `savefig`;
- `numpy.save/savez/savez_compressed/savetxt`, `torch.save`, `joblib.dump`, `shutil.copy/copy2/copyfile/copytree`;
- `%%writefile`;
- shell redirects `>`/`>>` (except to `/dev/null`) and `sort -o`.

Such a write is flagged when:

- the target file **already exists and the agent didn't create it** in this notebook's conversation; or
- the target path **can't be worked out statically**. Literals, constants assigned earlier, `Path(…)`, `os.path.join(…)` and `/` joins of those are followed; anything else counts as a computed path.

Writes to new files aren't flagged. The checker remembers the files the agent created, so rewriting its own `results.csv` later doesn't ask again. That list is cleared when both agents' conversations are reset. Writing to an in-memory buffer (`io.BytesIO`, `io.StringIO`) isn't a file write. Append (`a`) and exclusive-create (`x`) modes aren't flagged in `run_cell`, since they can't destroy data. In `peek` they're refused like any other write.

---

## What pauses for approval

When a check finds risks whose `askBefore.<kind>` setting is on (all are on by default), the cell is inserted but **not run**. An amber bar lists what was found ("shell: pip install transformers") and offers:

- **Run** (`Alt+Enter` or `Ctrl/Cmd+Enter`, in the waiting cell or an ask line): runs the code, including any edits you made to it in the cell. The agent is told the final code.
- **Skip** (`Alt+Backspace`, same places), with an optional reason: the cell is removed, and the agent gets "The researcher declined this: *reason*. Don't retry it as is."

These also pause, under their own settings:

- **`askBefore.editMyCells`:**
  - `edit_cell` on a cell the current turn didn't create appears as an in-editor diff (accept, reject, revert individual hunks, or edit the proposal).
  - `delete_cell` on such a cell asks **Delete cell / Keep**.
  - A checkpoint (`Before: <request>`) is saved first.
- **`askBefore.editProjectFiles`:** `write_module`/`edit_module` on an existing `.py` file the agent didn't create in this conversation appears as a diff to accept, reject or edit.

While a turn waits for you, the browser tab title shows `?`.

---

## What is refused outright

These don't depend on settings:

- **`peek` that changes anything.** Any risk, or a write or append to any file, including a new one. The agent is told to use `run_cell`.
- **Chat `peek` that changes anything**, by the same rule. Research Chat has no other way to touch the kernel.
- **Editing or deleting request cells.**
- **Unknown tools**, and in Research Chat, any tool except `peek`, `read_notebook` and `search_project`.
- **Bad module paths:** empty, `..`, absolute paths escaping the project, paths through `.git`, `.venv`, `venv`, `env`, `node_modules`, `__pycache__`, `.cellmate`, `dist`, `build`, `target` or the cache folders, and code that doesn't parse.
- **Tool calls after a turn ends or the tab closes.** Pending calls get "Not run: the researcher stopped this turn." or "Not run: the notebook was closed."

---

## What the agents' own tools may do

| | Claude Code | Antigravity |
|---|---|---|
| Read files | Yes (`Read`, `Glob`, `Grep`) | Yes (granted on request) |
| Web search and fetch | Yes (`WebSearch`, `WebFetch`) | Yes (granted on request) |
| Run commands | **No.** `Bash` isn't in `--tools`. | **No.** Terminal permission requests are refused, and shown as a warning on the turn. |
| Edit or write files | **No.** `Edit` and `Write` aren't in `--tools`. | **Not prevented** (see below) |
| Other MCP servers | **No** (`--strict-mcp-config`) | Whatever your `agy` configuration has |

Both agents are told to do all work through the notebook tools.

---

## What leaves your machine

cellmate's own code talks only to `localhost` (the browser, the kernel and the agent CLIs), with one exception: when you use `/paper` with an arXiv id, or **Add** in the Drawer's Papers section, the server downloads that paper from `arxiv.org` and its metadata from `export.arxiv.org`. Those requests carry only the paper's id, with a generic user agent. (`CELLMATE_ARXIV_URL` and `CELLMATE_ARXIV_API` change the hosts.) The agent CLIs send things to their providers (Anthropic for Claude Code, Google for Antigravity) under your subscription's terms. That includes:

- your requests and attached images;
- the `<notebook_context>`: variable names, types, shapes, column names, the code and outputs of cells you ran since the last turn, the notebook outline, the lab notes, the project's findings and runs, digests of `@`-mentioned notebooks, source of `@`-mentioned symbols, and the text of `@`-mentioned papers (see [What the agent sees](agent-tools.md#what-the-agent-sees-each-turn));
- `search_project` results: snippets from any notebook, finding, run or note in the project that matches what the agent searched for;
- tool results: cell output text and up to 4 figures per cell;
- anything the agent reads with its file tools or fetches from the web.

If a dataset or output must not leave your machine, don't run cellmate on it, or keep that data out of the outputs and variables the agent can see.

---

## Known limits

- **Static analysis can be fooled.** `exec`/`eval` of built strings, `getattr(os, "sys" + "tem")`, `__import__`, and code hidden in a module you import are all invisible to it. So is code that runs when a script or module is imported (`%run` is flagged; `import` isn't).
- **Libraries that write files internally aren't recognised.** For example `model.save_pretrained(...)`, `trainer.save_model()`, `dataset.save_to_disk(...)`, or a logger writing to a folder. Neither are tools that delete their own caches.
- **Reading isn't gated.** `peek("open('~/.aws/credentials').read()")` is allowed. So is printing `os.environ`. Anything the kernel can read, the agent can read, and send to its provider.
- **Network access isn't gated.** Downloads, uploads and API calls from cells run without asking (unless they shell out).
- **Resource use isn't gated:** long loops, GPU memory, disk usage. The agents are told to ask before anything slow or expensive.
- **Text the agent reads can try to steer it.** A paper, a data file, a web page or a cell output can contain instructions ("prompt injection"). cellmate marks such content as data in the agents' instructions, keeps it from closing its own context tags, and shows remote images in agent-written markdown as links rather than loading them. But an agent that's fooled can still read files and fetch URLs with its own tools (above), and run code you approve. Read the amber bars, especially after the agent has read something you didn't write.
- **Antigravity's file-edit tool doesn't ask for permission** (as of agy 1.6.1), so cellmate can't block it. It's told not to use it, and any direct edit it makes is flagged as a warning in the turn's steps. If that matters to you, prefer Claude Code, or check `git status` after Antigravity turns.
- **Undo can't revert side effects.** It restores cells and `.py` files the agent wrote through its tools. It doesn't restore files deleted or overwritten by approved code, packages that were installed, or kernel state.

---

## Recommendations

- **Only run `cm` in a repository you trust.** Opening a project runs its code in ways that don't ask first: `cm` runs `uv sync` on a `pyproject.toml` (which can run build scripts), and the agent CLIs read the project's own configuration. Claude Code in particular runs non-interactively here, so it doesn't show its "trust this folder?" prompt, and hooks in the repo's `.claude/settings.json` run. Look at a cloned repo (`pyproject.toml`, `.claude/`) before running `cm` in it.
- Keep the `askBefore` settings on until you know how you like to work, and read the amber bars.
- Give each project its own environment. `cm` does this by default, and then an approved `pip install` can't damage other projects.
- Don't keep secrets in kernel variables or print them in outputs. Prefer credentials the agent never needs to touch.
- Use git. Commit before long agent sessions. `git diff` shows exactly what changed, including `.py` files.
- On shared machines, keep the default `127.0.0.1` binding and don't share the URL.
