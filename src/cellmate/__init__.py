"""cellmate: a research notebook in JupyterLab with a coding agent built in (Claude Code or Antigravity, on your own subscriptions).

`cm` (see cli.py) opens a new notebook in the current folder. The JupyterLab
extension adds a composer to every notebook; requests and the agent's work go
into the notebook as cells. The server extension (server/) runs the agents.

The older cell magics (%%claude, %%agy) are still available with
`%load_ext cellmate` in any IPython kernel.
"""

__version__ = "0.3.0"


def _jupyter_labextension_paths():
    return [{"src": "labextension", "dest": "cellmate"}]


def _jupyter_server_extension_points():
    return [{"module": "cellmate.server"}]


def load_ipython_extension(ipython):
    from .magics import load_ipython_extension as load
    load(ipython)
