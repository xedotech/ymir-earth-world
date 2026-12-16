"""Local-only receipts. Recompute from the original files, never import claims."""

import csv
import io
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory

from ymir.engines.meter_intake import METER_CSV_COLUMNS
from ymir.kernel.ledger import ClaimLedger
from ymir.packs.meter_replay import HOURS, MeterDispatchReplayPack, score_gates


def sample(step=1):
    # Independent arithmetic fixture. Actual conversion 75%, manifest estimates 80%.
    stream = io.StringIO()
    writer = csv.writer(stream, lineterminator="\n")
    writer.writerow(METER_CSV_COLUMNS)
    start = datetime(2026, 1, 1, tzinfo=UTC)
    stored = 4
    for index in range(HOURS * 2 * step):
        when = start + timedelta(minutes=index * 60 // step)
        h = when.hour
        charge = 4 if 8 <= h < 11 else 0
        discharge = {11: 4, 12: 4, 13: 1}.get(h, 0)
        ev = 2 if h == 18 else 0
        writer.writerow(
            [
                "synthetic-campus",
                when.strftime("%Y-%m-%dT%H:%M:%SZ"),
                60 // step,
                (4 + ev - charge - discharge) / step,
                0,
                4 / step,
                ev / step,
                charge / step,
                discharge / step,
                stored * 5,
                2 * charge / step,
                1,
                "ok",
            ]
        )
        stored += (0.75 * charge - discharge) / step
    manifest = {
        "source": "synthetic",
        "policy": "self_consumption",
        "policy_revision": "demo-1",
        "independent_inputs": True,
        "no_overrides": True,
        "capacity_kwh": 20,
        "charge_kw": 4,
        "discharge_kw": 4,
        "charge_efficiency": 0.8,
        "discharge_efficiency": 1,
        "min_soc_pct": 20,
        "max_soc_pct": 80,
        "energy_error_kwh": 0.001,
        "soc_error_pp": 0.1,
    }
    return {"csv": stream.getvalue(), "manifest": json.dumps(manifest, indent=2)}


def _unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Duplicate JSON field.")
    return result


def _object(text):
    try:
        data = json.loads(text, object_pairs_hook=_unique)
    except (RecursionError, ValueError):
        raise ValueError("Expected a JSON object with unique fields.") from None
    if not isinstance(data, dict):
        raise ValueError("Expected a JSON object.")  # noqa: TRY004
    return data


def replay(body):
    request = _object(body)
    if (
        request.keys() - {"csv", "manifest", "attested", "receipt"}
        or request.get("attested") is not True
        or not all(isinstance(request.get(k), str) for k in ("csv", "manifest"))
        or ("receipt" in request and not isinstance(request["receipt"], str))
    ):
        raise ValueError(
            "Provide both original files and confirm permission and input independence."
        )
    manifest = request["manifest"].encode()
    if len(manifest) > 16384:
        raise ValueError("Manifest exceeds 16 KiB.")
    pack = MeterDispatchReplayPack(request["csv"].encode(), manifest, _object(manifest))
    with TemporaryDirectory(prefix="ymir-replay-") as folder:
        ledger = ClaimLedger(Path(folder) / "summary.sqlite", database_url="")
        result = pack.execute({}, ledger=ledger)
    if not all(check.passed for check in result.checks):
        raise ValueError("Replay failed numerical verification.")
    start, split, end = pack.dates()
    metrics = {
        claim.statement: claim.quantity.model_dump(exclude={"source"}) for claim in result.claims
    }
    metrics["soc_mae_pp"]["unit"] = "pp"
    receipt = json.dumps(
        {
            "schema": "ymir.meter-replay.v1",
            "source": pack.settings.source,
            "calibration": result.calibration_status.value,
            "run_id": result.run_id,
            "raw_sha256": pack.data["raw_sha256"],
            "manifest_sha256": pack.manifest_sha256,
            "inputs_sha256": result.inputs_sha256,
            "outputs_sha256": result.outputs_sha256,
            "solver": pack.solver_name,
            "version": pack.solver_version,
            "adapter": result.inputs["adapter"],
            "start_utc": start,
            "holdout_start_utc": split,
            "end_exclusive_utc": end,
            "hours": HOURS,
            "interval_minutes": pack.data["interval_minutes"],
            "checks": [c.model_dump() for c in result.checks],
            "limitations": pack.envelope().known_limitations,
            "metrics": metrics,
            "gates": score_gates({k: v["value"] for k, v in metrics.items()}),
        },
        sort_keys=True,
        allow_nan=False,
        indent=2,
    )
    if "receipt" in request and request["receipt"] != receipt:
        raise ValueError("Receipt mismatch. Use the original CSV, manifest and unedited receipt.")
    return {"receipt": receipt, "verified": "receipt" in request}
