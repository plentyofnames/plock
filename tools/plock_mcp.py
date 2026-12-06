#!/usr/bin/env python3
"""Plock MCP server — lets a Claude Code session read and edit patterns in Plock.

Claude Code starts this over stdio (see .mcp.json).  It also listens on
ws://127.0.0.1:8766 for the Plock page: switch on "Claude" in Plock (local copy or studio page) and
the page connects.  Each tool call is forwarded to the page's window.Plock API
and the page's answer is returned.

What it can do: read patterns (open or loaded slots), fetch slots from the
Rytm, apply edit ops (each one an undo step in Plock), select slots, undo/redo.
What it can't do: write to the Rytm — sending and writing stay buttons the
user clicks in Plock.

Requirements: mcp>=2, websockets>=13 (in the `claude` conda env).
Port: PLOCK_BRIDGE_PORT (default 8766; the page reads localStorage
'plock.bridge.port').  Only connections from Plock's own origins are accepted.
"""

from __future__ import annotations

import asyncio
import itertools
import json
import os
import re
import sys
from http import HTTPStatus
from typing import Any

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from websockets.asyncio.server import ServerConnection, serve

PORT = int(os.environ.get("PLOCK_BRIDGE_PORT", "8766"))
CALL_TIMEOUT = 120.0  # fetching a whole bank from the Rytm can take a while

# Origins allowed to connect: local copies served over http (any port) and
# the published site.  A page opened straight from disk is not accepted: its
# Origin is "null", which any website can send too (sandboxed iframe, data:
# URL), so it would let any page pose as Plock and answer the tool calls.
ALLOWED_ORIGIN = re.compile(
    r"^(https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?|https://plentyofnam\.es|https://plentyofnames\.github\.io)$"
)


def log(*args: Any) -> None:
    # stdout is the MCP channel — everything else goes to stderr.
    print("[plock-mcp]", *args, file=sys.stderr, flush=True)


class Bridge:
    """The one connected Plock page and the calls waiting for its answers."""

    def __init__(self) -> None:
        self.page: ServerConnection | None = None
        self.pending: dict[int, asyncio.Future] = {}
        self.ids = itertools.count(1)
        self.listening = False
        self.listen_error: str | None = None

    async def call(self, method: str, params: dict | None = None) -> Any:
        if self.page is None:
            if not self.listening:
                raise ToolError(
                    f"The Plock bridge isn't listening on port {PORT} ({self.listen_error}). "
                    "Another Claude session may already be running it."
                )
            raise ToolError(
                "Plock isn't connected. Ask the user to open Plock (http://localhost:8765/plock.html "
                "or the password-protected studio.html) and click the 'Claude' button in the toolbar."
            )
        cid = next(self.ids)
        fut = asyncio.get_running_loop().create_future()
        self.pending[cid] = fut
        try:
            await self.page.send(json.dumps({"id": cid, "method": method, "params": params or {}}))
            return await asyncio.wait_for(fut, CALL_TIMEOUT)
        except asyncio.TimeoutError:
            raise ToolError(f"Plock didn't answer '{method}' within {CALL_TIMEOUT:.0f}s") from None
        finally:
            self.pending.pop(cid, None)

    async def handler(self, conn: ServerConnection) -> None:
        if self.page is not None:
            log("a new Plock page connected; replacing the previous one")
            await self.page.close()
        self.page = conn
        log("Plock connected")
        try:
            async for raw in conn:
                try:
                    msg = json.loads(raw)
                except ValueError:
                    continue
                fut = self.pending.get(msg.get("id")) if isinstance(msg, dict) else None
                if fut is None or fut.done():
                    continue
                if "error" in msg:
                    fut.set_exception(ToolError(str(msg["error"])))
                else:
                    fut.set_result(msg.get("result"))
        finally:
            if self.page is conn:
                self.page = None
                log("Plock disconnected")
                for fut in self.pending.values():
                    if not fut.done():
                        fut.set_exception(ToolError("Plock disconnected"))


bridge = Bridge()


def check_origin(conn: ServerConnection, request: Any):
    origin = request.headers.get("Origin")
    if origin is None or not ALLOWED_ORIGIN.match(origin):
        log("refused connection from origin", origin)
        return conn.respond(HTTPStatus.FORBIDDEN, "origin not allowed\n")
    return None


mcp = MCPServer(
    name="plock",
    instructions=(
        "Tools for Plock, a browser pattern editor for the Elektron Analog Rytm. "
        "Start with plock_status; read patterns with plock_describe; change them with plock_apply "
        "(JSON ops — call plock_help for the vocabulary). Edits happen in the browser, each is an "
        "undo step the user can see. These tools never write to the Rytm: after editing, tell the "
        "user which slots changed and that they write them with Plock's Write buttons (to a test "
        "bank first if they like). Use plock_select to pre-select the slots for that."
    ),
)


@mcp.tool()
async def plock_status() -> dict:
    """What Plock has open: the open slot, loaded slots (edited or not), selection, whether the Rytm is connected."""
    return await bridge.call("status")


@mcp.tool()
async def plock_help() -> dict:
    """The edit-op vocabulary for plock_apply, slot/track/step naming, and editing rules."""
    return await bridge.call("help")


@mcp.tool()
async def plock_describe(slot: str | None = None) -> dict:
    """Readable JSON of one pattern: settings, tracks and every step with a trig or locks.

    slot: "A01"–"H16", "WB" (workbuffer) or omit for the pattern open in Plock. Must be loaded
    (open it or fetch it first). Steps are 1-based; values use the names plock_apply accepts.
    """
    return await bridge.call("describe", {"slot": slot})


@mcp.tool()
async def plock_open(slot: str) -> dict:
    """Open a slot in Plock's editor (fetching it from the Rytm if needed), so the user sees it."""
    return await bridge.call("open", {"slot": slot})


@mcp.tool()
async def plock_fetch(slots: list[str]) -> dict:
    """Read stored patterns from the connected Rytm into Plock (read only; slots with unsaved local edits are kept)."""
    return await bridge.call("fetch", {"slots": slots})


@mcp.tool()
async def plock_apply(
    ops: list[dict], slots: list[str] | None = None, dry_run: bool = False, atomic: bool = True
) -> list:
    """Apply edit ops to loaded patterns in Plock (not to the Rytm).

    ops: JSON ops, e.g. {"op":"move","track":"CH","from":5,"by":1} or
         {"op":"lock","track":"BD","step":1,"param":"FLTR.FRQ","value":80}. See plock_help.
    slots: e.g. ["A01","A02"]; omit for the open pattern. Each slot is a transaction.
    dry_run: report what would happen without changing anything.
    atomic: false keeps the ops that worked when others fail.
    Returns per slot: ok, changed, and any skipped/failed ops with reasons.
    """
    return await bridge.call("apply", {"ops": ops, "slots": slots, "dryRun": dry_run, "atomic": atomic})


@mcp.tool()
async def plock_select(slots: list[str], link: bool | None = None) -> dict:
    """Select slots in Plock's bank browser (e.g. so the user can press Write); link toggles 'Link edits'."""
    params: dict[str, Any] = {"slots": slots}
    if link is not None:
        params["link"] = link
    return await bridge.call("select", params)


@mcp.tool()
async def plock_undo() -> dict:
    """Undo the latest plock_apply on every slot it changed, whether or not one of them is open.

    If that apply is no longer the latest edit on all its slots (the user edited since), or there
    is none, this undoes the last edit on the open pattern instead. Check `slots` in the result:
    it lists the slots that were actually stepped.
    """
    return await bridge.call("undo")


@mcp.tool()
async def plock_redo() -> dict:
    """Redo what plock_undo undid (same rules; `slots` in the result lists the slots stepped)."""
    return await bridge.call("redo")


async def main() -> None:
    try:
        server = await serve(bridge.handler, "127.0.0.1", PORT, process_request=check_origin)
        bridge.listening = True
        log(f"waiting for Plock on ws://127.0.0.1:{PORT}")
    except OSError as e:
        server = None
        bridge.listen_error = str(e)
        log(f"can't listen on port {PORT}: {e}")
    try:
        await mcp.run_stdio_async()
    finally:
        if server is not None:
            server.close()


if __name__ == "__main__":
    asyncio.run(main())
