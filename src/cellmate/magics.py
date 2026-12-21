"""cellmate: a pair-programming agent for Jupyter.

    %%claude
    load data.csv, show me the distribution of `latency` per region

    %%agy
    same thing but with a violin plot

The agent writes Python and runs it in *this* kernel (same variables, same
imports); the code and its output (prints, tables, plots) appear under the
cell as it runs. Each backend keeps its own conversation across cells.

Backends (all share the kernel through a local `run_python` tool):
    %%claude          Claude Code CLI  -> your Claude subscription
    %%agy             Antigravity CLI  -> your Antigravity/Google subscription
    %%claude -b api   Anthropic API    -> API credits (needs `anthropic` installed)

Options, before the request (one-line form: `%claude -m sonnet what is df?`):
    -c          also drop all code it ran into a new cell below
    -m MODEL    claude: opus | sonnet | claude-opus-5-5 ...
                agy: an id from `agy models`, e.g. gemini-4-carbon-high
    -e EFFORT   low | medium | high | xhigh | max   (claude, api)
    --ask       confirm each code block before it runs
    %claude_reset [claude|agy|api]   start fresh (kernel state is kept)
    %claude_code                     put all code the agents ran into a new cell

Load with `%load_ext cellmate`, or create notebooks with `cm`, whose
kernels load it automatically.
"""

from __future__ import annotations

import atexit
import base64
import json
import os
import queue
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import types
from concurrent.futures import Future

from IPython.core.magic import Magics, line_cell_magic, line_magic, magics_class
from IPython.core.magic_arguments import argument, magic_arguments, parse_argstring
from IPython.display import Markdown, display

try:
    from IPython.core.magic import no_var_expand
except ImportError:  # IPython < 7.3
    def no_var_expand(f):
        return f

from .bridge import KernelBridge

API_MODEL = "claude-opus-5-5"
MAX_TOOL_TEXT = 20_000   # chars of output sent back to the agent per run
MAX_IMAGES = 4           # figures sent back to the agent per run

SYSTEM = """You are a pair programmer working inside a live Jupyter notebook \
with a researcher. Your only tool is run_python, which executes code in the \
researcher's running IPython kernel: every variable, import and dataframe they \
have is available to you, and whatever you define persists for them. Do all \
work (including reading files and running shell commands via !cmd) through \
run_python, so the researcher sees it.

The researcher sees every code block you run and its output (prints, \
tables, plots) directly in the notebook, so:
- Work in small, readable steps. Look at data before assuming its shape.
- Write code the researcher would be happy to keep: clear names, no \
needless cleverness, comments only where something is non-obvious.
- Don't repeat the output back in prose; they can see it. Say briefly what \
you found or concluded, and flag anything surprising or suspect \
(leakage, NaNs, tiny n, a result that looks too good).
- Plots: use matplotlib (inline backend); you will see the images.
- Do not overwrite or delete the researcher's existing variables or files \
unless asked. Ask before installing packages or doing anything slow or \
expensive (big downloads, long training runs).
- If the code is interrupted by the researcher, stop and wait for instructions.
- If the request is ambiguous in a way that changes the analysis, ask a \
short question instead of guessing."""

INTERRUPTED = ("The researcher interrupted this code (KeyboardInterrupt). "
               "Stop here and wait for their instructions.")
CANCELLED = "Not run: the researcher interrupted this turn."


class _ToolInterrupted(KeyboardInterrupt):
    """The researcher interrupted code the agent was running (the agent has
    already been told, via the tool result)."""


# ---------------------------------------------------------------- helpers --

def _describe(val) -> str:
    desc = type(val).__name__
    shape = getattr(val, "shape", None)
    if shape is not None and not callable(shape):
        desc += f" shape={tuple(shape)}"
    elif isinstance(val, (list, tuple, dict, set, str)):
        desc += f" len={len(val)}"
    cols = getattr(val, "columns", None)
    if cols is not None and not callable(cols):
        names = [str(x) for x in list(cols)[:15]]
        desc += f" columns={names}{'...' if len(cols) > 15 else ''}"
    return desc


def _namespace_summary(ns: dict) -> str:
    """Short description of the user's variables so the agent knows what exists."""
    hidden = {"In", "Out", "exit", "quit", "get_ipython", "open"}
    lines = []
    for name, val in list(ns.items()):
        if name.startswith("_") or name in hidden or isinstance(val, types.ModuleType):
            continue
        if isinstance(val, type) or type(val).__name__ == "builtin_function_or_method":
            continue
        try:
            desc = _describe(val)
        except Exception:  # lazy/proxy objects can raise anything on attribute access
            desc = type(val).__name__
        lines.append(f"- {name}: {desc}")
        if len(lines) >= 60:
            lines.append("- ... (more not shown)")
            break
    return "\n".join(lines) if lines else "(no user variables yet)"


def _clean_text(s: str) -> str:
    s = re.sub(r"[^\n]*\r(?!\n)", "", s)  # progress bars: keep each line's final state
    if len(s) <= MAX_TOOL_TEXT:
        return s
    half = MAX_TOOL_TEXT // 2
    return f"{s[:half]}\n... [{len(s) - MAX_TOOL_TEXT} chars truncated] ...\n{s[-half:]}"


def _show_code(code: str):
    """Show code as a fenced Markdown block: highlighted by the front end in its
    own theme (light or dark), unlike IPython.display.Code's fixed-color HTML."""
    longest = max((len(m) for m in re.findall(r"`+", code)), default=0)
    fence = "`" * max(3, longest + 1)
    display(Markdown(f"{fence}python\n{code.rstrip()}\n{fence}"))


class _Prose:
    """Streams agent text into the notebook as Markdown, one block per segment."""

    def __init__(self):
        self.handle, self.buf, self.last = None, "", 0.0

    def add(self, text: str):
        self.buf += text
        if not self.buf.strip():
            return
        if self.handle is None:
            self.handle = display(Markdown(self.buf), display_id=True)
            self.last = time.monotonic()
        elif time.monotonic() - self.last > 0.15:
            self.handle.update(Markdown(self.buf))
            self.last = time.monotonic()

    def flush(self):
        """End the current block (e.g. before code output appears)."""
        if self.handle is not None:
            self.handle.update(Markdown(self.buf))
        self.handle, self.buf = None, ""


class _Tee:
    """Passes writes through to the real stream and records them."""

    def __init__(self, orig, kind, items):
        self.orig, self.kind, self.items = orig, kind, items

    def write(self, s):
        if s:
            self.items.append((self.kind, s))
        return self.orig.write(s)

    def writelines(self, lines):
        for line in lines:
            self.write(line)

    def flush(self):
        return self.orig.flush()

    def __getattr__(self, name):
        return getattr(self.orig, name)


class _Recorder:
    """Records stdout/stderr and rich display output of code while letting it
    reach the notebook live (so long-running loops show progress)."""

    def __init__(self, shell):
        self.shell, self.items = shell, []

    def __enter__(self):
        self._streams = sys.stdout, sys.stderr
        sys.stdout = _Tee(sys.stdout, "out", self.items)
        sys.stderr = _Tee(sys.stderr, "err", self.items)
        pub = self.shell.display_pub
        self._prev = pub.__dict__.get("publish")
        orig, items = pub.publish, self.items

        def publish(*args, **kwargs):
            data = kwargs.get("data", args[0] if args else None)
            if isinstance(data, dict) and not kwargs.get("update"):
                items.append(("display", data))
            return orig(*args, **kwargs)

        pub.publish = publish
        return self

    def __exit__(self, *exc):
        sys.stdout, sys.stderr = self._streams
        pub = self.shell.display_pub
        if self._prev is not None:
            pub.publish = self._prev
        else:
            pub.__dict__.pop("publish", None)


def _reader(stream, tag, events):
    for line in stream:
        events.put((tag, line))
    events.put((tag + "-eof", None))


_SESSION_VARS = ("SESSION", "MESSAGING", "ENTRYPOINT", "CHILD", "BRIDGE", "EXECPATH",
                 "ATTENDED", "STARTER", "COREDUMP")


def _child_env() -> dict:
    """Environment for the claude CLI, minus variables that would tie it to a
    Claude Code session Jupyter happened to be launched from."""
    env = {}
    for k, v in os.environ.items():
        if k in ("CLAUDECODE", "CLAUDE_PID", "AI_AGENT"):
            continue
        if k.startswith("CLAUDE_CODE_") and any(s in k for s in _SESSION_VARS):
            continue
        env[k] = v
    env["MCP_TOOL_TIMEOUT"] = str(7 * 24 * 3600 * 1000)  # long-running cells are normal
    return env


_OPT_RE = re.compile(r"""\s*(?:
      (?:-c|--cell|--ask)
    | (?:-m|--model|-e|--effort|-b|--backend)(?:=|\s+)\S+
    )(?=\s|$)""", re.X)


def _split_opts(line: str):
    """Leading options vs. the free-text request, so a prompt like
    `explain -e in numpy` isn't parsed as options."""
    pos, opts = 0, []
    while True:
        m = _OPT_RE.match(line, pos)
        if not m:
            break
        opts.append(m.group(0).strip())
        pos = m.end()
    return " ".join(opts), line[pos:].strip()


# ------------------------------------------------- Antigravity over ACP --

class _AgySession:
    """One long-lived `agy acp` process (Agent Client Protocol over stdio)."""

    def __init__(self, events: queue.Queue, cwd: str):
        exe = shutil.which("agy")
        if not exe:
            raise RuntimeError("`agy` (Antigravity CLI) not found on PATH")
        self.proc = subprocess.Popen(
            [exe, "acp"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, text=True, bufsize=1, cwd=cwd,
            start_new_session=True,  # Jupyter's interrupt signals the kernel's whole
        )                            # process group; we cancel the turn ourselves
        self.tag = f"acp{self.proc.pid}"
        threading.Thread(target=_reader, args=(self.proc.stdout, self.tag, events), daemon=True).start()
        self.stderr_tail: list = []
        threading.Thread(target=self._drain_stderr, daemon=True).start()
        self.next_id = 0
        self.session_id = None
        self.models: list = []
        self.families: dict = {}  # family id -> supported thinking levels
        self.has_config = False
        self.model = None
        self.thought_level = None
        self.cwd = cwd

    def _drain_stderr(self):
        for line in self.proc.stderr:
            self.stderr_tail = (self.stderr_tail + [line.rstrip()])[-20:]

    def alive(self):
        return self.proc.poll() is None

    def _write(self, msg):
        self.proc.stdin.write(json.dumps(msg) + "\n")
        self.proc.stdin.flush()

    def send(self, method, params, notify=False):
        msg = {"jsonrpc": "2.0", "method": method, "params": params}
        if not notify:
            self.next_id += 1
            msg["id"] = self.next_id
        self._write(msg)
        return None if notify else self.next_id

    def reply(self, mid, result=None, error=None):
        msg = {"jsonrpc": "2.0", "id": mid}
        msg.update({"error": error} if error else {"result": result})
        self._write(msg)

    def refuse(self, m: dict):
        """Answer an agent->client request we won't serve."""
        if m.get("method") == "session/request_permission":
            self.reply(m["id"], {"outcome": {"outcome": "cancelled"}})
        else:
            self.reply(m["id"], error={"code": -32601, "message": "not supported by this client"})

    def close(self):
        if self.alive():
            self.proc.terminate()


# ----------------------------------------------------------------- magics --

@magics_class
class ClaudeMagics(Magics):
    def __init__(self, shell):
        super().__init__(shell)
        self.events: queue.Queue = queue.Queue()
        self.bridge = None
        self._mcp_file = None
        self.code_log: list = []
        self.claude_session = None
        self._agy = None
        self.api_messages: list = []
        self._api_client = None
        self.ask = False
        root = os.environ.get("CELLMATE_ROOT")
        self.root = root if root and os.path.isdir(root) else None

    # ---- running code in the kernel --------------------------------------

    def _execute(self, code: str):
        """Run code in the user's kernel, showing code and output live.
        Returns (blocks, failed, interrupted); blocks are Anthropic-format
        {"type": "text"} / {"type": "image", "source": ...} dicts."""
        _show_code(code)
        if self.ask and input("run this? [Y/n] ").strip().lower() in {"n", "no"}:
            why = input("why not / what instead? ").strip()
            return [{"type": "text", "text": f"The researcher declined to run this. {why}"}], True, False
        with _Recorder(self.shell) as rec:
            res = self.shell.run_cell(code, store_history=False)
        self.code_log.append(code)

        chunks, images, last = [], [], None
        for kind, payload in rec.items:
            if kind == "display":
                if "image/png" in payload:
                    png = payload["image/png"]
                    if isinstance(png, bytes):
                        png = base64.b64encode(png).decode()
                    if len(images) < MAX_IMAGES:
                        images.append(png)
                        chunks.append(f"\n[figure {len(images)}]\n")
                    else:
                        chunks.append("\n[figure not sent: too many]\n")
                elif "text/plain" in payload:
                    chunks.append(str(payload["text/plain"]) + "\n")
                last = None
            else:
                if kind == "err" and last != "err":
                    chunks.append("[stderr]\n")
                chunks.append(payload)
                last = kind
        if res.result is not None:
            try:
                rep = self.shell.display_formatter.format(res.result)[0].get("text/plain", "")
            except Exception:
                rep = repr(res.result)
            chunks.append(f"\n[result] {rep}")

        err = res.error_in_exec or res.error_before_exec
        failed = err is not None
        interrupted = isinstance(err, KeyboardInterrupt)
        if failed and not interrupted:
            tb = traceback.format_exception(type(err), err, err.__traceback__)
            tb = [ln for ln in tb if "site-packages/IPython" not in ln]
            chunks.append("\n[traceback]\n" + "".join(tb[-30:]))

        text = _clean_text("".join(chunks).strip()) or "(no output)"
        if interrupted:
            text = INTERRUPTED + "\n\nOutput before the interrupt:\n" + text
        elif failed:
            text = "[the code raised an error]\n" + text
        blocks = [{"type": "text", "text": text}]
        blocks += [{"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": p}}
                   for p in images]
        return blocks, failed, interrupted

    def _serve_tool(self, code: str, fut: Future, prose: _Prose):
        """Run a tool call that came in over the MCP bridge; answer in MCP format.
        Raises KeyboardInterrupt (after answering) if the researcher interrupted it."""
        prose.flush()
        try:
            blocks, failed, interrupted = self._execute(code)
        except BaseException as e:
            msg = INTERRUPTED if isinstance(e, KeyboardInterrupt) else f"Tool failed: {e!r}"
            fut.set_result(([{"type": "text", "text": msg}], True))
            raise
        fut.set_result(([b if b["type"] == "text" else
                         {"type": "image", "data": b["source"]["data"], "mimeType": "image/png"}
                         for b in blocks], failed))
        if interrupted:
            raise _ToolInterrupted

    def _drain(self):
        """Discard leftovers from an interrupted turn, so nothing stale (above
        all a queued tool call) runs during a later cell."""
        while True:
            try:
                ev = self.events.get_nowait()
            except queue.Empty:
                return
            if ev[0] == "tool":
                ev[2].set_result(([{"type": "text", "text": CANCELLED}], True))
            elif self._agy is not None and ev[0] == self._agy.tag and ev[1]:
                try:
                    m = json.loads(ev[1])
                except ValueError:
                    continue
                if m.get("method") and "id" in m and self._agy.alive():
                    self._agy.refuse(m)

    def _ensure_bridge(self):
        if self.bridge is None:
            self.bridge = KernelBridge(self.events)
        return self.bridge

    def _mcp_config_path(self) -> str:
        """MCP config for claude, in a private file (an argv would expose the
        bridge URL, which grants code execution, to other users via `ps`)."""
        if self._mcp_file is None:
            d = tempfile.mkdtemp(prefix="cellmate-")
            path = os.path.join(d, "mcp.json")
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w") as f:
                json.dump({"mcpServers": {"kernel": {"type": "http", "url": self._ensure_bridge().url}}}, f)
            atexit.register(shutil.rmtree, d, True)
            self._mcp_file = path
        return self._mcp_file

    def _agent_cwd(self) -> str:
        return self.root or os.getcwd()

    def _prompt_text(self, prompt: str) -> str:
        ns = _namespace_summary(self.shell.user_ns)
        where = f"Kernel working directory: {os.getcwd()}"
        if self.root and os.path.realpath(self.root) != os.path.realpath(os.getcwd()):
            where += f"\nProject root: {self.root}"
        return f"<kernel_state>\n{where}\nVariables:\n{ns}\n</kernel_state>\n\n{prompt}"

    # ---- backend: Claude Code (subscription) -----------------------------

    def _run_claude_code(self, prompt: str, model, effort):
        exe = shutil.which("claude")
        if not exe:
            raise RuntimeError("`claude` (Claude Code CLI) not found on PATH")
        cmd = [exe, "-p", "--output-format", "stream-json", "--verbose",
               "--include-partial-messages",
               "--mcp-config", self._mcp_config_path(), "--strict-mcp-config",
               "--tools", "", "--allowedTools", "mcp__kernel__run_python",
               "--append-system-prompt", SYSTEM]
        if self.claude_session:
            cmd += ["--resume", self.claude_session]
        if model:
            cmd += ["--model", model]
        if effort:
            cmd += ["--effort", effort]
        proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, text=True, env=_child_env(),
                                cwd=self._agent_cwd(), start_new_session=True)
        proc.stdin.write(self._prompt_text(prompt))
        proc.stdin.close()
        tag = f"cc{proc.pid}"
        threading.Thread(target=_reader, args=(proc.stdout, tag, self.events), daemon=True).start()
        stderr: list = []
        threading.Thread(target=lambda: stderr.extend(proc.stderr), daemon=True).start()

        prose, interrupted = _Prose(), False
        try:
            while True:
                ev = self.events.get()
                if ev[0] == "tool":
                    self._serve_tool(ev[1], ev[2], prose)
                elif ev[0] == tag + "-eof":
                    break
                elif ev[0] == tag:
                    try:
                        m = json.loads(ev[1])
                    except ValueError:
                        continue
                    if m.get("session_id"):
                        self.claude_session = m["session_id"]
                    t = m.get("type")
                    if t == "stream_event":
                        e = m.get("event", {})
                        if e.get("type") == "content_block_delta" and e["delta"].get("type") == "text_delta":
                            prose.add(e["delta"]["text"])
                        elif e.get("type") == "message_stop":
                            prose.add("\n\n")
                    elif t == "result" and m.get("is_error"):
                        prose.flush()
                        print(f"[claude] error: {m.get('result') or m.get('subtype')}")
        except KeyboardInterrupt as e:
            interrupted = True
            if isinstance(e, _ToolInterrupted):
                # let claude record the "researcher interrupted" tool result in the
                # session before stopping it, so the next turn knows what happened
                deadline = time.monotonic() + 3
                while time.monotonic() < deadline:
                    try:
                        ev = self.events.get(timeout=0.1)
                    except queue.Empty:
                        continue
                    if ev[0] == tag and '"tool_result"' in (ev[1] or ""):
                        time.sleep(0.3)
                        break
                    if ev[0] == "tool":
                        ev[2].set_result(([{"type": "text", "text": CANCELLED}], True))
                    elif ev[0] == tag + "-eof":
                        break
            proc.terminate()
            prose.flush()
            print("[claude] interrupted.")
        finally:
            prose.flush()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
            self._drain()
        if proc.returncode not in (0, None) and not interrupted and stderr:
            print("[claude] " + "".join(stderr[-10:]).strip())

    # ---- backend: Antigravity (subscription) -----------------------------

    def _agy_handle(self, m: dict, prose: _Prose, cancelling: bool):
        agy = self._agy
        meth = m.get("method")
        if meth == "session/update":
            u = m["params"].get("update", {})
            if u.get("sessionUpdate") == "agent_message_chunk" and not cancelling:
                prose.add((u.get("content") or {}).get("text", ""))
        elif meth == "session/request_permission":
            tc = m["params"].get("toolCall", {})
            raw = tc.get("rawInput") or {}
            ours = raw.get("ServerName") == "kernel" and raw.get("ToolName") == "run_python"
            if cancelling:
                return agy.refuse(m)
            kind = "allow_once" if ours else "reject_once"
            opt = next((o for o in m["params"].get("options", []) if o.get("kind") == kind), None)
            if not ours:
                prose.flush()
                print(f"[agy] blocked {tc.get('title') or tc.get('name')}: only run_python is allowed")
            outcome = {"outcome": "selected", "optionId": opt["optionId"]} if opt else {"outcome": "cancelled"}
            agy.reply(m["id"], {"outcome": outcome})
        elif meth and "id" in m:  # fs/terminal requests etc.: not offered
            agy.refuse(m)

    def _agy_call(self, method, params, prose=None, cancellable=False):
        """Send an ACP request and pump events (tool calls, updates) until it returns.
        If interrupted (and cancellable), send session/cancel and wait for the turn to end."""
        agy, prose = self._agy, prose or _Prose()
        rid = agy.send(method, params)
        cancelling, deadline = False, 0.0
        while True:
            try:
                try:
                    ev = self.events.get(timeout=0.25)
                except queue.Empty:
                    if cancelling and time.monotonic() > deadline:
                        return {"stopReason": "cancelled"}
                    continue
                if ev[0] == "tool":
                    if cancelling:
                        ev[2].set_result(([{"type": "text", "text": CANCELLED}], True))
                    else:
                        self._serve_tool(ev[1], ev[2], prose)
                    continue
                if ev[0] == agy.tag + "-eof":
                    self._agy = None
                    raise RuntimeError("agy exited: " + "\n".join(agy.stderr_tail[-5:]))
                if ev[0] != agy.tag:
                    continue
                try:
                    m = json.loads(ev[1])
                except ValueError:
                    continue
                if m.get("id") == rid and "method" not in m:
                    if "error" in m:
                        raise RuntimeError(f"agy {method}: {m['error'].get('message')}")
                    return m.get("result", {})
                self._agy_handle(m, prose, cancelling)
            except KeyboardInterrupt:
                if not cancellable or cancelling:
                    raise
                agy.send("session/cancel", {"sessionId": agy.session_id}, notify=True)
                cancelling, deadline = True, time.monotonic() + 10
                prose.flush()

    def _agy_start(self):
        self._agy = _AgySession(self.events, self._agent_cwd())
        self._agy_call("initialize", {
            "protocolVersion": 1,
            "clientCapabilities": {"fs": {"readTextFile": False, "writeTextFile": False},
                                   "terminal": False},
        })
        r = self._agy_call("session/new", {
            "cwd": self._agy.cwd,
            "mcpServers": [{"type": "http", "name": "kernel", "url": self._ensure_bridge().url,
                            "headers": []}],
            "_meta": {"antigravity": {"systemPrompt": {"append": SYSTEM}}},
        })
        self._agy.session_id = r["sessionId"]
        models = r.get("models") or {}
        flat = [m.get("modelId") for m in models.get("availableModels", [])]
        self._agy.models = flat
        self._agy.model = models.get("currentModelId")
        opts = {o.get("id"): o for o in r.get("configOptions") or []}
        fam, lvl = opts.get("model"), opts.get("thought_level")
        if fam and fam.get("options"):
            self._agy.has_config = True
            levels = [v["value"] for v in (lvl or {}).get("options") or []]
            for f in fam["options"]:
                fid = f["value"]
                own = [x for x in levels if f"{fid}-{x}" in flat]
                self._agy.families[fid] = own if (own or fid in flat) else levels
            self._agy.model = fam.get("currentValue") or self._agy.model
            self._agy.thought_level = (lvl or {}).get("currentValue")

    def _run_agy(self, prompt: str, model, effort=None):
        if self._agy is None or not self._agy.alive():
            self._agy_start()
        agy = self._agy
        if agy.has_config:
            if model and model != agy.model:
                if model in agy.families:
                    self._agy_call("session/set_config_option",
                                   {"sessionId": agy.session_id, "configId": "model", "value": model})
                    agy.model = model
                elif model in agy.models:
                    self._agy_call("session/set_model", {"sessionId": agy.session_id, "modelId": model})
                    agy.model = model
                else:
                    avail = ", ".join(list(agy.families) or agy.models)
                    print(f"[agy] unknown model {model!r}; available: {avail}")
                    return
            supported = agy.families.get(agy.model)
            if effort and supported != []:
                if supported and effort not in supported:
                    print(f"[agy] model {agy.model!r} doesn't offer effort {effort!r}; available: {', '.join(supported)}")
                    return
                if effort != agy.thought_level:
                    self._agy_call("session/set_config_option",
                                   {"sessionId": agy.session_id, "configId": "thought_level", "value": effort})
                    agy.thought_level = effort
        elif model and model != agy.model:
            if agy.models and model not in agy.models:
                print(f"[agy] unknown model {model!r}; available: {', '.join(agy.models)}")
                return
            self._agy_call("session/set_model", {"sessionId": agy.session_id, "modelId": model})
            agy.model = model
        prose = _Prose()
        try:
            r = self._agy_call("session/prompt", {
                "sessionId": agy.session_id,
                "prompt": [{"type": "text", "text": self._prompt_text(prompt)}],
            }, prose, cancellable=True)
            prose.flush()
            stop = r.get("stopReason")
            if stop == "cancelled":
                print("[agy] interrupted.")
            elif stop not in (None, "end_turn"):
                print(f"[agy] stopped: {stop}")
        finally:
            prose.flush()
            self._drain()

    # ---- backend: Anthropic API (API credits) ----------------------------

    def _run_api(self, prompt: str, model, effort):
        try:
            import anthropic
        except ImportError:
            raise RuntimeError("`-b api` needs the anthropic package in this kernel's "
                               "environment; %%claude without -b uses your subscription") from None
        if self._api_client is None:
            self._api_client = anthropic.Anthropic()
        tool = {"name": "run_python", "eager_input_streaming": True,
                "description": "Execute Python code in the researcher's live IPython kernel. State "
                               "persists and is shared with the researcher. Returns output, "
                               "tracebacks and figure images.",
                "input_schema": {"type": "object", "additionalProperties": False, "required": ["code"],
                                 "properties": {"code": {"type": "string"}}}}
        msgs = self.api_messages
        start = len(msgs)
        msgs.append({"role": "user", "content": self._prompt_text(prompt)})
        prose = _Prose()
        try:
            while True:
                try:
                    with self._api_client.beta.messages.stream(
                        model=model or API_MODEL, max_tokens=64000, system=SYSTEM,
                        tools=[tool], messages=msgs,
                        output_config={"effort": effort or "medium"},
                        cache_control={"type": "ephemeral"},
                        betas=["server-side-fallback-2026-07-01"], fallbacks="default",
                    ) as stream:
                        for t in stream.text_stream:
                            prose.add(t)
                        msg = stream.get_final_message()
                except ValueError as e:  # tool-input JSON the SDK couldn't parse
                    print(f"[api] malformed tool call, retrying: {e}")
                    continue
                msgs.append({"role": "assistant", "content": msg.content})
                if msg.stop_reason == "refusal":
                    prose.flush()
                    print("[api] Claude declined this request.")
                    return
                if msg.stop_reason == "pause_turn":
                    continue
                uses = [b for b in msg.content if b.type == "tool_use"]
                if msg.stop_reason == "max_tokens" and uses:
                    msgs.pop()
                    print("[api] response hit max_tokens mid tool call; stopping.")
                    return
                if not uses:
                    return
                results, stop = [], False
                for tu in uses:
                    code = tu.input.get("code") if isinstance(tu.input, dict) else None
                    if stop:
                        results.append({"type": "tool_result", "tool_use_id": tu.id,
                                        "is_error": True, "content": CANCELLED})
                        continue
                    if not isinstance(code, str) or not code.strip():
                        results.append({"type": "tool_result", "tool_use_id": tu.id, "is_error": True,
                                        "content": f"Invalid input; expected {{'code': str}}, got {tu.input!r}"})
                        continue
                    prose.flush()
                    blocks, failed, stop = self._execute(code)
                    results.append({"type": "tool_result", "tool_use_id": tu.id,
                                    "content": blocks, "is_error": failed})
                msgs.append({"role": "user", "content": results})
                if stop:
                    raise KeyboardInterrupt
        except KeyboardInterrupt:
            prose.flush()
            print("[api] interrupted.")
            self._api_repair(start)
        except anthropic.APIError:
            self._api_repair(start)
            raise
        finally:
            prose.flush()

    def _api_repair(self, start: int):
        """After an interrupt/error, leave the history in a state the API accepts."""
        msgs = self.api_messages
        if msgs and msgs[-1]["role"] == "assistant" and any(
                getattr(b, "type", None) == "tool_use" for b in msgs[-1]["content"]):
            msgs.pop()  # unanswered tool call
        if len(msgs) > start and msgs[-1]["role"] == "user" and isinstance(msgs[-1]["content"], str):
            msgs.pop()  # prompt that never got an answer

    # ---- magics ----------------------------------------------------------

    def _dispatch(self, backend, line, cell, magic):
        opts, rest = _split_opts(line)
        args = parse_argstring(magic, opts)
        backend = getattr(args, "backend", None) or backend
        prompt = "\n".join(p for p in (rest, cell or "") if p.strip())
        if not prompt.strip():
            print(f"Usage: %%{magic.__name__} [-c] [-m MODEL] [--ask], then your request on the next lines")
            return
        n_before = len(self.code_log)
        self.ask = args.ask
        self._drain()
        try:
            if backend == "claude":
                self._run_claude_code(prompt, args.model, args.effort)
            elif backend == "agy":
                self._run_agy(prompt, args.model, getattr(args, "effort", None))
            elif backend == "api":
                self._run_api(prompt, args.model, args.effort)
        finally:
            self.ask = False
        if args.cell and len(self.code_log) > n_before:
            self.shell.set_next_input("\n\n".join(self.code_log[n_before:]), replace=False)

    @magic_arguments()
    @argument("-b", "--backend", choices=["claude", "api"], default="claude",
              help="claude: Claude Code subscription (default); api: Anthropic API credits")
    @argument("-c", "--cell", action="store_true", help="put the code it ran into a new cell")
    @argument("-m", "--model", default=None, help="e.g. opus, sonnet, claude-opus-5-5")
    @argument("-e", "--effort", default=None, choices=["low", "medium", "high", "xhigh", "max"])
    @argument("--ask", action="store_true", help="confirm each code block before running")
    @no_var_expand
    @line_cell_magic
    def claude(self, line, cell=None):
        """Ask Claude (via your Claude Code subscription) to do something here."""
        self._dispatch("claude", line, cell, self.claude)

    @magic_arguments()
    @argument("-c", "--cell", action="store_true", help="put the code it ran into a new cell")
    @argument("-m", "--model", default=None, help="model family or id, e.g. gemini-4-carbon")
    @argument("-e", "--effort", default=None, choices=["low", "medium", "high", "xhigh"],
              help="thinking level (where supported by the model)")
    @argument("--ask", action="store_true", help="confirm each code block before running")
    @no_var_expand
    @line_cell_magic
    def agy(self, line, cell=None):
        """Ask Antigravity (via your Antigravity subscription) to do something here."""
        self._dispatch("agy", line, cell, self.agy)

    @line_magic
    def claude_reset(self, line=""):
        """Forget conversations (kernel variables are untouched). Optionally: claude|agy|api."""
        which = line.strip() or "all"
        if which in ("all", "claude"):
            self.claude_session = None
        if which in ("all", "agy") and self._agy is not None:
            self._agy.close()
            self._agy = None
        if which in ("all", "api"):
            self.api_messages.clear()
        if which == "all":
            self.code_log.clear()
        print(f"[cellmate] reset: {which}")

    @line_magic
    def claude_code(self, line=""):
        """Put all code the agents have run this session into a new cell."""
        if not self.code_log:
            print("[cellmate] no code run yet.")
            return
        self.shell.set_next_input("\n\n# ----\n\n".join(self.code_log), replace=False)


def load_ipython_extension(ipython):
    ipython.register_magics(ClaudeMagics)
