"""Tests for localhost-only Cesium ion Photorealistic 3D Tiles configuration & security boundaries."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from fastapi.testclient import TestClient

from ymir.api.server import app
from ymir.engines import cesium_local

client = TestClient(app)


def test_is_localhost_request_guard() -> None:
    assert cesium_local.is_localhost_request("127.0.0.1", "127.0.0.1:8000") is True
    assert cesium_local.is_localhost_request("::1", "localhost:8000") is True
    assert cesium_local.is_localhost_request("127.0.0.1", "localhost:5173") is True
    assert cesium_local.is_localhost_request("::1", "[::1]:8000") is True
    assert cesium_local.is_localhost_request("testclient", "testserver") is True

    # Reject non-localhost hosts, remote clients, and external X-Forwarded-For hops
    assert cesium_local.is_localhost_request("203.0.113.5", "127.0.0.1:8000") is False
    assert cesium_local.is_localhost_request("127.0.0.1", "ymir.example.com") is False
    assert cesium_local.is_localhost_request("127.0.0.1", "localhost:8000", "203.0.113.5") is False
    assert cesium_local.is_localhost_request("127.0.0.1", "localhost:8000", "198.51.100.7, 127.0.0.1") is False


def test_photorealistic_status_and_local_token_missing_and_valid(tmp_path: Path, monkeypatch) -> None:
    fake_cfg = tmp_path / "cesium.local.json"
    monkeypatch.setattr(cesium_local, "default_local_config_path", lambda: fake_cfg)
    monkeypatch.delenv("YMIR_CESIUM_ION_TOKEN", raising=False)

    # 1. Missing local config file
    st_missing = client.get("/api/earth/photorealistic/status")
    assert st_missing.status_code == 200
    assert "no-store" in st_missing.headers.get("cache-control", "")
    st_data = st_missing.json()
    assert st_data["local_only"] is True
    assert st_data["localhost_allowed"] is True
    assert st_data["configured"] is False
    assert st_data["source"] == "none"
    assert st_data["config_path"] == "config/cesium.local.json"
    assert st_data["asset_id"] == 2275207
    assert "token" not in st_data

    tok_missing = client.post("/api/earth/photorealistic/local-token")
    assert tok_missing.status_code == 200
    assert "no-store" in tok_missing.headers.get("cache-control", "")
    assert tok_missing.json()["available"] is False
    assert tok_missing.json()["token"] is None

    # 2. Placeholder token is treated as missing (not configured)
    fake_cfg.write_text(
        json.dumps({"cesium_ion_token": "PASTE_YOUR_READ_ONLY_CESIUM_ION_TOKEN_HERE"}),
        encoding="utf-8",
    )
    st_placeholder = client.get("/api/earth/photorealistic/status").json()
    assert st_placeholder["configured"] is False
    assert client.post("/api/earth/photorealistic/local-token").json()["available"] is False

    # 3. Malformed JSON produces sanitized error without leaking file contents
    sentinel_secret = "SYNTHETIC_MALFORMED_SECRET_999"
    fake_cfg.write_text(f"{{broken: {sentinel_secret}", encoding="utf-8")
    st_bad = client.get("/api/earth/photorealistic/status")
    assert st_bad.status_code == 200
    assert st_bad.json()["configured"] is False
    assert st_bad.json()["source"] == "local_config_error"
    assert sentinel_secret not in st_bad.text

    # 4. Valid synthetic local config token
    synthetic_token = "synthetic_local_ion_test_token_value"
    fake_cfg.write_text(
        json.dumps({"cesium_ion_token": synthetic_token, "google_3d_tiles_asset_id": 2275207}),
        encoding="utf-8",
    )
    st_ok = client.get("/api/earth/photorealistic/status")
    assert st_ok.status_code == 200
    assert st_ok.json()["configured"] is True
    assert st_ok.json()["source"] == "local_config_file"
    # Status endpoint MUST NEVER leak the raw token
    assert synthetic_token not in st_ok.text

    tok_ok = client.post("/api/earth/photorealistic/local-token")
    assert tok_ok.status_code == 200
    assert "no-store" in tok_ok.headers.get("cache-control", "")
    assert tok_ok.headers.get("x-robots-tag") == "noindex"
    tok_json = tok_ok.json()
    assert tok_json["available"] is True
    assert tok_json["source"] == "local_config_file"
    assert tok_json["token"] == synthetic_token

    # 5. Non-localhost Host or X-Forwarded-For MUST be blocked
    blocked_status = client.get("/api/earth/photorealistic/status", headers={"Host": "public.example.com"})
    assert blocked_status.status_code == 200
    assert blocked_status.json()["localhost_allowed"] is False
    assert blocked_status.json()["configured"] is False
    assert synthetic_token not in blocked_status.text

    blocked_tok = client.post("/api/earth/photorealistic/local-token", headers={"Host": "public.example.com"})
    assert blocked_tok.status_code == 403
    assert synthetic_token not in blocked_tok.text

    blocked_xff = client.post("/api/earth/photorealistic/local-token", headers={"X-Forwarded-For": "203.0.113.42"})
    assert blocked_xff.status_code == 403


def test_local_cesium_config_path_is_gitignored() -> None:
    repo_root = Path(__file__).resolve().parents[1]
    gitignore = repo_root / ".gitignore"
    assert gitignore.is_file()
    entries = {
        line.strip()
        for line in gitignore.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.strip().startswith("#")
    }
    assert "config/cesium.local.json" in entries

    if (repo_root / ".git").exists():
        res = subprocess.run(
            ["git", "check-ignore", "config/cesium.local.json"],
            cwd=repo_root,
            capture_output=True,
            text=True,
            check=False,
        )
        assert res.returncode == 0
        assert "config/cesium.local.json" in res.stdout
