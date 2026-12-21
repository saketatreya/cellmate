"""Agent adapters. Each runs one conversation for one notebook and turns its CLI's
event stream into a common set of events, passed to emit():

    {"type": "text", "text": ...}            assistant text (becomes a note cell)
    {"type": "thought", "text": ...}         model reasoning / thinking chunk
    {"type": "break"}                         a tool call starts: end the current note
    {"type": "activity", "title": ..., "warn": bool}   a built-in tool (read a file ...)
    {"type": "session", "id": ...}            conversation id, saved in the notebook
    {"type": "usage", ...}                    plan usage / context size
    {"type": "notice", "text": ...}           something the researcher should know

turn() returns {"status": "ok"|"error"|"stopped", "error": str|None, "model": str|None}.
"""
import os

_SESSION_VARS = ("SESSION", "MESSAGING", "ENTRYPOINT", "CHILD", "BRIDGE", "EXECPATH",
                 "ATTENDED", "STARTER", "COREDUMP")


def child_env() -> dict:
    """Environment for agent CLIs, minus variables that would tie them to a Claude
    Code session the notebook server happened to be started from."""
    env = {}
    for k, v in os.environ.items():
        if k in ("CLAUDECODE", "CLAUDE_PID", "AI_AGENT"):
            continue
        if k.startswith("CLAUDE_CODE_") and any(s in k for s in _SESSION_VARS):
            continue
        env[k] = v
    env["MCP_TOOL_TIMEOUT"] = str(7 * 24 * 3600 * 1000)  # long-running cells are normal
    return env


class AgentError(Exception):
    pass
