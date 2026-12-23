# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

cellmate is a JupyterLab 4 research notebook with Claude Code (`claude`) and Antigravity (`agy`) agents built in. It has three parts: a Python `jupyter_server` extension (`src/cellmate/server/`), a prebuilt TypeScript lab extension (`labextension/`), and the `cm` launcher CLI (`src/cellmate/cli.py`). The agents run on the user's own CLI subscriptions, not API keys.

## Commands

```bash
# one-time dev setup (mirrors .github/workflows/ci.yml)
uv venv && source .venv/bin/activate && uv pip install -e '.[test]'
cd labextension && jlpm install && jlpm run build:prod && cd ..
mkdir -p .venv/share/jupyter/labextensions
ln -sfn "$PWD/src/cellmate/labextension" .venv/share/jupyter/labextensions/cellmate

# frontend
cd labextension && jlpm run build        # dev build (source maps)
cd labextension && jlpm run build:prod   # what gets committed and shipped
cd labextension && jlpm test             # node --test test/unit.test.mjs
cd labextension && jlpm test:e2e         # browser suites in e2e/ (needs Chromium: npx playwright-core install chromium)
cd labextension && node --test e2e/memory.test.mjs   # one browser suite

# python tests
pytest -v
pytest tests/test_server.py::test_turn_round_trip -v
cd labextension && node --test --test-name-pattern='slugify' test/unit.test.mjs

# packaging, and refreshing the installed `cm` after changes
uv build
uv tool install --force .
```

- The Node unit tests import from the compiled `labextension/lib/`, not `src/`. Run `tsc` (via `jlpm run build`) before `jlpm test`. `tests/test_frontend.py` runs the same suite inside pytest (it is skipped when there is no `node`), so a stale `lib/` makes pytest fail too. Node can't resolve the extensionless sibling imports in `lib/`, so only modules with no local imports (`util`, `catalog`, `diff`, `mentions`, ...) are unit-testable; keep pure helpers there.
- The browser suites load the dev build in `src/cellmate/labextension/` (whatever `jlpm run build` last wrote), so rebuild before running them.
- There is no linter or formatter configured.

## Build output is committed

`labextension/package.json` sets `outputDir` to `../src/cellmate/labextension`. The wheel ships that directory as shared data, so installing needs no Node. After any change under `labextension/src` or `labextension/schema`, run `jlpm run build:prod` and commit the regenerated `src/cellmate/labextension/` (static files have hashed names, so old ones get deleted and new ones added). Edit `labextension/schema/plugin.json` (the settings schema). The copy under `src/cellmate/labextension/schemas/` is build output.

## Architecture

### A turn, end to end

1. The browser keeps one WebSocket per JupyterLab window at `/cellmate/ws` (`handlers.WindowSocket`). Every message is JSON with a `type` and is routed by `Hub.dispatch` in `server/hub.py`. Messages about a notebook carry `nb`, the notebook's id.
2. Each open notebook has a `NotebookSession`. A `{"type":"prompt"}` message calls `run_turn`, which builds a `<notebook_context>` block (`outputs.context_block`), adds images and verify/target notes, and calls `agent.turn(...)`.
3. Agent adapters in `server/agents/` keep one CLI process per notebook conversation:
   - `claude_code.py`: a persistent `claude -p` process in `stream-json` mode.
   - `agy.py`: `agy acp`, spoken over JSON-RPC.

   Both turn their CLI's output into the common event set documented in `agents/__init__.py` (`text`, `thought`, `break`, `activity`, `session`, `usage`, `notice`). `NotebookSession._on_event` forwards those events to the window.
4. The agents act on the notebook only through an MCP server that the Jupyter server hosts at `/cellmate/mcp/<token>` (`server/mcp.py`). The token is per session, and requests must come from localhost. Claude gets the URL through a 0600 temp config file (never argv); agy gets it over a pipe.
5. `NotebookSession.call_tool` validates the arguments, runs `risk.check` on code, and sends `{"type":"tool", call, name, args, risk}` to the window. Then it awaits a Future.
6. The frontend (`NotebookAgent.runTool` in `labextension/src/agent.ts`) runs the tool against the live notebook and kernel: it inserts or edits cells, shows diffs and approval bars, and runs code. It replies with `{"type":"tool_result", call, status, ...}`.
7. `tool_result` resolves the Future, and `_to_mcp` formats the result (text plus PNG images) for the agent.

Some tools never reach the browser for execution: `log_finding`, `log_run`, `search_project` (`server/memory.py`) and `write_module`/`edit_module` (`server/modules.py`). A server-side tool that still needs something from the browser makes a round trip with a pseudo-tool through `NotebookSession._ask_window`: `approve_module` (review an edit to an existing `.py` file) and `finding_evidence` (fingerprint the outputs of the cells a finding cites).

### Adding or changing an agent tool

A tool touches four places:
- **Schema**: `server/prompts.py` `TOOLS`. `TOOL_NAMES` comes from it, and Claude's `--allowedTools` is built from it as `mcp__notebook__<name>`.
- **Validation and risk gating**: `NotebookSession.call_tool` in `hub.py`.
- **Result formatting**: `NotebookSession._to_mcp`.
- **Execution in the browser**: `runTool` in `tools.ts`.

The system prompts (`SYSTEM`, `CLAUDE_EXTRA`, `AGY_EXTRA`, `CHAT_SYSTEM`) are also in `prompts.py`.

### Frontend layout

`index.ts` is the plugin: it creates one `Connection`, the Research Drawer (`drawer.ts`) and Research Chat (`chat.ts`), and a `NotebookAgent` (`agent.ts`) per notebook panel. `NotebookAgent` owns the turn loop, the ask lines and the queue; feature groups are separate classes that get the agent in their constructor and reach shared state through it: `ToolRunner` (`tools.ts`), `Timeline` (turn grouping, collapse, rewind), `Snapshots` (checkpoints, undo), `PyModules`, `KernelState`, `Pinboard`, `Decorations` (request and output chrome), `Dataflow` (`flow.ts`, staleness) and `ProjectMemory` (`memory.ts`, runs and findings). Shared types and settings are in `turn.ts`.

### Research features on the server

- `dataflow.py`: per-notebook staleness. The frontend reports each executed cell's source; `Tracker.stale` flags cells whose upstream names were redefined by a cell above, whose read files changed on disk, or that read from a stale cell. It reuses the doctor's scope analysis.
- `memory.py`: the project's experiment memory in `.cellmate/runs.jsonl` and `.cellmate/findings.jsonl`. Findings carry evidence (cell id plus an output fingerprint from `util.outputHash`); the frontend flags them `changed`/`gone` when that cell's output changes. `digest()` goes into the first turn's context as `<project_memory>`; `search()` covers findings, runs, notes and every notebook's cells and outputs.
- `papers.py`: PDFs under `papers/`, indexed in `.cellmate/papers.json`, fetched from arXiv (`CELLMATE_ARXIV_URL`/`CELLMATE_ARXIV_API` override the endpoints for tests) or uploaded from the ask line. `@papers/x.pdf#p5` mentions add a `<paper>` block with the page text (via `pdftotext` or `pypdf`, when present). Exported reports get a References section.
- Plans: `propose_plan`/`resolve_prediction` run in the browser (an approval like an edit review); the approved plan and its verdict live in the request cell's metadata (`meta.plan`). `PLAN_NOTE`/`NO_PLAN_NOTE` in `prompts.py` follow the `planFirst` setting or `/plan`.

### Research Chat

`ChatSession` (`hub.py`, frontend in `chat.ts`) is a side-panel conversation that never adds cells. It sees only `CHAT_TOOLS` (`peek`, `read_notebook`, `search_project`). `search_project` runs on the server; the other two are forwarded through the active notebook's window with `chat_ro: true`, and the frontend handles them in `runReadOnlyChatTool`.

### Risk model

`server/risk.py` statically analyzes code with the AST plus shell parsing, and returns risk categories and the files the code would create. The server attaches the risks to each `tool` message. The frontend decides whether to pause for Run/Skip, based on the user's `askBefore.*` settings. `peek` is refused on the server when it finds any risk or file write. `created_files` tracks files the agent created itself, so overwriting those does not count as a risk. Claude Code gets only the read-only built-in tools (`READONLY_TOOLS` in `claude_code.py`) plus the notebook MCP tools.

### Where state lives

- **In the `.ipynb`**: cell and notebook metadata under the `cellmate` key (`KEY`, `meta`/`setMeta` in `labextension/src/util.ts`), holding agent session ids, turn grouping, request cells, and telemetry. The kernelspec stays stock `python3` so notebooks remain portable.
- **`$XDG_STATE_HOME/cellmate/`**: the server registry (`servers/<slug>.json`), logs (`logs/<slug>.log`), and the created/opening lists used for auto-cleanup of untouched dated notebooks. Per-project chat tabs and checkpoints live under `projects/<slug>/` (`server/state.py`), kept out of the git tree on purpose.
- **`$XDG_DATA_HOME/cellmate/projects/<slug>/`**: the per-project kernelspec and the optional ipykernel overlay venv. This directory is added to `JUPYTER_PATH` when the server starts.
- **Lab notes**: `RESEARCH.md` or `.cellmate/notes.md` in the project.
- **Project memory and papers**, plain files in the project tree that can be committed with it: `.cellmate/runs.jsonl`, `.cellmate/findings.jsonl`, `.cellmate/papers.json` and the PDFs in `papers/`.

### `cm` CLI and the server lifecycle

`cli.py` finds the project root (git root, or cwd), resolves the kernel's Python (`--python` > `$VIRTUAL_ENV` > `.venv`/`venv`/`env` > `$CONDA_PREFIX`, with an overlay venv when `ipykernel` is missing), and starts one background `python -m jupyterlab` per project. That server has `CELLMATE_ROOT` set, a random token, and a 1h idle shutdown. Later `cm` runs reuse it from the registry and open notebooks in the existing window through `POST /cellmate/open`. The server extension is enabled by `jupyter-config/server-config/cellmate.json`, which is installed as shared data.

### Legacy

`src/cellmate/magics.py` and `bridge.py` implement the old `%load_ext cellmate` `%%claude`/`%%agy` magics for terminal IPython and VS Code. They are separate from the server/extension path.

## Testing approach

- `tests/test_server.py` runs end to end with no real agents. The `server` fixture points `XDG_*` at tmp dirs, puts `tests/fakes/` (fake `claude` and `agy` scripts) first on `PATH`, and starts a real JupyterLab via `cli._start_server`. The test then plays the browser over the WebSocket and answers `tool` messages itself. Any new CLI flag, stream event, or JSON-RPC method that an adapter relies on must also be implemented in `tests/fakes/claude` or `tests/fakes/agy`.
- `labextension/e2e/` drives a real JupyterLab in headless Chromium (`playwright-core`). `harness.mjs` `start({scenario, notebook, files, env})` makes a tmp project (its `.venv` is a symlink to the repo's, so the kernel needs pandas and matplotlib there), isolates XDG and Jupyter config, hides any real `claude`/`agy` from `PATH`, and runs `cm`. The fake `e2e/fakes/claude` loads the Python scenario in `e2e/scenarios/` and calls its `handle(t)` for each turn; `t.tool(...)` makes real MCP calls, and everything is logged for the test to read (`h.turns()`, `h.callsSince()`). `CELLMATE_E2E_KEEP=1` keeps the tmp dir, `CELLMATE_E2E_SHOTS=<dir>` saves `h.shot()` screenshots.
- In `tests/test_cli.py`, the `cli` fixture stubs out `cm`'s first-run `.venv` creation unless a test is marked `@pytest.mark.auto_venv`. Pytest's tmp dir is often on a different filesystem from uv's cache, where each real venv costs ~150 MB, and `/tmp` here is a small tmpfs.
- `agents.child_env()` strips the `CLAUDECODE`/`CLAUDE_CODE_*` session variables. This matters when a cellmate server is started from inside a Claude Code session, as during development here.
