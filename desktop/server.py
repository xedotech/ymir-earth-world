"""Private loopback host. The desktop window owns our stdin and our lifetime."""

import asyncio
import os
import re
import secrets
import socket
import sys
import threading
from pathlib import Path

from starlette.requests import HTTPConnection
from starlette.responses import PlainTextResponse


class DesktopSession:
    def __init__(self, app, port, secret):
        self.app = app
        self.host = f"127.0.0.1:{port}"
        self.secret = secret

    async def __call__(self, scope, receive, send):
        if scope["type"] in ("http", "websocket"):
            conn = HTTPConnection(scope)
            headers = conn.headers
            if (
                headers.get("host") != self.host
                or headers.get("origin") not in (None, f"http://{self.host}")
                or headers.get("sec-fetch-site") not in (None, "same-origin", "none")
                or not secrets.compare_digest(
                    conn.cookies.get("ymir_desktop", "").encode(), self.secret.encode()
                )
            ):
                if scope["type"] == "websocket":
                    await send({"type": "websocket.close", "code": 1008})
                else:
                    await PlainTextResponse("Open Ymir World on this PC.", 403)(scope, receive, send)
                return
        await self.app(scope, receive, send)


async def main():
    import uvicorn

    sys.path.insert(0, str(Path(__file__).resolve().parent / "src"))
    os.environ.update(YMIR_DATABASE_URL="", YMIR_REQUIRE_AUTH="false",
                      PYBAMM_DISABLE_TELEMETRY="true", OPENBLAS_NUM_THREADS="1")
    os.environ.pop("YMIR_CESIUM_ION_TOKEN", None)
    secret = sys.stdin.readline().strip()
    if not re.fullmatch("[0-9a-f]{64}", secret):
        raise RuntimeError("Launch via Ymir World.exe")

    with socket.socket() as listener:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        listener.bind(("127.0.0.1", 0 if "--smoke-test" in sys.argv else 8876))
        port = listener.getsockname()[1]
        print("YMIR_STAGE Loading scientific libraries", flush=True)
        from ymir.api.server import app

        print("YMIR_STAGE Checking reference models and opening the ledger", flush=True)

        config = uvicorn.Config(DesktopSession(app, port, secret), proxy_headers=False,
                                access_log=False, log_level="warning", timeout_graceful_shutdown=8)
        server = uvicorn.Server(config)

        def wait_for_close():
            sys.stdin.readline()
            server.should_exit = True

        threading.Thread(target=wait_for_close, daemon=True).start()
        task = asyncio.create_task(server.serve(sockets=[listener]))
        while not server.started and not task.done():
            await asyncio.sleep(0.1)
        if server.started:
            print(f"YMIR_READY {port}", flush=True)
        await task


if __name__ == "__main__":
    asyncio.run(main())
