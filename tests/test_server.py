"""The server extension end to end, with a fake `claude` CLI and a fake browser
(a WebSocket client that answers tool calls the way the JupyterLab extension does)."""
import asyncio
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest
from tornado.websocket import websocket_connect

FAKES = Path(__file__).parent / "fakes"


@pytest.fixture
def server(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "data"))
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    monkeypatch.setenv("PATH", f"{FAKES}{os.pathsep}{os.environ['PATH']}")
    proj = tmp_path / "proj"
    proj.mkdir()
    import importlib
    from claude_cell import cli
    importlib.reload(cli)  # pick up the XDG dirs
    info = cli._start_server(proj)
    yield info, proj
    try:
        cli._request(info, "/api/shutdown", "POST", timeout=5)
    except Exception:
        pass
    time.sleep(0.5)


async def run_turn(info, sessions=None, answer_risky="declined"):
    ws = await websocket_connect(f"ws://127.0.0.1:{info['port']}/claude-cell/ws?token={info['token']}")
    hello = json.loads(await ws.read_message())
    assert hello["type"] == "hello" and {a["id"] for a in hello["agents"]} == {"claude", "agy"}
    ws.write_message(json.dumps({"type": "attach", "nb": "n1", "path": "a.ipynb", "sessions": sessions or {}}))
    ws.write_message(json.dumps({"type": "prompt", "nb": "n1", "turn": "t1", "agent": "claude",
                                 "text": "add one and one", "context": {"variables": "- x: int"}}))
    seen = {"text": "", "tools": [], "events": []}
    while True:
        m = json.loads(await asyncio.wait_for(ws.read_message(), 30))
        seen["events"].append(m["type"])
        if m["type"] == "text":
            seen["text"] += m["text"]
        elif m["type"] == "session":
            seen["session"] = m["id"]
        elif m["type"] == "usage":
            seen["usage"] = m
        elif m["type"] == "tool":
            seen["tools"].append(m)
            if m["risk"]:
                ws.write_message(json.dumps({"type": "tool_result", "nb": "n1", "call": m["call"],
                                             "status": answer_risky, "note": "not now"}))
            else:
                ws.write_message(json.dumps({"type": "tool_result", "nb": "n1", "call": m["call"], "status": "ok",
                                             "cell_id": "c0ffee00aa", "outputs": [
                                                 {"output_type": "stream", "name": "stdout", "text": "2\n"}]}))
        elif m["type"] == "done":
            seen["done"] = m
            break
    ws.close()
    return seen


def test_turn_round_trip(server):
    info, _ = server
    seen = asyncio.run(run_turn(info))
    assert seen["done"]["status"] == "ok", seen["done"]
    assert seen["session"] == "fake-session-1"
    assert "TOOLS=edit_cell,peek,read_notebook,run_cell" in seen["text"]
    assert "RESULT='[cell c0ffee00]\\n2'" in seen["text"]
    assert "researcher declined this: not now" in seen["text"]
    assert "PEEK_REFUSED=True" in seen["text"]
    assert "CONTEXT_OK=True" in seen["text"]
    assert seen["usage"]["five_hour"] == 0.42
    risky = [t for t in seen["tools"] if t["risk"]]
    assert len(risky) == 1 and risky[0]["risk"][0]["kind"] == "delete"
    assert "break" in seen["events"]


def test_lost_conversation_starts_fresh(server):
    info, _ = server
    seen = asyncio.run(run_turn(info, sessions={"claude": "gone"}))
    assert seen["done"]["status"] == "ok", seen["done"]
    assert "notice" in seen["events"] and seen["session"] == "fake-session-1"


def test_open_without_window_falls_back(server):
    info, _ = server
    from claude_cell import cli
    assert cli._request(info, "/claude-cell/open", "POST", {"path": "a.ipynb"}) == {"opened": False}
