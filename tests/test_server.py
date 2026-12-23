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
    deadline = time.monotonic() + 45
    while True:
        rem = max(1.0, deadline - time.monotonic())
        m = json.loads(await asyncio.wait_for(ws.read_message(), rem))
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
    assert "TOOLS=ask_researcher,check_reproducibility,delete_cell,edit_cell,edit_module,insert_markdown,log_finding,log_run,move_cell,peek,propose_plan,read_notebook,resolve_prediction,run_cell,search_project,write_module" in seen["text"]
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
    assert seen["done"]["model_label"] == "Tiny 5"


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
        ("gemini-fake", ["low", "high"]), ("claude-via-agy", ["low"]), ("orchestrator-fake", [])]
    assert agy_info["default"] == {"model": "gemini-fake", "effort": "high"}


def test_antigravity_orchestrator_and_default_thinking_reset(server):
    """Switching from a low-thinking turn to an un-suffixed Orchestrator model must
    not send thought_level (which agy rejects), and switching back with effort=''
    must restore the default thinking level."""
    info, _ = server

    async def flow():
        ws = await websocket_connect(f"ws://127.0.0.1:{info['port']}/cellmate/ws?token={info['token']}")
        await ws.read_message()  # hello
        ws.write_message(json.dumps({"type": "attach", "nb": "orch", "path": "orch.ipynb", "sessions": {}}))

        async def turn(tid, model, effort):
            ws.write_message(json.dumps({"type": "prompt", "nb": "orch", "turn": tid, "agent": "agy",
                                         "model": model, "effort": effort, "text": "check", "context": {}}))
            buf = ""
            while True:
                m = json.loads(await asyncio.wait_for(ws.read_message(), 30))
                if m["type"] == "text":
                    buf += m["text"]
                elif m["type"] == "tool":
                    ws.write_message(json.dumps({"type": "tool_result", "nb": "orch", "call": m["call"],
                                                 "status": "ok", "cell_id": "12345678aa", "outputs": []}))
                elif m["type"] == "done":
                    return m, buf

        d1, t1 = await turn("t1", "gemini-fake", "low")
        assert d1["status"] == "ok" and "CONFIG=gemini-fake/low" in t1
        d2, t2 = await turn("t2", "orchestrator-fake", "low")
        assert d2["status"] == "ok", d2
        assert d2["model_label"] == "Orchestrator Fake"
        d3, t3 = await turn("t3", "gemini-fake", "")
        assert d3["status"] == "ok" and "CONFIG=gemini-fake/high" in t3
        ws.close()

    asyncio.run(flow())


def test_stop_mid_turn_edit_cell_read_notebook_and_mid_session_set_model(server):
    info, _ = server

    async def flow():
        ws = await websocket_connect(f"ws://127.0.0.1:{info['port']}/cellmate/ws?token={info['token']}")
        await ws.read_message()  # hello
        ws.write_message(json.dumps({"type": "attach", "nb": "editnb", "path": "e.ipynb", "sessions": {}}))

        # 1) Stop a slow running tool mid-turn
        ws.write_message(json.dumps({"type": "prompt", "nb": "editnb", "turn": "tslow", "agent": "claude",
                                     "model": "fake", "text": "SLOW", "context": {}}))
        while True:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 30))
            if m["type"] == "tool":
                ws.write_message(json.dumps({"type": "stop", "nb": "editnb", "turn": "tslow"}))
                ws.write_message(json.dumps({"type": "tool_result", "nb": "editnb", "call": m["call"],
                                             "status": "interrupted", "outputs": []}))
            elif m["type"] == "done":
                assert m["status"] == "stopped", m
                break

        # 2) Mid-session set_model + edit_cell with researcher modification + JPEG output
        ws.write_message(json.dumps({
            "type": "prompt", "nb": "editnb", "turn": "tfix", "agent": "claude",
            "model": "tiny", "target": "deadbeef99",
            "text": "Fix the error in this cell.",
            "context": {"attached": [{"id": "deadbeef99", "cell_type": "code", "source": "x = 1 / 0", "outputs": []}]},
        }))
        fix_text = ""
        while True:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 30))
            if m["type"] == "text":
                fix_text += m["text"]
            elif m["type"] == "tool" and m["name"] == "edit_cell":
                ws.write_message(json.dumps({
                    "type": "tool_result", "nb": "editnb", "call": m["call"], "status": "ok",
                    "cell_id": "deadbeef99", "edited": "x = 2 / 1\nprint('user tweaked', x)",
                    "outputs": [{"output_type": "display_data", "data": {"image/jpeg": "/9j/4AAQ=="}},
                                {"output_type": "stream", "name": "stdout", "text": "user tweaked 2.0\n"}],
                }))
            elif m["type"] == "done":
                assert m["status"] == "ok"
                assert m["model_label"] == "Tiny 5"
                assert "edited your code before running it" in fix_text
                break

        # 3) read_notebook tool
        ws.write_message(json.dumps({"type": "prompt", "nb": "editnb", "turn": "tread", "agent": "claude",
                                     "text": "READ_NB", "context": {}}))
        read_text = ""
        while True:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 30))
            if m["type"] == "text":
                read_text += m["text"]
            elif m["type"] == "tool" and m["name"] == "read_notebook":
                ws.write_message(json.dumps({
                    "type": "tool_result", "nb": "editnb", "call": m["call"], "status": "ok",
                    "cells": [{"id": "deadbeef99", "cell_type": "code", "source": "x = 2", "outputs": []}],
                }))
            elif m["type"] == "done":
                assert m["status"] == "ok" and "[cell deadbeef]" in read_text
                break
        ws.close()

    asyncio.run(flow())


def test_reset_duplicate_notebook_isolation_and_scoped_agy_usage(server):
    info, _ = server

    async def flow():
        ws = await websocket_connect(f"ws://127.0.0.1:{info['port']}/cellmate/ws?token={info['token']}")
        await ws.read_message()  # hello

        # Late sessions on second attach (defends against hello beating context.ready)
        ws.write_message(json.dumps({"type": "attach", "nb": "nbA", "path": "orig.ipynb", "sessions": {}}))
        ws.write_message(json.dumps({"type": "attach", "nb": "nbA", "path": "orig.ipynb",
                                     "sessions": {"agy": "agy-fake-1"}}))
        ws.write_message(json.dumps({"type": "prompt", "nb": "nbA", "turn": "t1", "agent": "agy",
                                     "text": "hi", "context": {}}))
        agy_usage_nb = None
        while True:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 30))
            if m["type"] == "usage" and m.get("agent") == "agy":
                agy_usage_nb = m.get("nb")
            elif m["type"] == "tool":
                ws.write_message(json.dumps({"type": "tool_result", "nb": "nbA", "call": m["call"],
                                             "status": "ok", "cell_id": "aaaa1111", "outputs": []}))
            elif m["type"] == "done":
                assert m["status"] == "ok"
                break
        # Antigravity context usage is scoped to nbA, NOT broadcast into global hello
        assert agy_usage_nb == "nbA"

        ws2 = await websocket_connect(f"ws://127.0.0.1:{info['port']}/cellmate/ws?token={info['token']}")
        hello2 = json.loads(await ws2.read_message())
        assert all(u.get("agent") != "agy" for u in hello2.get("usage", []))
        ws2.close()

        # Duplicated notebook copy.ipynb opening with orig.ipynb's session ID gets isolated
        ws.write_message(json.dumps({"type": "attach", "nb": "nbCopy", "path": "copy.ipynb",
                                     "sessions": {"agy": "agy-fake-1"}}))
        cleared = False
        noticed = False
        while not (cleared and noticed):
            m = json.loads(await asyncio.wait_for(ws.read_message(), 10))
            if m.get("nb") == "nbCopy" and m["type"] == "session" and m["agent"] == "agy" and m["id"] is None:
                cleared = True
            if m.get("nb") == "nbCopy" and m["type"] == "notice" and "copy" in m["text"]:
                noticed = True

        # Resetting nbA clears its session and zeroes its agy context usage
        ws.write_message(json.dumps({"type": "reset", "nb": "nbA"}))
        got_reset_session = False
        got_zero_usage = False
        while not (got_reset_session and got_zero_usage):
            m = json.loads(await asyncio.wait_for(ws.read_message(), 10))
            if m.get("nb") == "nbA" and m["type"] == "session" and m["agent"] == "agy" and m["id"] is None:
                got_reset_session = True
            if m.get("nb") == "nbA" and m["type"] == "usage" and m["agent"] == "agy" and m["context_used"] == 0:
                got_zero_usage = True
        ws.close()

    asyncio.run(flow())


def test_workbench_multimodal_thoughts_tools_notes_and_verify(server):
    info, proj = server
    (proj / "src").mkdir(exist_ok=True)
    (proj / "src" / "model.py").write_text("class Net: pass\n")

    async def flow():
        ws = await websocket_connect(f"ws://127.0.0.1:{info['port']}/cellmate/ws?token={info['token']}")
        hello = json.loads(await ws.read_message())
        assert "notes" in hello and "notebooks" in hello

        # Request project files list for @-mentions
        ws.write_message(json.dumps({"type": "files"}))
        files_msg = None
        while files_msg is None:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 10))
            if m["type"] == "files":
                files_msg = m
        assert "src/model.py" in files_msg["files"]

        ws.write_message(json.dumps({"type": "attach", "nb": "wb1", "path": "exp.ipynb", "sessions": {}}))
        ws.write_message(json.dumps({
            "type": "prompt",
            "nb": "wb1",
            "turn": "tw1",
            "agent": "claude",
            "text": "WORKBENCH experiment",
            "verify": True,
            "images": [{"media_type": "image/png", "data": "iVBORw0KGgo="}],
            "context": {"gpu": "NVIDIA H100 — 4.0 / 80.0 GB"},
        }))

        thoughts = ""
        text = ""
        notes_broadcast = None
        while True:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 30))
            if m["type"] == "thought":
                thoughts += m["text"]
            elif m["type"] == "text":
                text += m["text"]
            elif m["type"] == "notes":
                notes_broadcast = m
            elif m["type"] == "tool":
                if m["name"] == "ask_researcher":
                    ws.write_message(json.dumps({"type": "tool_result", "nb": "wb1", "call": m["call"],
                                                 "status": "ok", "answer": "cosine"}))
                elif m["name"] == "check_reproducibility":
                    ws.write_message(json.dumps({
                        "type": "tool_result", "nb": "wb1", "call": m["call"], "status": "ok",
                        "cells": [{"id": "c1111111", "cell_type": "code", "execution_count": 1,
                                   "source": "y = ghost_x + 1"}],
                        "kernel_vars": ["ghost_x"],
                        "stale_ids": [],
                    }))
                else:
                    ws.write_message(json.dumps({"type": "tool_result", "nb": "wb1", "call": m["call"],
                                                 "status": "ok", "cell_id": "abcd1234"}))
            elif m["type"] == "done":
                assert m["status"] == "ok", m
                break

        assert "Inspecting kernel context" in thoughts
        assert "IMAGES=1" in text
        assert "Researcher answered: cosine" in text
        assert "Markdown cell inserted" in text
        assert "Cell moved" in text
        assert "Cell deleted" in text
        assert "Recorded finding" in text and ".cellmate/notes.md" in text
        assert "ghost variable `ghost_x`" in text
        assert "VERIFY=True" in text
        assert notes_broadcast is not None and "Cosine schedule converged 2x faster" in notes_broadcast["text"]
        assert (proj / ".cellmate" / "notes.md").is_file()

        # Test WebSocket audit, export (md & py), and fork endpoints
        nb_sample = {
            "cells": [{"id": "a1b2c3d4", "cell_type": "code", "execution_count": 1,
                       "metadata": {}, "outputs": [], "source": ["seed = 7\nx = seed * 2"]},
                      {"id": "e5f60718", "cell_type": "code", "execution_count": 2,
                       "metadata": {}, "outputs": [], "source": ["y = x + 1"]}],
            "metadata": {"cellmate": {"sessions": {"claude": "claude-s1"}}},
            "nbformat": 4, "nbformat_minor": 5,
        }
        ws.write_message(json.dumps({"type": "audit", "nb": "wb1", "cells": nb_sample["cells"],
                                     "kernel_vars": ["seed", "x", "y"], "stale_ids": []}))
        ws.write_message(json.dumps({"type": "export", "nb": "wb1", "format": "md", "notebook": nb_sample}))
        ws.write_message(json.dumps({"type": "export", "nb": "wb1", "format": "py", "notebook": nb_sample}))
        ws.write_message(json.dumps({"type": "fork", "nb": "wb1", "cell_id": "a1b2c3d4",
                                     "name": "exp-branch", "notebook": nb_sample}))
        got_audit, exported_paths, forked_path = None, set(), None
        while not (got_audit and len(exported_paths) == 2 and forked_path):
            m = json.loads(await asyncio.wait_for(ws.read_message(), 10))
            if m["type"] == "audit_result":
                got_audit = m
            elif m["type"] == "exported":
                exported_paths.add(m["rel_path"])
            elif m["type"] == "forked":
                forked_path = m["path"]
        assert got_audit["clean"] is True
        assert exported_paths == {"exp-report.md", "exp.py"}
        assert forked_path == "exp-branch.ipynb"
        forked_json = json.loads((proj / "exp-branch.ipynb").read_text())
        assert len(forked_json["cells"]) == 1
        assert "sessions" not in forked_json["metadata"]["cellmate"]
        assert forked_json["metadata"]["cellmate"]["forked_from"]["path"] == "exp.ipynb"

        # Also check multimodal + thinking on Antigravity
        ws.write_message(json.dumps({
            "type": "prompt",
            "nb": "wb1",
            "turn": "tw2",
            "agent": "agy",
            "text": "check plot",
            "images": [{"media_type": "image/png", "data": "iVBORw0KGgo="},
                       {"media_type": "image/jpeg", "data": "/9j/4AAQ=="}],
            "context": {},
        }))
        agy_thoughts = ""
        agy_text = ""
        while True:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 30))
            if m["type"] == "thought":
                agy_thoughts += m["text"]
            elif m["type"] == "text":
                agy_text += m["text"]
            elif m["type"] == "tool":
                ws.write_message(json.dumps({"type": "tool_result", "nb": "wb1", "call": m["call"],
                                             "status": "ok", "cell_id": "ef001122", "outputs": []}))
            elif m["type"] == "done":
                assert m["status"] == "ok", m
                break
        assert "Checking data schema" in agy_thoughts
        assert "IMAGES=2" in agy_text
        ws.close()

    asyncio.run(flow())


def test_antigravity_account_quota_tier_and_general_research_chat(server):
    info, _ = server

    async def flow():
        ws = await websocket_connect(f"ws://127.0.0.1:{info['port']}/cellmate/ws?token={info['token']}")
        hello = json.loads(await ws.read_message())

        # Trigger explicit quota refresh and verify Antigravity 5h/weekly buckets arrive
        ws.write_message(json.dumps({"type": "usage_refresh"}))
        quota = next((u for u in hello.get("usage", []) if u.get("agent") == "agy_quota"), None)
        while quota is None:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 10))
            if m.get("type") == "usage" and m.get("agent") == "agy_quota":
                quota = m
        assert quota["five_hour"] == 0.56
        assert quota["weekly"] == 0.38
        assert len(quota["groups"]) == 2

        # Attach an active notebook so Research Chat can peek & read_notebook read-only
        ws.write_message(json.dumps({"type": "attach", "nb": "nbChat", "path": "study.ipynb", "sessions": {}}))
        ws.write_message(json.dumps({"type": "chat_attach", "chat": "main"}))
        hist0 = None
        while hist0 is None:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 10))
            if m.get("type") == "chat_history":
                hist0 = m
        assert hist0["messages"] == []

        # Warm Antigravity from Chat and verify tier ("Google AI Pro") enriches agy_quota
        ws.write_message(json.dumps({"type": "chat_warm", "chat": "main", "agent": "agy"}))
        tiered_quota = None
        while tiered_quota is None:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 15))
            if m.get("type") == "usage" and m.get("agent") == "agy_quota" and m.get("tier"):
                tiered_quota = m
        assert tiered_quota["tier"] == "Google AI Pro"

        # Send a Research Chat prompt with active notebook context attached
        ws.write_message(json.dumps({
            "type": "chat_prompt",
            "chat": "main",
            "turn": "ct1",
            "agent": "claude",
            "nb": "nbChat",
            "text": "CHAT_CHECK inspect x_arr distribution",
            "context": {"variables": "- x_arr: ndarray shape=(128, 16) dtype=float32"},
        }))
        chat_reply = ""
        chat_thought = ""
        chat_acts = []
        ro_tools = []
        while True:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 30))
            if m.get("type") == "chat_text":
                chat_reply += m["text"]
            elif m.get("type") == "chat_thought":
                chat_thought += m["text"]
            elif m.get("type") == "chat_activity":
                chat_acts.append(m["title"])
            elif m.get("type") == "tool":
                ro_tools.append((m["name"], m.get("chat_ro")))
                if m["name"] == "peek":
                    ws.write_message(json.dumps({
                        "type": "tool_result", "nb": "nbChat", "call": m["call"], "status": "ok",
                        "outputs": [{"output_type": "stream", "name": "stdout", "text": "(128, 16)\n"}],
                    }))
                elif m["name"] == "read_notebook":
                    ws.write_message(json.dumps({
                        "type": "tool_result", "nb": "nbChat", "call": m["call"], "status": "ok",
                        "cells": [{"id": "feedface", "cell_type": "code", "source": "x_arr = np.zeros((128, 16))", "outputs": []}],
                    }))
            elif m.get("type") == "chat_done":
                assert m["status"] == "ok", m
                break

        assert "Inspecting kernel context" in chat_thought
        assert "CHAT_TOOLS=peek,read_notebook" in chat_reply
        assert "MUTATE_BLOCKED=True" in chat_reply
        assert "(128, 16)" in chat_reply
        assert "[cell feedface]" in chat_reply
        assert "CTX=True" in chat_reply
        assert ro_tools == [("peek", True), ("read_notebook", True)]
        assert any("peeked at" in a for a in chat_acts)

        # Re-attaching chat replays conversation history; chat_reset clears it
        ws.write_message(json.dumps({"type": "chat_attach", "chat": "main"}))
        replayed = None
        while replayed is None:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 10))
            if m.get("type") == "chat_history":
                replayed = m
        assert len(replayed["messages"]) == 2
        assert replayed["messages"][0]["role"] == "user"
        assert replayed["messages"][1]["role"] == "assistant"

        ws.write_message(json.dumps({"type": "chat_reset", "chat": "main"}))
        cleared = None
        while cleared is None:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 10))
            if m.get("type") == "chat_history":
                cleared = m
        assert cleared["messages"] == []
        ws.close()

    asyncio.run(flow())


def test_multitab_chat_promote_and_notebook_checkpoints_roundtrip(server):
    info, proj = server

    async def flow():
        ws = await websocket_connect(f"ws://127.0.0.1:{info['port']}/cellmate/ws?token={info['token']}")
        hello = json.loads(await ws.read_message())
        assert "chat_tabs" in hello and hello["chat_tabs"]["active"] == "main"

        # 1. Create a second chat tab, send a prompt (auto-titles tab), rename, and promote to .ipynb
        ws.write_message(json.dumps({"type": "chat_new"}))
        new_cid = None
        while new_cid is None:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 10))
            if m.get("type") == "chat_tabs" and m["active"] != "main":
                new_cid = m["active"]

        ws.write_message(json.dumps({"type": "attach", "nb": "nbCkpt", "path": "ablation.ipynb", "sessions": {}}))
        ws.write_message(json.dumps({
            "type": "chat_prompt",
            "chat": new_cid,
            "turn": "ct_prom",
            "agent": "claude",
            "nb": "nbCkpt",
            "text": "CHAT_CHECK derive z_score normalization",
            "context": {"variables": "- x_arr: ndarray shape=(32, 8)"},
        }))
        auto_titled = None
        while True:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 30))
            if m.get("type") == "chat_tabs":
                tab_meta = next((t for t in m["tabs"] if t["id"] == new_cid), None)
                if tab_meta and tab_meta["title"] != "Chat 2":
                    auto_titled = tab_meta["title"]
            elif m.get("type") == "tool":
                ws.write_message(json.dumps({
                    "type": "tool_result", "nb": "nbCkpt", "call": m["call"], "status": "ok",
                    "outputs": [{"output_type": "stream", "name": "stdout", "text": "(32, 8)\n"}],
                    "cells": [],
                }))
            elif m.get("type") == "chat_done":
                assert m["status"] == "ok", m
                break
        assert auto_titled is not None

        # Rename chat tab and promote to a clean runnable notebook
        ws.write_message(json.dumps({"type": "chat_rename", "chat": new_cid, "title": "Z-Score Study"}))
        ws.write_message(json.dumps({"type": "chat_promote", "chat": new_cid, "nb": "nbCkpt"}))
        promoted_path = None
        while promoted_path is None:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 10))
            if m.get("type") == "chat_promoted":
                promoted_path = m["path"]
        assert promoted_path.endswith("z-score-study.ipynb")
        promoted_nb = json.loads((proj / promoted_path).read_text())
        assert any(c["cell_type"] == "code" and "z_score =" in c["source"] for c in promoted_nb["cells"])

        # 2. Notebook checkpoints: save v1, restore v1 (auto-saves "Before restore" v2), and fork checkpoint
        nb_v1 = {"cells": [{"id": "c111", "cell_type": "code", "source": "lr = 1e-3", "outputs": []}],
                 "metadata": {}, "nbformat": 4, "nbformat_minor": 5}
        nb_v2 = {"cells": [{"id": "c111", "cell_type": "code", "source": "lr = 5e-5", "outputs": []},
                           {"id": "c222", "cell_type": "code", "source": "wd = 0.1", "outputs": []}],
                 "metadata": {}, "nbformat": 4, "nbformat_minor": 5}

        ws.write_message(json.dumps({
            "type": "checkpoint_save", "nb": "nbCkpt", "label": "Baseline LR", "kind": "manual", "notebook": nb_v1,
        }))
        saved_id = None
        while saved_id is None:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 10))
            if m.get("type") == "checkpoints" and m.get("saved"):
                saved_id = m["saved"]["id"]

        ws.write_message(json.dumps({
            "type": "checkpoint_restore", "nb": "nbCkpt", "id": saved_id, "current_notebook": nb_v2,
        }))
        restored = None
        while restored is None:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 10))
            if m.get("type") == "checkpoint_data":
                restored = m
        assert restored["notebook"]["cells"][0]["source"] == "lr = 1e-3"
        # "Before restore" safety snapshot was automatically saved!
        assert any(c["kind"] == "before_restore" for c in restored["checkpoints"])

        ws.write_message(json.dumps({"type": "checkpoint_fork", "nb": "nbCkpt", "id": saved_id}))
        ckpt_fork = None
        while ckpt_fork is None:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 10))
            if m.get("type") == "forked":
                ckpt_fork = m["path"]
        assert (proj / ckpt_fork).is_file()
        ws.close()

    asyncio.run(flow())


def test_module_tools_extract_symbol_injection_and_file_undo(server):
    info, proj = server
    (proj / "src").mkdir(exist_ok=True)
    (proj / "src" / "existing.py").write_text("SCALE = 1.0\n\ndef scale_vec(x):\n    return x * SCALE\n")

    async def flow():
        ws = await websocket_connect(f"ws://127.0.0.1:{info['port']}/cellmate/ws?token={info['token']}")
        hello = json.loads(await ws.read_message())
        assert any(m["path"] == "src/existing.py" for m in hello.get("modules", []))

        ws.write_message(json.dumps({"type": "attach", "nb": "nbMod", "path": "2026-12-22.ipynb", "sessions": {}}))
        ws.write_message(json.dumps({
            "type": "prompt",
            "nb": "nbMod",
            "turn": "tm1",
            "agent": "claude",
            "text": "MODULE_FLOW using @src/existing.py:scale_vec",
            "context": {},
        }))
        reply = ""
        mod_events = []
        while True:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 30))
            if m.get("type") == "text":
                reply += m["text"]
            elif m.get("type") == "module_event":
                mod_events.append(m)
            elif m.get("type") == "tool" and m["name"] == "approve_module":
                assert m["args"]["path"] == "src/existing.py"
                ws.write_message(json.dumps({"type": "tool_result", "nb": "nbMod", "call": m["call"], "status": "ok"}))
            elif m.get("type") == "done":
                assert m["status"] == "ok", m
                break

        assert "SYN_BLOCKED=True" in reply
        assert "SYM_INJECTED=True" in reply
        assert (proj / "src" / "metrics.py").is_file()
        assert "SCALE = 2.5" in (proj / "src" / "existing.py").read_text()
        assert [(e["path"], e["action"]) for e in mod_events] == [
            ("src/metrics.py", "created"),
            ("src/existing.py", "updated"),
        ]

        # Test WebSocket 1-click extract_module to companion helpers/ file
        ws.write_message(json.dumps({
            "type": "extract_module",
            "nb": "nbMod",
            "cells": [
                {"id": "c_imp", "cell_type": "code", "source": "import math\nFACTOR = 2.0"},
                {"id": "c_fn", "cell_type": "code", "source": "def boost(v):\n    return math.sqrt(v) * FACTOR\nout = boost(9)"},
            ],
            "target_ids": ["c_fn"],
            "dest_path": "",  # defaults to companion_module_path("2026-12-22.ipynb")
        }))
        extracted = None
        while extracted is None:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 10))
            if m.get("type") == "module_extracted":
                extracted = m
        assert extracted["rel_path"] == "helpers/nb_2026_12_22_helpers.py"
        assert extracted["replacement_code"] == "from helpers.nb_2026_12_22_helpers import boost\n\nout = boost(9)"
        assert (proj / "helpers" / "nb_2026_12_22_helpers.py").is_file()

        # Test module_revert (Undo removes created src/metrics.py and restores src/existing.py)
        ws.write_message(json.dumps({
            "type": "module_revert",
            "nb": "nbMod",
            "edits": [
                {"path": e["path"], "existed": e["existed"], "before": e["before"]}
                for e in mod_events
            ],
        }))
        reverted = None
        while reverted is None:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 10))
            if m.get("type") == "modules_reverted":
                reverted = m
        assert not (proj / "src" / "metrics.py").exists()
        assert "SCALE = 1.0" in (proj / "src" / "existing.py").read_text()
        ws.close()

    asyncio.run(flow())


def test_rewind_purges_agent_context_in_chat_and_notebook(server):
    info, proj = server

    async def flow():
        ws = await websocket_connect(f"ws://127.0.0.1:{info['port']}/cellmate/ws?token={info['token']}")
        json.loads(await ws.read_message())  # hello

        async def until(pred, timeout=30):
            deadline = time.monotonic() + timeout
            while True:
                m = json.loads(await asyncio.wait_for(ws.read_message(), max(1.0, deadline - time.monotonic())))
                if m.get("type") == "tool":  # chat has no notebook here: decline anything that gets through
                    ws.write_message(json.dumps({"type": "tool_result", "nb": m.get("nb"), "call": m["call"],
                                                 "status": "failed", "note": "no notebook"}))
                if pred(m):
                    return m

        async def chat_turn(turn, text):
            ws.write_message(json.dumps({"type": "chat_prompt", "chat": "main", "turn": turn,
                                         "agent": "claude", "text": text}))
            reply = ""
            while True:
                m = await until(lambda m: m.get("type") in ("chat_text", "chat_done"))
                if m["type"] == "chat_text":
                    reply += m.get("text", "")
                else:
                    assert m["status"] == "ok", m
                    return reply

        await chat_turn("c1", "KEEP_ME what is label smoothing")
        await chat_turn("c2", "DROP_ME a dead-end idea")

        # Edit & rewind from the second message: history keeps only the first exchange,
        # and the removed prompt comes back for editing.
        ws.write_message(json.dumps({"type": "chat_rewind", "chat": "main", "turn": "c2", "edit": True}))
        hist = await until(lambda m: m.get("type") == "chat_history")
        assert [x["turn"] for x in hist["messages"]] == ["c1", "c1"]
        edit = await until(lambda m: m.get("type") == "chat_rewound_edit")
        assert edit["text"] == "DROP_ME a dead-end idea"

        # The next turn runs in a fresh agent session seeded with only the kept transcript.
        reply = await chat_turn("c3", "REWIND_ECHO after rewind")
        assert "PRIOR=True" in reply and "KEPT=True" in reply and "DROPPED=False" in reply

        # Notebook: after a rewind the frontend resets the session and flags the next turn.
        ws.write_message(json.dumps({"type": "attach", "nb": "nbRw", "path": "rw.ipynb", "sessions": {}}))
        ws.write_message(json.dumps({"type": "reset", "nb": "nbRw"}))
        ws.write_message(json.dumps({"type": "prompt", "nb": "nbRw", "turn": "t1", "agent": "claude",
                                     "text": "REWIND_ECHO notebook", "context": {"rewound": True}}))
        reply = ""
        while True:
            m = await until(lambda m: m.get("nb") == "nbRw" and m.get("type") in ("text", "done"))
            if m["type"] == "text":
                reply += m["text"]
            else:
                assert m["status"] == "ok", m
                break
        assert "REWOUND=True" in reply and "CLEANED=False" in reply and "CLEANUP_REQ=False" in reply

        async def nb_turn(nb, turn, **extra):
            ws.write_message(json.dumps({"type": "prompt", "nb": nb, "turn": turn, "agent": "claude",
                                         "text": "REWIND_ECHO notebook", **extra}))
            out = ""
            while True:
                m = await until(lambda m: m.get("nb") == nb and m.get("type") in ("text", "done"))
                if m["type"] == "text":
                    out += m["text"]
                else:
                    assert m["status"] == "ok", m
                    return out

        # /clean: the clean-up instructions ride along with the request...
        ws.write_message(json.dumps({"type": "attach", "nb": "nbCl", "path": "cl.ipynb", "sessions": {}}))
        reply = await nb_turn("nbCl", "t1", cleanup=True)
        assert "CLEANUP_REQ=True" in reply and "CLEANED=False" in reply
        # ...and afterwards the fresh conversation is told the notebook was cleaned up.
        ws.write_message(json.dumps({"type": "reset", "nb": "nbCl"}))
        reply = await nb_turn("nbCl", "t2", context={"cleaned": True})
        assert "CLEANED=True" in reply and "REWOUND=False" in reply and "CLEANUP_REQ=False" in reply
        ws.close()

    asyncio.run(flow())


def test_project_memory_runs_findings_search_and_digest(server):
    info, proj = server

    async def flow():
        ws = await websocket_connect(f"ws://127.0.0.1:{info['port']}/cellmate/ws?token={info['token']}")
        json.loads(await ws.read_message())  # hello

        async def turn(tid, text_in, evidence_reply=None):
            ws.write_message(json.dumps({"type": "prompt", "nb": "mem1", "turn": tid, "agent": "claude",
                                         "text": text_in, "context": {}}))
            text, asked = "", []
            while True:
                m = json.loads(await asyncio.wait_for(ws.read_message(), 30))
                if m["type"] == "text":
                    text += m["text"]
                elif m["type"] == "tool":
                    asked.append(m)
                    reply = {"status": "ok", "cell_id": "ab12cd34"}
                    if m["name"] == "finding_evidence":
                        reply = evidence_reply
                    ws.write_message(json.dumps({"type": "tool_result", "nb": "mem1", "call": m["call"], **reply}))
                elif m["type"] == "done":
                    assert m["status"] == "ok", m
                    return text, asked

        ws.write_message(json.dumps({"type": "attach", "nb": "mem1", "path": "exp.ipynb", "sessions": {}}))
        text, asked = await turn("m1", "MEMORY_FLOW", {
            "status": "ok", "evidence": [{"cell_id": "ev111111", "count": 7, "hash": "h1", "num": 3}],
            "missing": ["nope0000"]})
        assert "Logged run" in text and "BAD=True" in text
        ev = [m for m in asked if m["name"] == "finding_evidence"]
        assert ev and ev[0]["args"]["cell_ids"] == ["ev111111", "nope0000"]
        assert "No cell with id nope0000" in text
        assert "SEARCH=" in text and "[finding]" in text and "[run]" in text

        runs = [json.loads(l) for l in (proj / ".cellmate" / "runs.jsonl").read_text().splitlines()]
        assert runs[0]["config"] == {"lr": 3e-4, "opt.name": "adamw"}
        assert runs[0]["cell_id"] == "" and runs[0]["notebook"] == "exp.ipynb"
        finds = [json.loads(l) for l in (proj / ".cellmate" / "findings.jsonl").read_text().splitlines()]
        assert finds[0]["evidence"][0]["count"] == 7 and finds[1]["kind"] == "ruled_out"
        notes = (proj / ".cellmate" / "notes.md").read_text()
        assert "AdamW beats SGD by 3 points (evidence: exp.ipynb [7])" in notes
        assert "Ruled out: Label smoothing does not help" in notes

        # the Drawer's view, and the browser reporting that the evidence changed
        ws.write_message(json.dumps({"type": "memory_get"}))
        while True:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 10))
            if m["type"] == "memory":
                break
        assert len(m["runs"]) == 1 and len(m["findings"]) == 2
        ws.write_message(json.dumps({"type": "finding_status", "updates": {finds[0]["id"]: "changed"}}))
        while True:
            m = json.loads(await asyncio.wait_for(ws.read_message(), 10))
            if m["type"] == "memory":
                break
        assert m["findings"][0]["status"] == "changed"

        # a new conversation starts with the digest
        ws.write_message(json.dumps({"type": "reset", "nb": "mem1"}))
        await asyncio.sleep(0.3)
        text, _ = await turn("m2", "MEMORY_ECHO")
        assert "MEMORY=True" in text and "BEST=True" in text and "RULED=True" in text and "FLAG=True" in text
        ws.close()

    asyncio.run(flow())


def test_mcp_token_stays_out_of_the_log_and_the_log_is_private(server):
    info, _ = server
    import stat
    import urllib.error
    import urllib.request
    secret = "deadbeef" * 4
    try:
        urllib.request.urlopen(f"http://127.0.0.1:{info['port']}/cellmate/mcp/{secret}", timeout=5)
    except urllib.error.HTTPError as e:
        assert e.code == 405
    time.sleep(0.5)
    log = Path(info["log"])
    text = log.read_text()
    assert "/cellmate/mcp/<token>" in text and secret not in text
    assert stat.S_IMODE(log.stat().st_mode) == 0o600
    assert stat.S_IMODE(log.parent.stat().st_mode) == 0o700
