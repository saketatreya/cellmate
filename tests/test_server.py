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


async def run_turn(info, sessions=None, answer_risky="declined", agent="claude", nb="n1"):
    ws = await websocket_connect(f"ws://127.0.0.1:{info['port']}/claude-cell/ws?token={info['token']}")
    hello = json.loads(await ws.read_message())
    assert hello["type"] == "hello" and {a["id"] for a in hello["agents"]} == {"claude", "agy"}
    ws.write_message(json.dumps({"type": "attach", "nb": nb, "path": "a.ipynb", "sessions": sessions or {}}))
    ws.write_message(json.dumps({"type": "prompt", "nb": nb, "turn": "t1", "agent": agent,
                                 "text": "add one and one", "context": {"variables": "- x: int"}}))
    seen = {"text": "", "tools": [], "events": [], "activity": []}
    while True:
        m = json.loads(await asyncio.wait_for(ws.read_message(), 30))
        seen["events"].append(m["type"])
        if m["type"] == "text":
            seen["text"] += m["text"]
        elif m["type"] == "session":
            seen["session"] = m["id"]
        elif m["type"] == "usage":
            seen["usage"] = m
        elif m["type"] == "activity":
            seen["activity"].append(m)
        elif m["type"] == "tool":
            seen["tools"].append(m)
            if m["risk"]:
                ws.write_message(json.dumps({"type": "tool_result", "nb": nb, "call": m["call"],
                                             "status": answer_risky, "note": "not now"}))
            else:
                ws.write_message(json.dumps({"type": "tool_result", "nb": nb, "call": m["call"], "status": "ok",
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


def test_antigravity_turn(server):
    info, _ = server
    seen = asyncio.run(run_turn(info, agent="agy"))
    assert seen["done"]["status"] == "ok", seen["done"]
    assert seen["session"] == "agy-fake-1"
    assert "PERM=no" in seen["text"]  # its own shell command was refused
    assert "RESULT='[cell c0ffee00]\\n2'" in seen["text"]
    warns = [a["title"] for a in seen["activity"] if a.get("warn")]
    assert any("blocked rm -rf out" in w for w in warns), warns
    assert any("changed a file directly: edit analysis.py" in w for w in warns), warns
    assert seen["usage"]["context_used"] == 5000


def test_antigravity_resumes_or_starts_fresh(server):
    info, _ = server
    # a reopened notebook (new page, so a new id) resumes its conversation...
    seen = asyncio.run(run_turn(info, agent="agy", sessions={"agy": "agy-fake-1"}, nb="n2"))
    assert seen["done"]["status"] == "ok" and "session" not in seen
    # ...or, when Antigravity no longer has it, says so and starts a new one
    seen = asyncio.run(run_turn(info, agent="agy", sessions={"agy": "expired"}, nb="n3"))
    assert seen["done"]["status"] == "ok" and seen["session"] == "agy-fake-1"
    assert "notice" in seen["events"]
