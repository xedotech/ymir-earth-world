"""Keep test runs out of the interactive Ymir ledger, even during module import."""

from tempfile import TemporaryDirectory

import pytest


def pytest_sessionstart(session: pytest.Session) -> None:
    workspace = TemporaryDirectory(prefix="ymir-tests-")
    session.config.add_cleanup(workspace.cleanup)
    patch = pytest.MonkeyPatch()
    session.config.add_cleanup(patch.undo)
    patch.chdir(workspace.name)
    patch.setenv("YMIR_DATABASE_URL", "")
    patch.setenv("YMIR_REQUIRE_AUTH", "false")
    patch.setenv("PYBAMM_DISABLE_TELEMETRY", "true")
