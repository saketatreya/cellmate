"""Tests for the legacy IPython cell magics (magics.py) and KernelBridge (bridge.py)."""
from concurrent.futures import Future
import json
import os
from pathlib import Path
import queue
import threading
import urllib.error
import urllib.request

from IPython.core.interactiveshell import InteractiveShell
import pytest

from cellmate.bridge import KernelBridge
from cellmate.magics import ClaudeMagics, _namespace_summary, _split_opts

FAKES = Path(__file__).parent / "fakes"


def test_split_opts_and_namespace_summary():
    opts, prompt = _split_opts("-m sonnet -e low -c explain -e in numpy")
    assert opts == "-m sonnet -e low -c"
    assert prompt == "explain -e in numpy"

    summary = _namespace_summary({"x": [1, 2, 3], "_hidden": 99, "In": []})
    assert "- x: list len=3" in summary and "_hidden" not in summary


def test_kernel_bridge_roundtrip():
    events: queue.Queue = queue.Queue()
    bridge = KernelBridge(events)

    def worker():
        while True:
            tag, code, fut = events.get()
            if tag == "stop":
                return
            fut.set_result(([{"type": "text", "text": f"ran: {code}"}], False))

    t = threading.Thread(target=worker, daemon=True)
    t.start()
    try:
        def post(url, payload):
            req = urllib.request.Request(url, data=json.dumps(payload).encode(),
                                         headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=5) as r:
                return r.status, json.loads(r.read()) if r.length != 0 else None

        with pytest.raises(urllib.error.HTTPError) as exc:
            post(bridge.url + "-wrong", {"jsonrpc": "2.0", "id": 1, "method": "ping"})
        assert exc.value.code == 404

        code, init = post(bridge.url, {"jsonrpc": "2.0", "id": 1, "method": "initialize"})
        assert code == 200 and init["result"]["serverInfo"]["name"] == "jupyter-kernel"

        code, tools = post(bridge.url, {"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
        assert [x["name"] for x in tools["result"]["tools"]] == ["run_python"]

        code, call = post(bridge.url, {"jsonrpc": "2.0", "id": 3, "method": "tools/call",
                                       "params": {"name": "run_python", "arguments": {"code": "1 + 1"}}})
        assert call["result"] == {"isError": False, "content": [{"type": "text", "text": "ran: 1 + 1"}]}
    finally:
        events.put(("stop", "", Future()))
        bridge.close()


def test_claude_and_agy_magics_with_fakes(monkeypatch, capsys):
    monkeypatch.setenv("PATH", f"{FAKES}{os.pathsep}{os.environ['PATH']}")
    shell = InteractiveShell()
    magics = ClaudeMagics(shell)
    try:
        magics.claude("-m tiny", "compute 21 * 2")
        assert shell.user_ns.get("magic_val") == 42
        assert len(magics.code_log) == 1

        magics.agy("-m claude-via-agy -e low", "add one and one")
        assert len(magics.code_log) == 2

        magics.claude_reset("all")
        assert magics.code_log == [] and magics._agy is None
    finally:
        if magics._agy is not None:
            magics._agy.close()
        if magics.bridge is not None:
            magics.bridge.close()
