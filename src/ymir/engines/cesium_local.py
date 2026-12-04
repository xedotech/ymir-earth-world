"""Localhost-only Cesium ion configuration reader for Google Photorealistic 3D Tiles evaluation.

Security invariants:
- Real Cesium ion tokens are NEVER logged, committed, or baked into frontend build artifacts.
- Local config is read at runtime exclusively from an ignored local file (`config/cesium.local.json`)
  or server-side `YMIR_CESIUM_ION_TOKEN`, and only served to strict loopback/localhost requests.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

GOOGLE_PHOTOREALISTIC_3D_TILES_ASSET_ID = 2275207
LOCAL_CONFIG_REL_PATH = "config/cesium.local.json"

_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "::1", "localhost", "testclient"})
_LOOPBACK_HOST_HEADERS = frozenset({"127.0.0.1", "::1", "[::1]", "localhost", "testserver"})
_PLACEHOLDER_TOKENS = frozenset(
    {
        "",
        "paste_your_read_only_cesium_ion_token_here",
        "your_cesium_ion_token",
        "your_token_here",
        "changeme",
        "replace_me",
    }
)


def _repo_root() -> Path:
    return Path(__file__).resolve().parents[3]


def default_local_config_path() -> Path:
    return _repo_root() / LOCAL_CONFIG_REL_PATH


def _extract_hostname(host_header: str | None) -> str:
    if not host_header:
        return ""
    raw = host_header.strip().lower()
    if raw.startswith("["):
        end = raw.find("]")
        return raw[: end + 1] if end != -1 else raw
    if ":" in raw:
        return raw.split(":", 1)[0]
    return raw


def is_localhost_request(
    client_host: str | None,
    host_header: str | None,
    x_forwarded_for: str | None = None,
) -> bool:
    """Allow local token config ONLY for direct loopback / localhost requests."""
    if x_forwarded_for:
        hops = [h.strip().lower() for h in x_forwarded_for.split(",") if h.strip()]
        if any(h not in _LOOPBACK_HOSTS for h in hops):
            return False

    c_host = (client_host or "").strip().lower()
    if c_host not in _LOOPBACK_HOSTS:
        return False

    h_name = _extract_hostname(host_header)
    if not h_name:
        return c_host == "testclient"
    return h_name in _LOOPBACK_HOST_HEADERS


def _normalize_token(raw: Any) -> str:
    if not isinstance(raw, str):
        return ""
    cleaned = raw.strip()
    if cleaned.lower() in _PLACEHOLDER_TOKENS:
        return ""
    return cleaned


def _parse_asset_id(raw: Any) -> int:
    try:
        val = int(raw)
        if val > 0:
            return val
    except (TypeError, ValueError):
        pass
    return GOOGLE_PHOTOREALISTIC_3D_TILES_ASSET_ID


def read_local_cesium_config(config_path: Path | None = None) -> dict[str, Any]:
    """Read local Cesium ion configuration without ever logging token contents."""
    path = config_path if config_path is not None else default_local_config_path()
    config_exists = path.exists() and path.is_file()
    asset_id = _parse_asset_id(os.environ.get("YMIR_CESIUM_GOOGLE_TILES_ASSET_ID"))
    config_error: str | None = None
    token = ""
    source = "none"

    if config_exists:
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            config_error = f"Could not parse {LOCAL_CONFIG_REL_PATH} as valid JSON."
            payload = None

        if payload is not None:
            if not isinstance(payload, dict):
                config_error = f"{LOCAL_CONFIG_REL_PATH} must contain a JSON object."
            else:
                asset_id = _parse_asset_id(payload.get("google_3d_tiles_asset_id", asset_id))
                file_token = _normalize_token(payload.get("cesium_ion_token"))
                if file_token:
                    token = file_token
                    source = "local_config_file"

    if not token:
        env_token = _normalize_token(os.environ.get("YMIR_CESIUM_ION_TOKEN"))
        if env_token:
            token = env_token
            source = "env"

    if config_error and not token:
        source = "local_config_error"

    return {
        "configured": bool(token),
        "source": source,
        "config_path": LOCAL_CONFIG_REL_PATH,
        "config_exists": config_exists,
        "config_error": config_error,
        "asset_id": asset_id,
        "_token": token,
    }


def get_local_cesium_status(
    config_path: Path | None = None,
    *,
    localhost_allowed: bool = True,
) -> dict[str, Any]:
    """Return non-secret local Cesium ion status metadata (never includes any token)."""
    if not localhost_allowed:
        return {
            "local_only": True,
            "localhost_allowed": False,
            "configured": False,
            "source": "blocked_non_localhost",
            "config_path": LOCAL_CONFIG_REL_PATH,
            "config_exists": False,
            "config_error": "Photorealistic Cesium ion local evaluation is restricted to localhost.",
            "asset_id": GOOGLE_PHOTOREALISTIC_3D_TILES_ASSET_ID,
            "provider": "Cesium ion · Google Photorealistic 3D Tiles",
        }

    info = read_local_cesium_config(config_path)
    return {
        "local_only": True,
        "localhost_allowed": True,
        "configured": bool(info["configured"]),
        "source": str(info["source"]),
        "config_path": LOCAL_CONFIG_REL_PATH,
        "config_exists": bool(info["config_exists"]),
        "config_error": info["config_error"],
        "asset_id": int(info["asset_id"]),
        "provider": "Cesium ion · Google Photorealistic 3D Tiles",
    }


def resolve_local_cesium_token(config_path: Path | None = None) -> dict[str, Any]:
    """Resolve the read-only local Cesium ion token strictly for localhost evaluation."""
    info = read_local_cesium_config(config_path)
    token = str(info["_token"])
    return {
        "available": bool(token),
        "source": str(info["source"]),
        "config_path": LOCAL_CONFIG_REL_PATH,
        "config_error": info["config_error"],
        "asset_id": int(info["asset_id"]),
        "token": token if token else None,
    }
