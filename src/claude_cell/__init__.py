"""claude-cell: a research notebook with Claude Code and Antigravity built into JupyterLab.

`cnb` (see cli.py) opens a new notebook in the current folder. The JupyterLab
extension adds a composer to every notebook; requests and the agent's work go
into the notebook as cells. The server extension (server/) runs the agents.

The older cell magics (%%claude, %%agy) are still available with
`%load_ext claude_cell` in any IPython kernel.
"""

__version__ = "0.3.0"


def _jupyter_labextension_paths():
    return [{"src": "labextension", "dest": "claude-cell"}]


def _jupyter_server_extension_points():
    return [{"module": "claude_cell.server"}]


def load_ipython_extension(ipython):
    from .magics import load_ipython_extension as load
    load(ipython)
