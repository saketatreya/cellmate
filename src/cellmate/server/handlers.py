"""The browser side: one WebSocket per JupyterLab window, and /cellmate/open
(used by `cm` to open a notebook in a window that's already open)."""
from __future__ import annotations

import asyncio
import json
import logging

from jupyter_core.utils import ensure_async
from jupyter_server.auth.decorator import ws_authenticated
from jupyter_server.base.handlers import APIHandler, JupyterHandler
from jupyter_server.base.websocket import WebSocketMixin
from tornado import web, websocket

log = logging.getLogger("cellmate")


class WindowSocket(WebSocketMixin, websocket.WebSocketHandler, JupyterHandler):
    auth_resource = "kernels"

    @property
    def max_message_size(self):
        # whole notebooks (checkpoints, export, fork) and PDF uploads travel over this socket;
        # tornado's default of 10 MiB drops the connection on figure-heavy notebooks
        return 512 * 1024 * 1024

    def initialize(self, hub):
        self.hub = hub

    @ws_authenticated
    async def get(self, *args, **kwargs):
        user = self.current_user
        if not await ensure_async(self.authorizer.is_authorized(self, user, "execute", "kernels")):
            raise web.HTTPError(403)
        res = super().get(*args, **kwargs)
        if res is not None:
            await res

    def open(self, *args, **kwargs):
        super().open(*args, **kwargs)
        self.hub.window_opened(self)

    def on_message(self, raw):
        try:
            msg = json.loads(raw)
        except ValueError:
            return
        task = asyncio.ensure_future(self.hub.dispatch(self, msg))
        task.add_done_callback(_log_failure)

    def on_close(self):
        self.hub.window_closed(self)

    def send(self, msg: dict):
        try:
            self.write_message(json.dumps(msg))
        except websocket.WebSocketClosedError:
            pass


def _log_failure(task):
    if not task.cancelled() and task.exception() is not None:
        log.error("cellmate: %r", task.exception(), exc_info=task.exception())


class OpenHandler(APIHandler):
    def initialize(self, hub):
        self.hub = hub

    @web.authenticated
    async def post(self):
        body = self.get_json_body() or {}
        path = body.get("path")
        if not isinstance(path, str):
            raise web.HTTPError(400)
        self.finish(json.dumps({"opened": await self.hub.open_in_window(path)}))
