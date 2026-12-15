"""Desktop origin and session boundaries, independent of the Windows host."""

import importlib.util
from pathlib import Path

import pytest
from starlette.applications import Starlette
from starlette.responses import PlainTextResponse
from starlette.routing import Route, WebSocketRoute
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

spec = importlib.util.spec_from_file_location(
    "desktop_host", Path(__file__).resolve().parents[1] / "desktop/server.py"
)
assert spec and spec.loader
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)
ORIGIN = "http://127.0.0.1:8876"
SESSION = "a" * 64


async def health(request):
    return PlainTextResponse("ready")


async def stream(ws):
    await ws.accept()
    await ws.send_text("ready")
    await ws.close()


@pytest.fixture()
def client():
    inner = Starlette(routes=[Route("/", health), WebSocketRoute("/ws", stream)])
    with TestClient(host.DesktopSession(inner, 8876, SESSION), base_url=ORIGIN) as test:
        yield test


def test_window_session_required(client):
    assert client.get("/").status_code == 403
    client.cookies.set("ymir_desktop", "b" * 64)
    assert client.get("/").status_code == 403
    client.cookies.set("ymir_desktop", SESSION)
    assert client.get("/", headers={"Origin": ORIGIN}).text == "ready"


@pytest.mark.parametrize("headers", [
    {"Host": "another-workspace.test:8876"},
    {"Origin": "http://127.0.0.1:8877"},
    {"Origin": "null"},
    {"Sec-Fetch-Site": "cross-site"},
    {"Sec-Fetch-Site": "same-site"},
])
def test_refuse_foreign_context(client, headers):
    client.cookies.set("ymir_desktop", SESSION)
    assert client.get("/", headers=headers).status_code == 403


def test_socket_is_private(client):
    url = "ws://127.0.0.1:8876/ws"
    with pytest.raises(WebSocketDisconnect), client.websocket_connect(url):
        pytest.fail("Unpaired socket was accepted")
    client.cookies.set("ymir_desktop", SESSION)
    with client.websocket_connect(url, headers={"Origin": ORIGIN}) as socket:
        assert socket.receive_text() == "ready"
