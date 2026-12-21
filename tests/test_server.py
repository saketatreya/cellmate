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
    from cellmate import cli
    importlib.reload(cli)  # pick up the XDG dirs
    info = cli._start_server(proj)
    yield info, proj
    try:
        cli._request(info, "/api/shutdown", "POST", timeout=5)
    except Exception:
        pass
    time.sleep(0.5)


async def run_turn(info, sessions=None, answer_risky="declined", agent="claude", nb="n1",
                   model=None, effort=None, warm_first=False, hello_check=None):
    ws = await websocket_connect(f"ws://127.0.0.1:{info['port']}/cellmate/ws?token={info['token']}")
    hello = json.loads(await ws.read_message())
    assert hello["type"] == "hello" and {a["id"] for a in hello["agents"]} == {"claude", "agy"}
    if hello_check:
        hello_check(hello)
    ws.write_message(json.dumps({"type": "attach", "nb": nb, "path": "a.ipynb", "sessions": sessions or {}}))
    if warm_first:
        ws.write_message(json.dumps({"type": "warm", "nb": nb, "agent": agent}))
    ws.write_message(json.dumps({"type": "prompt", "nb": nb, "turn": "t1", "agent": agent,
                                 "model": model, "effort": effort,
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
        elif m["type"] == "agents":
            seen["agents"] = m["agents"]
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
    from cellmate import cli
    assert cli._request(info, "/cellmate/open", "POST", {"path": "a.ipynb"}) == {"opened": False}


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


def test_models_come_from_the_clis(server):
    info, _ = server
    time.sleep(2)  # the server asks `claude` for its models when it starts

    def check(hello):
        claude = next(a for a in hello["agents"] if a["id"] == "claude")
        ids = [m["id"] for m in claude["models"]]
        assert ids == ["default", "fake", "tiny", "claude-old-4"], ids
        assert claude["models"][0]["label"] == "Default (Fake 5)"
        assert claude["models"][2]["efforts"] == ["low", "medium", "high"]
        assert claude["models"][3]["more"] is True

    seen = asyncio.run(run_turn(info, hello_check=check, model="tiny", effort="low"))
    assert seen["done"]["status"] == "ok"
    assert seen["done"]["model_label"] == "Fake 5"  # what the fake reports it ran on


def test_antigravity_model_picked_while_it_is_still_starting(server):
    """Picking a model right after switching to Antigravity: the turn waits for the
    warm-up's session instead of failing with 'Missing sessionId'."""
    info, _ = server
    seen = asyncio.run(run_turn(info, agent="agy", warm_first=True, model="claude-via-agy", effort="low"))
    assert seen["done"]["status"] == "ok", seen["done"]
    assert "CONFIG=claude-via-agy/low" in seen["text"]
    assert seen["done"]["model_label"] == "Claude via agy, low thinking"
    agy_info = next(a for a in seen["agents"] if a["id"] == "agy")
    assert [(m["id"], m["efforts"]) for m in agy_info["models"]] == [
        ("gemini-fake", ["low", "high"]), ("claude-via-agy", ["low"])]
    assert agy_info["default"] == {"model": "gemini-fake", "effort": "high"}
