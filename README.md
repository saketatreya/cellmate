# claude-cell

Pair-programming agents inside Jupyter cells. Type a request in a `%%claude`
or `%%agy` cell; the agent writes Python, runs it in your live kernel (your
variables, your imports), and the code and its output appear under the cell
as it runs.

```
cnb                 # in any project: new notebook wired to the project's Python, opened in JupyterLab
cnb eda --code      # eda.ipynb, opened in VS Code
cnb --list / --prune
```

| magic | runs on |
|---|---|
| `%%claude` | Claude Code CLI (your Claude subscription) |
| `%%agy` | Antigravity CLI over ACP (your Antigravity subscription) |
| `%%claude -b api` | Anthropic API (API credits; needs `anthropic` in the kernel env) |

Options go before the request: `-c` copy the code it ran into a new cell,
`-m MODEL`, `-e EFFORT` (claude), `--ask` confirm each run.
`%claude_reset [claude|agy|api]`, `%claude_code`.

How it works: the kernel serves one MCP tool, `run_python`, on a random
localhost port with a random token (`src/claude_cell/bridge.py`). Claude Code
gets it via `--mcp-config` with every built-in tool disabled; agy gets it in
ACP `session/new`, and the magic approves only that tool. Tool calls are
executed on the kernel's main thread; output is shown live and also returned
to the agent (text, tracebacks, up to 4 figures as images).

`cnb` kernels: one per project (`~/.local/share/jupyter/kernels/cnb-*`), using
the project's own Python (active venv, `.venv/`, or active conda env; else this
repo's env). `claude_cell` comes in via `PYTHONPATH`, so nothing is installed
into project envs; if a project env lacks ipykernel, cnb builds an overlay venv
in `~/.local/share/claude-cell/overlays/` that sees the project's packages.
