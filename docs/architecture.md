# Architecture

How cellmate is put together, for contributors and the curious. For building and testing, see [Development](development.md).

- [Components](#components)
- [Repository layout](#repository-layout)
- [A turn, end to end](#a-turn-end-to-end)
- [The WebSocket protocol](#the-websocket-protocol)
- [The MCP endpoint](#the-mcp-endpoint)
- [Agent adapters](#agent-adapters)
- [The browser side](#the-browser-side)
- [Undo, checkpoints and rewinding](#undo-checkpoints-and-rewinding)
- [Research Chat](#research-chat)
- [Project modules](#project-modules)
- [Background tasks](#background-tasks)
- [State and persistence](#state-and-persistence)
- [The launcher and the server lifecycle](#the-launcher-and-the-server-lifecycle)
- [Legacy magics](#legacy-magics)

---

## Components

```mermaid
flowchart LR
    subgraph Browser["Browser: JupyterLab 4"]
        EXT["cellmate lab extension<br/>(labextension/src)"]
        NB["Notebook model (Yjs)"]
    end
    subgraph Server["jupyter_server: one per project"]
        HUB["Hub<br/>(server/hub.py)"]
        MCP["MCP endpoint<br/>/cellmate/mcp/TOKEN"]
        KM["Kernel manager"]
    end
    K[("Project kernel<br/>(project's Python)")]
    C["claude -p<br/>(stream-json)"]
    A["agy acp<br/>(JSON-RPC)"]
    CM["cm launcher<br/>(cli.py)"]

    EXT <-->|"WebSocket /cellmate/ws"| HUB
    EXT <-->|"edits cells"| NB
    EXT <-->|"Jupyter kernel protocol"| KM --- K
    HUB <-->|"stdin/stdout"| C
    HUB <-->|"stdin/stdout"| A
    C -->|"tool calls (HTTP)"| MCP
    A -->|"tool calls (HTTP)"| MCP
    MCP --> HUB
    CM -->|"starts, reuses, POST /cellmate/open"| Server
```

There are three parts:

1. **`cm`** (`src/cellmate/cli.py`) finds the project, prepares the kernel's environment and kernelspec, starts or reuses a background JupyterLab for the project, and opens notebooks in it.
2. **The server extension** (`src/cellmate/server/`) is loaded into that JupyterLab. It runs the agent CLIs, hosts the MCP server they call for notebook tools, and talks to each browser window over one WebSocket.
3. **The lab extension** (`labextension/`, shipped prebuilt in `src/cellmate/labextension/`) draws everything in the notebook. It also **executes the tools**: it inserts and edits cells in the live notebook model and runs code in the kernel through JupyterLab's own session.

The key design decision is that **tools run in the browser**. When an agent calls `run_cell`, the server forwards the call to the window showing that notebook. The window inserts a real cell and executes it through JupyterLab, which renders the output, and replies with the result. Because the notebook model is the single source of truth, agent cells are indistinguishable from yours, real-time collaboration keeps working, and undo and approvals can be shown right in the cells.

---

## Repository layout

```text
src/cellmate/
  cli.py                 cm: environment, kernelspec, server lifecycle, terminal commands
  server/
    __init__.py          registers the handlers (/cellmate/ws, /cellmate/open, /cellmate/mcp/<token>)
    handlers.py          WindowSocket (one per JupyterLab window), OpenHandler
    hub.py               Hub (windows, routing), NotebookSession, ChatSession
    mcp.py               MCP over streamable HTTP (plain JSON responses)
    prompts.py           system prompts and the tool schemas (TOOLS, CHAT_TOOLS)
    agents/
      __init__.py        the common event set, child_env()
      claude_code.py     persistent `claude -p` adapter
      agy.py             `agy acp` adapter
    catalog.py           model lists from the CLIs, cached; Antigravity quota
    outputs.py           cell outputs → text for agents; <notebook_context>
    risk.py              static risk checker
    doctor.py            reproducibility audit
    dataflow.py          out-of-date tracking: names each cell defines/uses, files it reads
    memory.py            run registry, findings with evidence, the project digest, project search
    papers.py            papers/: arXiv fetch, PDF upload, page text for @mentions, references
    export.py            Markdown/Python export, chat → notebook
    modules.py           .py symbol index, @file.py:Symbol, Extract to .py, path safety
    state.py             chats and checkpoints under $XDG_STATE_HOME
  labextension/          BUILD OUTPUT of labextension/ (committed; shipped in the wheel)
  magics.py, bridge.py   legacy %%claude / %%agy magics
labextension/
  src/index.ts           plugin activation, commands, status bar, global shortcuts
  src/agent.ts           NotebookAgent: turns, the ask lines and queue, context gathering
  src/turn.ts            Turn, settings and shared types
  src/tools.ts           ToolRunner: runs each agent tool against the notebook and kernel
  src/timeline.ts        turn grouping, collapse, rewind, request-cell bookkeeping
  src/snapshots.ts       checkpoints and undo
  src/decorations.ts     request footers, beads, output actions, helper bars
  src/flow.ts            out-of-date tags (talks to server/dataflow.py)
  src/memory.ts          ProjectMemory: evidence checks; the Drawer's Findings and Runs views
  src/plan.ts            plan cards and the plan line on requests
  src/pymodules.ts, kernelstate.ts, pinboard.ts   modules and module cards, kernel/variables, pins
  src/askline.ts         the ask line (input, queue, images, PDFs, mentions)
  src/chat.ts            Research Chat panel
  src/drawer.ts          Research Drawer (Notebook / Inspect / Project tabs)
  src/connection.ts      the WebSocket client (reconnects, routes by nb/chat)
  src/mentions.ts        @-mention and /slash parsing and filtering
  src/mergediff.ts, diff.ts   in-editor unified merge diffs
  src/inspector.ts, comparator.ts, selection.ts, usage.ts, modelmenu.ts, extract.ts, catalog.ts, util.ts
  schema/plugin.json     settings schema and default shortcuts
  style/base.css
  test/unit.test.mjs     Node tests against the compiled lib/
  e2e/                   browser suites: harness.mjs, a scripted fake claude, scenarios/*.py
jupyter-config/          server-extension enablement and JupyterLab overrides (shipped as data files)
tests/                   pytest suite, with fake `claude` and `agy` in tests/fakes/
```

---

## A turn, end to end

```mermaid
sequenceDiagram
    participant U as You
    participant B as Browser (agent.ts)
    participant H as Hub (hub.py)
    participant A as Agent CLI
    participant M as MCP endpoint
    participant K as Kernel

    U->>B: type a request, Enter
    B->>K: variables snippet (silent, no history)
    B->>H: {type: prompt, nb, turn, text, context, images, agent, model, effort}
    H->>H: context_block() builds notebook_context, prepends it to the text
    H->>A: user message (stream-json / session/prompt)
    A-->>H: text / thinking deltas
    H-->>B: text and thought events (note cells, status line)
    A->>M: tools/call run_cell {code}
    M->>H: NotebookSession.call_tool()
    H->>H: validate, risk.check()
    H-->>B: {type: tool, call, name, args, risk}
    B->>B: insert cell, approval bar if risky
    B->>K: execute
    K-->>B: outputs
    B->>H: {type: tool_result, call, status, outputs, cell_id}
    H->>H: _to_mcp(): text + PNGs
    M-->>A: tool result
    A-->>H: result
    H-->>B: {type: done, turn, status, model_label, elapsed}
    B->>B: record turn metadata on the request cell
```

Step by step:

1. **The browser builds context** (`NotebookAgent.gatherContext`). It gets the kernel's variables by running `VARS_CODE` silently, when the kernel is idle. It adds stale cells, cells you ran since the last turn, attached cells, an outline of every cell, and flags (`restarted`, `rewound`, `cleaned`, `forked_from`).
2. **`prompt`** goes over the WebSocket. `Hub.dispatch` routes it to the notebook's `NotebookSession.run_turn`. Only one turn per session runs at a time; the browser queues the rest.
3. **`run_turn`** gets or starts the agent (one adapter per agent per session). It calls `outputs.context_block()`, which adds the server-side parts: lab notes (head and tail when long), the project memory digest and the outline on the first turn, out-of-date cells, `@notebook` digests, `@file.py:Symbol` sources, `<paper>` blocks for `@papers/x.pdf` mentions, and the rewound/cleaned/restarted notes. It appends `TARGET_NOTE`, `VERIFY_NOTE`, `CLEAN_NOTE`, and `PLAN_NOTE` or `NO_PLAN_NOTE` where needed, keeps up to 6 allowed images, and calls `agent.turn(text, model, effort, images, emit)`.
4. **The adapter** writes the message to the CLI and converts the CLI's output into the [common event set](#agent-adapters). `_on_event` forwards each event to the window, tagged with `turn`, `agent` and `nb`. The browser turns `text` into note cells, `break` (a tool call is starting) ends the current note, `thought` feeds the status line and **N steps**, and `activity` adds a step.
5. **Tool calls** arrive at the MCP endpoint as `tools/call`, with the session's token in the URL. `NotebookSession.call_tool`:
   - validates the arguments;
   - runs `risk.check` for code tools, and refuses `peek` if it finds anything;
   - creates a Future, sends `{type: tool, call, name, args, risk}` to the window, and awaits the reply.

   `log_finding`, `log_run`, `search_project` and the module tools are handled on the server instead. When one of them needs the browser, it makes a pseudo-tool round trip with `_ask_window`: `approve_module` to review an edit to an existing `.py` file, `finding_evidence` to fingerprint the outputs of a finding's cells.
6. **The browser** runs the tool in `NotebookAgent.runTool` and records what it did on the turn (created cells, original sources, deleted snapshots, moves, module edits). It replies with `{type: tool_result, call, status, …}`, where status is `ok`, `error`, `interrupted`, `declined`, `missing` or `failed`.
7. **`_to_mcp`** formats the result for the agent: a text block, plus image blocks for up to 4 PNG figures. `isError` is set for errors and interrupts.
8. **`done`** carries the final status, the model label and the elapsed time. The browser writes the turn's record into the request cell's metadata (see [Notebook format](notebook-format.md#cell-metadata)) and starts the next queued request if the status was `ok`.

**Stopping:**

- The browser sends `stop`, and the session calls `agent.stop()`: an `interrupt` control request for Claude, `session/cancel` for Antigravity, with a kill if the turn hasn't ended 10 or 15 seconds later.
- Pending tool Futures resolve with "Not run: the researcher stopped this turn."
- When a window closes or reloads, its sessions **detach**: the running turn is stopped (the agent's tools run in the page, so a turn can't continue without it), and the agents are closed after `DETACHED_GRACE` (600 s) unless the window comes back and re-attaches.

---

## The WebSocket protocol

One WebSocket per JupyterLab window, at `/cellmate/ws`, authenticated like any Jupyter endpoint (it needs `execute` on `kernels`). Every frame is one JSON object with a `type`. Messages about a notebook carry `nb`, a per-panel id the browser generates. Chat messages carry `chat`, the tab id. Handlers run as independent tasks, so a long `prompt` doesn't block `tool_result`.

### Browser → server

| `type` | Fields | Effect |
|---|---|---|
| `attach` | `nb, path, sessions` | Create or re-attach the notebook's session. If saved session ids are already in use by another open notebook, they're dropped and a `notice` is sent. |
| `detach` | `nb` | Close the session (panel closed). |
| `path` | `nb, path` | The notebook was renamed. |
| `prompt` | `nb, turn, text, agent, model?, effort?, images?, context, target?, verify?, cleanup?` | Run a turn. `cleanup` adds the clean-up instructions. |
| `stop` | `nb, turn` | Stop it. |
| `reset` | `nb, agent?` | Close the agent(s) and forget their session ids. With no `agent`, both are reset and the agent's created-files list is cleared too. A `prompt` that arrives meanwhile waits for it to finish. |
| `tool_result` | `nb, call, status, …` | Answer to a `tool` message. |
| `warm` | `nb, agent` | Start an agent early (Antigravity takes a few seconds, and its model list comes with the session). |
| `files` | | List project files for `@` mentions (`git ls-files`, else a directory walk). |
| `modules` | | Re-index project `.py` modules. |
| `cell_imports` | `nb, cells` | Which local modules each cell imports (for stale-cell warnings). |
| `extract_module` | `nb, cells, target_ids, dest_path?, generate_test?` | Extract to .py. |
| `module_revert` | `nb?, edits` | Revert `.py` edits (Undo, rewind). |
| `notebooks` | | List project notebooks. |
| `notes_get`, `notes_save` | `text` | Read or write the lab notes. |
| `audit` | `nb, cells, kernel_vars, stale_ids` | Run the doctor. |
| `flow` | `nb, cells, ran?, reset?` | Record a cell that ran (`ran: {id, source}`), forget everything after a kernel restart (`reset`), and get the out-of-date cells back. |
| `memory_get` | | Send this window the runs and findings. |
| `run_delete`, `finding_delete` | `id` | Delete a run or a finding. |
| `finding_status` | `id, status` | Mark a finding's evidence `current`, `changed` or `gone`. |
| `papers_get` | | Send this window the papers list. |
| `paper_upload` | `req, name, data` | Save a dropped PDF (base64) under `papers/`. |
| `paper_arxiv` | `req, text` | Download the arXiv paper named in `text`. |
| `export` | `nb, format, notebook?` | Export to `.md` or `.py`. |
| `fork` | `nb, notebook?, cell_id?, name?` | Fork. |
| `checkpoint_list`, `checkpoint_save`, `checkpoint_restore`, `checkpoint_fork`, `checkpoint_delete` | `nb, notebook?, label?, kind?, id?, current_notebook?, name?` | Checkpoints. |
| `usage_refresh` | | Refresh hardware and Antigravity quota. |
| `chat_attach`, `chat_prompt`, `chat_stop`, `chat_reset`, `chat_rewind`, `chat_warm`, `chat_new`, `chat_select`, `chat_rename`, `chat_close`, `chat_promote` | `chat, nb?, …` | Research Chat. |
| `focus` | | This window was focused (`cm` opens notebooks in the most recently focused window). |
| `opened` | `req, opened` | Reply to `open`. |

### Server → browser

Global:

| `type` | Contents |
|---|---|
| `hello` | `root, agents, usage, notes, notebooks, hardware, chat_tabs, modules, default_pkg`, sent on connect |
| `agents` | Agents with availability and model lists (when a CLI reports a changed list) |
| `usage` | Claude rate limits (`five_hour`, `seven_day`, `resets_at`), Antigravity quota groups, or per-notebook context size |
| `hardware` | RAM and GPUs (`nvidia-smi`) |
| `notes`, `notebooks`, `files`, `modules`, `module_changed` | Project index updates |
| `memory` | `runs, findings`, after any change (broadcast) |
| `papers` | `papers`, after any change (broadcast) |
| `paper_added`, `paper_error` | `req, …`: the reply to `paper_upload` / `paper_arxiv` |
| `open` | `path, req`: open this notebook if your tab is visible |
| `chat_tabs` | `active, tabs` |

Per notebook (with `nb`):

| `type` | Contents |
|---|---|
| `text`, `thought`, `break`, `activity` | Agent events, with `turn, agent` |
| `tool` | `turn, call, name, args, risk, chat_ro?` |
| `done` | `turn, agent, status, error?, model?, model_label?, elapsed` |
| `session` | `agent, id`: save or clear the conversation id in the notebook |
| `notice` | A message to show |
| `module_event` | A `.py` write by the agent, for the module card |
| `checkpoints`, `checkpoint_data` | The timeline, or a checkpoint to restore |
| `audit_result`, `exported`, `forked`, `cell_imports_result`, `module_extracted`, `modules_reverted`, `flow` | Replies (`flow` carries `stale: {cell id: {kind, names, by, files?}}`) |

Per chat (with `chat`): `chat_history`, `chat_text`, `chat_thought`, `chat_activity`, `chat_done`, `chat_notice`, `chat_rewound_edit`, `chat_promoted`.

When the socket closes, the client delivers a synthetic `{type: "disconnected"}` to every handler, which fails any running turn. It then reconnects with exponential backoff: 0.5 s, doubling, capped at 10 s. Notebooks re-attach on `hello`.

---

## The MCP endpoint

`server/mcp.py` implements just enough of MCP's streamable HTTP transport for the two CLIs: plain JSON responses, no server-initiated stream.

- `POST /cellmate/mcp/<token>`: JSON-RPC requests or batches. Supported methods are `initialize` (returns server name `notebook` and the protocol version the client asked for, and sets `Mcp-Session-Id`), `ping`, `tools/list` and `tools/call`. Notifications get `202`. Unknown methods get `-32601`.
- `GET` returns `405`. `DELETE` returns `200` if the token is live.
- Requests must come from `127.0.0.1` or `::1`, and the token must belong to a live `NotebookSession` or `ChatSession` (`Hub.by_token`). XSRF checks are skipped, since this isn't a browser endpoint.
- `tools/list` returns `TOOLS` for notebook sessions and `CHAT_TOOLS` for chat sessions.

Claude gets the URL through `--mcp-config <tmpdir>/mcp.json` (mode `0600`) with `--strict-mcp-config`. Antigravity gets it in `session/new` over its stdin.

---

## Agent adapters

Both adapters keep **one CLI process per conversation**, alive across turns, and expose:

```python
turn(text, model=None, effort=None, images=None, emit=callable) -> {"status": "ok"|"error"|"stopped", "error", "model"}
stop(); close(); alive(); session_id
```

…and emit this common event set (`agents/__init__.py`):

| Event | Meaning |
|---|---|
| `{"type": "text", "text"}` | Assistant text, which becomes a note cell |
| `{"type": "thought", "text"}` | Reasoning chunk |
| `{"type": "break"}` | A tool call is starting: end the current note |
| `{"type": "activity", "title", "warn"?}` | A built-in tool was used (read a file, searched the web), or something was blocked |
| `{"type": "session", "id"}` | The conversation id, saved in the notebook (`null` to clear) |
| `{"type": "usage", …}` | Plan usage or context size |
| `{"type": "notice", "text"}` | Something to tell the researcher |
| `{"type": "tier", "tier"}` | Antigravity's subscription tier (for the usage popover) |

### Claude Code (`claude_code.py`)

- **Command:** `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --mcp-config … --strict-mcp-config --tools Read,Glob,Grep,WebSearch,WebFetch --allowedTools <those + mcp__notebook__*> --append-system-prompt …`, plus `--resume <id>`, `--model` and `--effort` when set. It runs in the project root, with `child_env()` and its own process group.
- **Input:** each turn writes one `{"type": "user", "message": {…}}` line, with image blocks before the text.
- **Output:**
  - `system/init` gives the session id and model;
  - `stream_event` content deltas become `text` and `thought`, and the start of a `tool_use` block becomes `break`;
  - complete `assistant` messages report built-in tool uses as `activity`;
  - `rate_limit_event` becomes `usage`;
  - `result` ends the turn.
- **Model and effort:** a model change is a `control_request` `set_model` to the live process. An effort change restarts the process, which resumes the same session.
- **Resume failures:** if the process dies before starting a turn while resuming (the conversation can't be found), the adapter clears the session id, emits a notice, and retries once with a new conversation.
- **Stop:** a `control_request` `interrupt`, then a kill after 10 s if the turn hasn't ended.

### Antigravity (`agy.py`)

- **Command:** `agy acp`, the Agent Client Protocol: JSON-RPC 2.0 over stdio. A conversation is created with `session/new`, or resumed with `session/load`. It's given the `notebook` MCP server and cellmate's prompt (appended through `_meta.antigravity.systemPrompt`). The model and thinking level are set with `session/set_model` and `session/set_config_option`, and each turn is a `session/prompt`.
- **Updates:** `session/update` notifications. `agent_message_chunk` becomes `text`, `agent_thought_chunk` becomes `thought`, and `usage_update` becomes the context-size `usage`. Every `tool_call` becomes a `break`. A `tool_call` that isn't on the `notebook` server is also reported as an `activity`: read, search or fetch normally, and edit, delete or move as a warning ("changed a file directly").
- **Permissions:** `session/request_permission` is answered by policy. It's allowed for calls to the `notebook` server and for the kinds `read`, `search`, `fetch` and `think`. Everything else is rejected and reported as a warning activity. File edits made by agy's own tool don't request permission; they're reported as warnings after the fact.
- **Models:** the session's `configOptions` give the model families and thinking levels. They're reported to the hub (`on_catalog`) and cached.
- **Stop:** `session/cancel`, then a kill after 15 s if the turn hasn't ended.

`child_env()` removes `CLAUDECODE`, `CLAUDE_PID`, `AI_AGENT` and the `CLAUDE_CODE_*` session variables, so a server started from inside a Claude Code session doesn't confuse the child CLIs. It also sets `MCP_TOOL_TIMEOUT` to 7 days.

`catalog.py` asks each CLI what it offers: Claude through `claude -p`'s `initialize` control response at server start, Antigravity from its first session. The result is cached in `$XDG_STATE_HOME/cellmate/catalog.json`, so the model menu fills in instantly next time. `agy usage --json` provides Antigravity's quota.

---

## The browser side

`index.ts` activates the plugin. It loads settings, creates the shared `Connection`, registers commands and shortcuts, adds the status bar item, the Drawer and the chat panel, and creates a `NotebookAgent` for every notebook panel.

`NotebookAgent` (`agent.ts`) owns everything about one notebook. The work is split across classes that get the agent in their constructor (`ToolRunner`, `Timeline`, `Snapshots`, `PyModules`, `KernelState`, `Pinboard`, `Decorations`, `Dataflow`, `ProjectMemory`); the agent keeps thin delegating methods for the ones other modules call. Together they handle:

- **Decorations:** request cells, margin threads and beads, the turn footers (Collapse, N steps, Verify, Rewind here, Fork, Retry, Undo, Delete), helper signature bars, fix bars under tracebacks, telemetry pills, stale-module warnings and module cards. Cell classes (`mate-request`, `mate-agent`, `mate-state-*`) drive the CSS.
- **The ask line and the inline ask line** (`askline.ts`), with the request queue, image attachments, history and `@`/`/` autocomplete (`mentions.ts`).
- **Turns:** a `Turn` object tracks `created`, `edits`, `deleted`, `moved`, `modules`, approvals, activity and the text of the note currently being written. At `done` it is written into the request cell's metadata.
- **Tool execution** (`ToolRunner.runTool` in `tools.ts`): insertion position (`cursorId`), approval bars, in-editor merge diffs (`mergediff.ts`, CodeMirror's unified merge view), choice chips, and kernel execution through `CodeCell.execute` (for `run_cell`/`edit_cell`) or a silent `requestExecute` (for `peek`).
- **Waiting on the researcher:** each open approval bar or question is recorded on the turn (`Turn.approvals`: cancel function → status text, cell id, bar). The live status line and the request footer show the latest one's text ("Waiting for your OK to run a cell", "…review a change", "…your answer") with a **Show** link. `revealWait()` expands a collapsed turn or folded helper that hides the cell, scrolls with `Notebook.scrollToItem` (which works when the cell is windowed out of the DOM, and doesn't move the active cell), then scrolls the bar itself into view. Stopping the turn calls every cancel function.
- **Context gathering**, the variable listing (`VARS_CODE` in `util.ts`), telemetry, desktop notifications and tab badges.
- **Out of date** (`flow.ts`): after each execution the browser sends the cell's id and source in a `flow` message; the server's `dataflow.Tracker` keeps, per cell, the names it defined and used and the files it read (with their mtimes and sizes) at the time it ran, and answers with the cells that are now stale. The browser renders the tags and puts them in the next turn's context.
- **Evidence checks** (`memory.ts`): after cells run or change, `ProjectMemory` recomputes `outputHash` for the cells this notebook's findings cite and sends `finding_status` when one differs or is gone.

The Drawer (`drawer.ts`), Research Chat (`chat.ts`), inspector (`inspector.ts`), figure comparator (`comparator.ts`), selection/crop-to-ask (`selection.ts`) and usage popover (`usage.ts`) are separate widgets that talk to the active `NotebookAgent` and the `Connection`.

---

## Undo, checkpoints and rewinding

- **Undo of a turn** uses the record on its request cell. It deletes the `cells` the turn created, re-inserts the `deleted` snapshots at their original indices, moves `moved` cells back, restores `edits` (source, plus outputs and execution count from an in-memory snapshot), and sends `module_revert` with the turn's `modules`. The request is then marked `status: "undone"`.
- **Checkpoints** are whole-notebook snapshots (`toJSON()`) sent to the server and stored by `state.py`: the last 20 per notebook, with consecutive identical auto-checkpoints collapsed. They're taken automatically:

- before a turn's first edit, delete or move of your cells (`Before: <request>`);
- before the doctor's **Fix with agent** and before Extract to .py;
- before a `/clean` turn starts (`Before clean up`);
- before every delete and rewind;
- before a toast's **Undo** puts the notebook back (`Before undo`);
- on the server before a restore (`Before restore`). Restoring rebuilds the cell list inside one guarded operation: a temporary guard cell keeps the Yjs cell list from ever being empty.
- **Context reset:** the CLIs can't truncate a conversation, so going back means starting a new one. `purgeAgentContext()` sends `reset` (both agents' processes are closed and their session ids forgotten), clears `sessions` in the notebook metadata, and records why (`rewound`, or `cleaned` after `/clean`). The next turn's context carries that flag, and `context_block` adds the matching note. The agent then grounds itself on the outline of the remaining cells, like any first turn. Undo, Retry, Delete, Rewind, `/rewind`, checkpoint restore, deleting a request cell by hand, and a finished `/clean` all call it. The server handles socket messages concurrently, so `NotebookSession.reset()` holds a lock while it closes the agents, and `run_turn` waits for it. That way a prompt sent right after a reset (Retry, or a queued request) can't land on the old conversation.
- **Clean-up** (`/clean`) is a turn with `cleanup: true`. Before it starts, the browser keeps the notebook's JSON for the toast's Undo and saves a checkpoint. During the turn, `toolEditCell` and `toolDeleteCell` skip the per-cell review (risky code still asks), and the agent's text is collected for the toast instead of becoming note cells. When it ends `ok`, `flattenTurns()` deletes every request cell and blank cell in one transaction (with `suppressTurnCascade`, so no orphan-cleanup offer appears), and `plainCellMeta()` strips everything but `helper`, `helper_folded` and `telemetry` from the remaining cells' metadata. Then `purgeAgentContext('cleaned')` runs.
- **Deleting a request cell by hand** is detected in `onCellsModelChanged`. It doesn't cascade: the turn's answer cells stay, and a toast offers to delete them (after its own checkpoint).

---

## Research Chat

A `ChatSession` is a notebook-less conversation with its own agents and MCP token. Its tools are `CHAT_TOOLS` (`peek`, `read_notebook`, `search_project`). `search_project` runs on the server; the other two are executed by the active notebook's window, through that notebook's session, with `chat_ro: true`, and the browser runs them with `runReadOnlyChatTool`.

Chats are persisted (title, session ids, last 60 messages) in `chats.json`. After a rewind or a restart with surviving history, the next turn starts a new conversation seeded with a `<prior_chat_transcript>` of up to the last 20 kept messages (2,500 characters each). Removed messages never reach the new conversation.

---

## Project modules

`modules.py` indexes up to 120 project `.py` files: non-test files first, most recently modified first, skipping virtualenvs, caches and `.cellmate`. For each file it records the module name, mtime and the signatures of its top-level functions and classes. The index feeds the Drawer's Project tab, `@file.py:Symbol` mentions, and stale-cell warnings: `cell_imports` maps cells to the local modules they import, and `module_changed` marks cells that ran before the change.

`extract_cells_to_module` does Extract to .py. It parses the target cells and collects their function and class definitions. It then adds the imports and UPPER_CASE constants those definitions use from earlier cells, writes or appends the module, and returns the replacement `from … import …` source for the cell.

---

## Background tasks

The `Hub` runs these while windows are connected:

| Task | Interval | Does |
|---|---|---|
| Hardware probe | 10 s | RAM (psutil or `/proc/meminfo`) and `nvidia-smi` GPU utilisation and memory. Broadcast on change. |
| Module watcher | 2.5 s | Re-indexes project `.py` files and broadcasts `modules` / `module_changed` when mtimes change, including edits you make in your editor. |
| Claude model list | at start | `claude -p` initialize. |
| Antigravity quota | at start, after Antigravity turns, on Refresh | `agy usage --json`. |

---

## State and persistence

| What | Where | Written by |
|---|---|---|
| Turn records, conversation ids, model choices, pins | The `.ipynb` (`metadata.cellmate`) | Browser |
| Kernel environment | `$XDG_DATA_HOME/cellmate/projects/<slug>/kernels/python3/` (+ `overlay/`) | `cm` |
| Server registry, logs, created/opening lists, model cache | `$XDG_STATE_HOME/cellmate/` | `cm`, server |
| Chats, checkpoints | `$XDG_STATE_HOME/cellmate/projects/<name>-<hash>/` | Server (`state.py`) |
| Lab notes | `RESEARCH.md` or `.cellmate/notes.md` in the project | Server |
| Runs, findings | `.cellmate/runs.jsonl`, `.cellmate/findings.jsonl` in the project | Server (`memory.py`) |
| Papers | `papers/*.pdf` and `.cellmate/papers.json` in the project | Server (`papers.py`) |
| Plans and their outcomes | The request cell's metadata (`cellmate.plan`) | Browser |
| Agent conversations | The CLIs' own stores | The CLIs |

JSON state files are written atomically (temp file + rename). The full list is in [Configuration → Files and directories](configuration.md#files-and-directories).

---

## The launcher and the server lifecycle

```mermaid
flowchart TD
    A["cm NAME"] --> B["project root = git root or cwd"]
    B --> C{"admin command?"}
    C -- yes --> D["run it, then exit"]
    C -- no --> E["pick or create the notebook path, clean up untouched dated notebooks"]
    E --> F["choose Python: --python, VIRTUAL_ENV, .venv/venv/env, Conda, new .venv, shared env"]
    F --> G["overlay venv if no ipykernel, write kernelspec"]
    G --> H{"registered server alive?"}
    H -- yes --> J["reuse it"]
    H -- no --> I["start jupyterlab in the background, wait for /api/status, write registry"]
    I --> J
    J --> K["create the notebook if missing"]
    K --> L{"window open and visible?"}
    L -- yes --> M["POST /cellmate/open"]
    L -- no --> N["open a browser tab"]
```

The server process is `python -m jupyterlab` from cellmate's own environment, started with `start_new_session=True` and its output appended to the project log. It stops itself after an hour with no kernels. `cm --stop` asks it to shut down over the REST API, then signals the process group if needed. On shutdown the extension's `_unload_jupyter_server_extension` closes every session and chat, which closes the agent CLIs. Details are in the [`cm` reference](cli.md#the-project-server).

---

## Legacy magics

`magics.py` and `bridge.py` implement the older `%load_ext cellmate` interface: `%%claude` and `%%agy` cell magics for terminal IPython or VS Code. Each runs an agent with a local `run_python` tool bridged into the current kernel. They're independent of the server extension and kept for environments where JupyterLab isn't used. `tests/test_magics.py` covers them.
