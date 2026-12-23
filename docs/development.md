# Development

How to build, run, test and change cellmate. Read [Architecture](architecture.md) first for how the pieces fit together.

- [Set up](#set-up)
- [Run your working copy](#run-your-working-copy)
- [The edit loop](#the-edit-loop)
- [The build output is committed](#the-build-output-is-committed)
- [Tests](#tests)
- [How to…](#how-to)
- [Debugging](#debugging)
- [Packaging and releasing](#packaging-and-releasing)
- [Conventions](#conventions)

---

## Set up

You need uv and Node.js (CI uses Node 22). `jlpm`, JupyterLab's pinned Yarn, comes with JupyterLab in the venv.

```bash
git clone https://github.com/saketatreya/cellmate && cd cellmate
uv venv && source .venv/bin/activate
uv pip install -e '.[test]'

cd labextension
jlpm install
jlpm run build:prod
cd ..

# make the dev venv's JupyterLab load the extension straight from the build output
mkdir -p .venv/share/jupyter/labextensions
ln -sfn "$PWD/src/cellmate/labextension" .venv/share/jupyter/labextensions/cellmate
```

This is the same sequence `.github/workflows/ci.yml` runs.

---

## Run your working copy

`cm` starts the server with the Python it runs under (`sys.executable -m jupyterlab`), so the dev venv's `cm` runs your editable code and the symlinked extension:

```bash
cd ~/some/test-project
~/src/cellmate/.venv/bin/cm --no-venv     # or: python -m cellmate.cli
```

- If a server for that project is already running from an installed `cm`, stop it first (`cm --stop`). Otherwise the running server is reused.
- To keep your real state apart, point `XDG_STATE_HOME` and `XDG_DATA_HOME` at scratch directories.
- To refresh the globally installed `cm` from your checkout: `uv tool install --force .`.

### Without real agents

`tests/fakes/claude` and `tests/fakes/agy` are small scripts that speak the two CLIs' protocols and call the MCP tools. Put them first on `PATH` to click through the UI without using quota:

```bash
PATH="$PWD/tests/fakes:$PATH" .venv/bin/cm --no-venv
```

They react to keywords in the request (see the scripts). For screenshots or browser tests, write a scripted fake that prints the same stream-json events.

### Running inside Claude Code

If you develop cellmate from inside a Claude Code session, the server inherits `CLAUDECODE` and `CLAUDE_CODE_*` variables. `agents.child_env()` strips them before starting agent CLIs, so the agents don't attach to your outer session. Keep that in mind if you add a new subprocess.

---

## The edit loop

| You changed | Do |
|---|---|
| `labextension/src/*.ts` or `style/*.css` | `cd labextension && jlpm run build`, then reload the browser tab. `jlpm run watch` recompiles TypeScript to `lib/` continuously, but you still need `jupyter labextension build --development True .` (part of `jlpm run build`) to update the bundle. |
| `labextension/schema/plugin.json` | Rebuild, then reload. The copy under `src/cellmate/labextension/schemas/` is build output, so never edit it. |
| `src/cellmate/server/*.py` | `cm --stop`, then `cm`. The extension is imported when the server starts. |
| `src/cellmate/cli.py` | Nothing: it runs fresh each time. |
| `prompts.py` (system prompts, tool schemas) | Restart the server, and start a **new conversation** in the notebook: system prompts and tool lists are fixed when an agent process starts. |
| Kernel-side snippets (`VARS_CODE` and friends in `util.ts`/`agent.ts`) | Rebuild, reload, and restart the kernel if the snippet installs state (as `%autoreload` does). |

`jlpm run build` produces a development bundle with source maps. `jlpm run build:prod` produces the minified one that gets committed.

---

## The build output is committed

`labextension/package.json` sets `jupyterlab.outputDir` to `../src/cellmate/labextension`. The wheel ships that directory as `share/jupyter/labextensions/cellmate`, so installing cellmate needs no Node.

So, **after any change under `labextension/src`, `labextension/style` or `labextension/schema`:**

```bash
cd labextension && jlpm run build:prod
git add -A ../src/cellmate/labextension     # hashed static files: old ones disappear, new ones appear
```

Commit the regenerated `src/cellmate/labextension/` together with the source change. A stale bundle means the shipped extension doesn't match the code.

---

## Tests

```bash
pytest -v                                            # everything
pytest tests/test_server.py -v                       # one file
pytest tests/test_server.py::test_turn_round_trip -v # one test
cd labextension && jlpm test                         # Node unit tests (needs a build first)
cd labextension && node --test --test-name-pattern='slugify' test/unit.test.mjs
cd labextension && jlpm test:e2e                     # browser suites (needs a build and Chromium)
cd labextension && node --test e2e/plan.test.mjs     # one browser suite
```

The browser suites need Chromium for `playwright-core` once (`npx playwright-core install chromium`), and pandas and matplotlib in the repo's `.venv`, which their kernels use.

| File | Covers |
|---|---|
| `tests/test_server.py` | The server extension end to end: a real JupyterLab, a fake browser over the WebSocket, and the fake agents. Turns, tool calls, risk gating, sessions and resume, models and effort, Antigravity permissions, chat, rewind, modules, checkpoints. |
| `tests/test_cli.py` | `cm`: environment detection, venv creation, overlays, notebook naming and cleanup, flags, `--list`/`--search`/`--fork`. |
| `tests/test_risk.py` | The static risk checker. |
| `tests/test_outputs.py` | Output → text conversion and the context block. |
| `tests/test_doctor_export.py` | The reproducibility doctor and the Markdown/Python exporters. |
| `tests/test_catalog.py` | Parsing the CLIs' model lists and Antigravity's quota. |
| `tests/test_magics.py` | The legacy magics. |
| `tests/test_dataflow.py` | Out-of-date tracking: defs/uses, mutations, file reads, upstream propagation. |
| `tests/test_memory.py` | The run registry, findings, the digest and project search. |
| `tests/test_papers.py` | Adding PDFs, arXiv ids and downloads (against a local stand-in), page text in the context, references. |
| `tests/test_frontend.py` | Runs the Node unit tests inside pytest (skipped without `node`). |
| `labextension/test/unit.test.mjs` | Pure frontend logic (mention and slash parsing, slugify, signature extraction, output fingerprints, …), imported from the **compiled** `labextension/lib/`. |
| `labextension/e2e/*.test.mjs` | The real thing in headless Chromium: `core` (turns, reviews, delete and Undo, peek, modules, checkpoints, rewind, pins), `waiting` (approval statuses, Show, Retry), `cleanup` (`/clean`, the slash menu), `flow` (out-of-date tags), `plan` (plan cards, outcomes, `/plan`, Verify's statistics), `memory` (runs, findings, evidence flags, digest, search), `papers` (PDF drop, page mentions, `/paper` with arXiv, references). |

Things to know:

- **Node tests read `lib/`**, not `src/`. Run `jlpm run build` (or `tsc`) first. `tests/test_frontend.py` runs them too, so a stale `lib/` also fails pytest. Node can't follow the extensionless imports between `lib/` files, so only modules without local imports (`util`, `catalog`, `diff`, `mentions`, …) can be unit-tested: keep pure helpers in those.
- **The browser harness** (`labextension/e2e/harness.mjs`): `start({scenario, notebook, files, env})` creates a tmp project whose `.venv` links to the repo's, isolates `XDG_*` and the Jupyter config, settings and workspace dirs, hides any real `claude`/`agy` from `PATH`, and runs `cm <notebook> --no-open`. Then it opens the notebook in Chromium. The fake `e2e/fakes/claude` speaks just enough of `stream-json` and MCP: on each turn it calls `handle(t)` in the scenario (`e2e/scenarios/*.py`), where `t.prompt`, `t.request`, `t.tool(name, **args)`, `t.text()` and `t.cells()` script the agent, and it logs turns and tool calls for the test to read (`h.turns()`, `h.toolCalls()`, `h.callsSince(re)`). `CELLMATE_E2E_KEEP=1` keeps the tmp dir; `CELLMATE_E2E_SHOTS=<dir>` writes the screenshots `h.shot(name)` takes.
- **The `server` fixture** points `XDG_*` at tmp dirs, puts `tests/fakes/` first on `PATH`, and starts a real server with `cli._start_server`. The test then plays the browser: it connects to `/cellmate/ws`, sends `attach` and `prompt`, and answers each `tool` message with a `tool_result`, as `agent.ts` would. `run_turn()` in that file is the helper to copy.
- **The fakes are part of the contract.** If an adapter starts relying on a new CLI flag, stream event or JSON-RPC method, implement it in `tests/fakes/claude` or `tests/fakes/agy`, or the server tests can't exercise it.
- **`cm`'s first-run `.venv` creation is stubbed out** in the `cli` fixture, unless a test is marked `@pytest.mark.auto_venv`. Pytest's tmp dir is often on a different filesystem from uv's cache, where each real venv costs about 150 MB. Old runs live under `/tmp/pytest-of-$USER/`; clear them if `/tmp` fills up.
- **CI** (`.github/workflows/ci.yml`) runs on Ubuntu with Python 3.12 and Node 22: `jlpm install --immutable`, `build:prod`, `jlpm test`, `pytest -v` (with poppler installed, for the PDF text checks), the browser suites, and `uv build`. Screenshots from failed browser runs are uploaded as an artifact.

---

## How to…

### Add an agent tool

A tool touches four places, plus the fakes and the docs:

1. **Schema:** add it to `TOOLS` in `src/cellmate/server/prompts.py` (`name`, `description`, `inputSchema`). `TOOL_NAMES` comes from it, and so does Claude's `--allowedTools` (`mcp__notebook__<name>`). Mention it in `SYSTEM` if the agent needs guidance on when to use it. For Research Chat, add it to `CHAT_TOOLS` only if it is strictly read-only.
2. **Validation and gating:** `NotebookSession.call_tool` in `hub.py`. Check argument types, run `risk.check` if it executes code, or handle it entirely on the server (like `log_finding`, `log_run`, `search_project` and the module tools). A server-side tool that needs something from the page can ask with `await self._ask_window(name, args)`, handled like any tool in `runTool`.
3. **Execution in the browser:** a branch in `ToolRunner.runTool` (`labextension/src/tools.ts`) that does the work and returns an `IToolResult` (`status` plus whatever the formatter needs). Record anything Undo must reverse on the `Turn`.
4. **Result formatting:** `NotebookSession._to_mcp`, which turns the browser's result into MCP content (text, plus images).
5. **Tests:** teach a fake agent to call it, and add a `test_server.py` test that answers the `tool` message. For anything with UI, add a browser suite: a scenario in `labextension/e2e/scenarios/` that calls the tool, and a `*.test.mjs` that drives it.
6. **Docs:** [Agent tools & context](agent-tools.md), and [Security](security.md) if it changes what's gated.

### Add a slash command

1. Add an entry to `SLASH_COMMANDS` in `labextension/src/mentions.ts` (`name`, `args`, `summary`, and `immediate: true` only if it takes no arguments and should run as soon as it's picked from the menu; a command with arguments is put in the line for the user to finish).
2. Handle it in `agent.ts`: in `handleImmediateSlash` for direct actions, or in `expandSlashPrompt` to turn it into a prompt (optionally with `agentOverride`/`verify` options).
3. Add a parsing assertion to `labextension/test/unit.test.mjs`.
4. Document it in the slash table in `docs/usage.md` (and the prompt text in `docs/agent-tools.md`).

### Add a setting

1. Add it to `labextension/schema/plugin.json` (with `title`, `type`, `default`; `additionalProperties` is `false`, so unknown keys are rejected).
2. Add it to `ISettings` and `DEFAULT_SETTINGS` in `agent.ts`, and read it with `this.settings()`.
3. Rebuild with `build:prod` and commit the regenerated `src/cellmate/labextension/schemas/…`.
4. Document it in [Configuration](configuration.md#settings) and the settings block in `docs/usage.md`.

### Add a WebSocket message

1. **Browser → server:** add a branch to `Hub.dispatch` (`hub.py`). Use `s` (the notebook's session) for `nb`-scoped messages, or `w.send` to reply to just that window.
2. **Server → browser:** `NotebookSession.send` (adds `nb`), `ChatSession.send` (adds `chat`) or `Hub.broadcast` (all windows). On the browser, handle it in `NotebookAgent.onMessage`, or in `Connection.onGlobal` for global messages.
3. Add it to the protocol tables in [Architecture](architecture.md#the-websocket-protocol).

### Support a new agent CLI

Write an adapter in `server/agents/` that keeps one process per conversation, implements `turn()`/`stop()`/`close()`/`alive()`/`session_id`, emits the [common events](architecture.md#agent-adapters), and passes the MCP URL privately. Then:

- register it in `NotebookSession.agent`, `ChatSession.agent` and `Hub.agents_info`;
- add a model-list source in `catalog.py`;
- add a fake to `tests/fakes/`;
- the frontend lists whatever `agents_info()` reports.

---

## Debugging

- **Server:** `cm --logs`, or `tail -f ~/.local/state/cellmate/logs/<slug>.log`. cellmate logs to the `cellmate` logger, and tasks that raise are logged with tracebacks (`cellmate: …`).
- **Browser:** the devtools console. Tool failures are logged as `cellmate tool`. In the Network tab, watch `/cellmate/ws` frames to see the protocol live.
- **An agent CLI:** run the same command by hand. The exact `claude` command line is in `ClaudeCode._spawn`. Each adapter keeps the last 30 stderr lines, and they're included in error messages when the process dies.
- **The MCP endpoint:** while a turn is live you can `curl -X POST` JSON-RPC to `http://127.0.0.1:<port>/cellmate/mcp/<token>` from the same machine. The token is in the temp `mcp.json` file of a running Claude process.

---

## Packaging and releasing

- The version is `project.version` in `pyproject.toml`.
- `uv build` produces the sdist and wheel. The wheel includes `src/cellmate/labextension` (as `share/jupyter/labextensions/cellmate`), the server-extension config and the JupyterLab overrides as shared data. The sdist excludes `labextension/node_modules` and `labextension/lib`.
- Before tagging: `jlpm run build:prod`, commit the build output, then run `pytest`, check `uv build`, and do a manual smoke test with `uv tool install --force .`.

---

## Conventions

- There's no linter or formatter configured. Match the surrounding style. Python uses `from __future__ import annotations` and type hints where they help. TypeScript is strict (see `tsconfig.json`).
- Keep `.ipynb` files portable: cellmate state goes under the `cellmate` metadata key, and bulky or private state goes under `$XDG_STATE_HOME`, never into the project.
- Anything that executes agent code must go through `risk.check` and the approval path. Anything that writes files from the server must validate paths with `modules.safe_module_path` (or an equivalent check that the path stays inside the root).
- `docs/demo.gif` is recorded by `cd labextension && node e2e/demo.mjs` (needs ffmpeg). Re-record it when the ask line or turn UI changes.
- Update the docs in `docs/` and the README in the same change as the behaviour.
