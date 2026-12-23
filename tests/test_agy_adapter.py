"""The Antigravity adapter against the fake `agy`: Stop while the session is still starting."""
import asyncio
import os
from pathlib import Path

from cellmate.server.agents import agy

FAKES = Path(__file__).parent / "fakes"


def test_stop_while_starting_never_sends_the_prompt(monkeypatch, tmp_path):
    monkeypatch.setenv("PATH", f"{FAKES}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setenv("FAKE_AGY_START_SECS", "1.5")

    async def go():
        a = agy.Antigravity(str(tmp_path), "http://127.0.0.1:9/cellmate/mcp/x", "system")
        events = []
        turn = asyncio.ensure_future(a.turn("hello", emit=events.append))
        await asyncio.sleep(0.5)  # agy is still creating the session
        await a.stop()
        res = await asyncio.wait_for(turn, 10)
        await a.close()
        return res, events

    res, events = asyncio.run(go())
    assert res["status"] == "stopped"
    assert not [e for e in events if e.get("type") == "text"]
