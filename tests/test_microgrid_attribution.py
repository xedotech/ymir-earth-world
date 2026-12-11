"""Presentation must not equate combined battery contribution to new solar."""

from __future__ import annotations

import re
import shutil
import subprocess

import pytest

from ymir.engines.quote_audit import QuoteAuditSpec, run_quote_underwriting_audit
from ymir.packs.energy_microgrid import EnergyMicrogridPack
from ymir.proofpack.builder import build_quote_underwriting_pdf


@pytest.mark.parametrize("days", [7, 30])
def test_summary_labels_modeled_horizon_and_combined_share(days):
    pack = EnergyMicrogridPack()
    spec = {"days": days, "location_id": "lagos", "pv_kwp": 0.5, "battery_kwh": 300}
    result = pack.execute(spec)
    value = result.claims[1].quantity.value
    assert result.claims[1].statement == "Solar + battery fraction of total load"
    assert f"{days}-day hourly dispatch" in result.summary
    match = re.search(r"PV \+ battery contribution ([0-9.]+)% of load", result.summary)
    assert match is not None
    assert abs(float(match[1]) - value) <= 0.055
    assert "opening energy source unspecified" in result.summary


def test_quote_pdf_has_combined_label(tmp_path):
    pdftotext = shutil.which("pdftotext")
    if not pdftotext:
        pytest.skip("Poppler is unavailable")
    audit = run_quote_underwriting_audit(QuoteAuditSpec())
    value = audit["physics_audit"]["solar_fraction_pct"]
    path = tmp_path / "quote.pdf"
    path.write_bytes(build_quote_underwriting_pdf(audit))
    result = subprocess.run([pdftotext, "-layout", str(path), "-"], capture_output=True, check=True)
    text = " ".join(result.stdout.decode().split())
    assert f"{value:.1f}% PV + battery" in text
    assert "battery opening energy source is unspecified" in text
