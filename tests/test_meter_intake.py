"""The measured meter CSV preserves native magnitudes and rejects incomplete windows."""

import csv
import io
from datetime import UTC, datetime, timedelta
from hashlib import sha256

import pytest

from ymir.engines.meter_intake import (
    MAX_METER_CSV_BYTES,
    METER_CHANNEL_UNITS,
    METER_CSV_COLUMNS,
    parse_meter_csv,
)
from ymir.kernel.spec import UREG


def _records(cadence=60):
    start = datetime(2026, 10, 24, tzinfo=UTC)
    return [
        {
            "site_key": "pilot_01",
            "interval_start_utc": (start + timedelta(minutes=offset)).isoformat(),
            "interval_minutes": str(cadence),
            "grid_import_kwh": "40.25",
            "grid_export_kwh": "0",
            "non_ev_load_kwh": "35",
            "ev_ac_kwh": "5.25",
            "battery_ac_charge_kwh": "0",
            "battery_ac_discharge_kwh": "0",
            "battery_soc_pct_at_start": "50.50",
            "pv_ac_kwh": "0",
            "grid_available": "1",
            "quality_flag": "ok",
        }
        for offset in range(0, 28 * 24 * 60, cadence)
    ]


def _csv(records, headers=METER_CSV_COLUMNS):
    stream = io.StringIO(newline="")
    writer = csv.writer(stream)
    writer.writerow(headers)
    writer.writerows([record[column] for column in headers] for record in records)
    return stream.getvalue().encode("utf-8")


@pytest.mark.parametrize("cadence,count", [(60, 672), (15, 2688)])
def test_preserves_native_magnitudes_and_hashes_original_bytes(cadence, count):
    records = _records(cadence)
    records[1]["grid_import_kwh"] = "42.125"
    records[1]["battery_soc_pct_at_start"] = "100"
    body = b"\xef\xbb\xbf" + _csv(records, tuple(reversed(METER_CSV_COLUMNS)))

    result = parse_meter_csv(body)

    assert result == {
        "site_key": "pilot_01",
        "start_utc": "2026-10-24T00:00:00Z",
        "interval_minutes": cadence,
        "raw_sha256": sha256(body).hexdigest(),
        "channels": {
            "grid_import_kwh": [40.25, 42.125] + [40.25] * (count - 2),
            "grid_export_kwh": [0.0] * count,
            "non_ev_load_kwh": [35.0] * count,
            "ev_ac_kwh": [5.25] * count,
            "battery_ac_charge_kwh": [0.0] * count,
            "battery_ac_discharge_kwh": [0.0] * count,
            "battery_soc_pct_at_start": [50.5, 100.0] + [50.5] * (count - 2),
            "pv_ac_kwh": [0.0] * count,
        },
    }
    assert all(
        unit == (UREG.percent if column.endswith("_pct_at_start") else UREG.kWh)
        for column, unit in METER_CHANNEL_UNITS.items()
    )


@pytest.mark.parametrize(
    "column,value",
    [
        ("site_key", "different_site"),
        ("site_key", "private@example.com"),
        ("interval_start_utc", "2026-10-24T00:00:00Z"),
        ("interval_start_utc", "2026-10-24T01:00:00-00:00"),
        ("interval_start_utc", "2026-10-24T01:00:00.000Z"),
        ("interval_start_utc", "2026-10-24T02:00:00Z"),
        ("interval_start_utc", "2026-10-24T01:00:60Z"),
        ("interval_minutes", "15"),
        ("grid_available", "0"),
        ("quality_flag", "override_private_details"),
        ("ev_ac_kwh", ""),
        ("ev_ac_kwh", "-0.1"),
        ("ev_ac_kwh", "1e3"),
        ("ev_ac_kwh", "NaN"),
        ("ev_ac_kwh", "inf"),
        ("ev_ac_kwh", "9007199254740993"),
        ("ev_ac_kwh", "9" * 400),
        ("ev_ac_kwh", "0." + "0" * 350 + "1"),
        ("battery_soc_pct_at_start", "100.0000000000000000001"),
    ],
)
def test_rejects_bad_row_without_returning_its_content(column, value):
    records = _records()
    records[1][column] = value

    with pytest.raises(ValueError, match=f"^row 3, column {column}:") as error:
        parse_meter_csv(_csv(records))
    if len(value) > 2:
        assert value not in str(error.value)


def test_rejects_incomplete_or_overlong_windows_and_nonmidnight_start():
    records = _records()
    with pytest.raises(ValueError, match="expected 28 complete UTC days"):
        parse_meter_csv(_csv(records[:-1]))
    with pytest.raises(ValueError, match="exceeds the 28-day window"):
        parse_meter_csv(_csv([*records, records[-1]]))
    with pytest.raises(ValueError, match="expected a UTC midnight start"):
        parse_meter_csv(_csv(records[1:]))


def test_rejects_missing_extra_or_duplicate_headers():
    records = _records()
    missing_pv = tuple(column for column in METER_CSV_COLUMNS if column != "pv_ac_kwh")
    with pytest.raises(ValueError, match="row 1, column pv_ac_kwh: missing required column"):
        parse_meter_csv(_csv(records, missing_pv))
    with pytest.raises(ValueError, match="row 1: duplicate column name"):
        parse_meter_csv(_csv(records, (*METER_CSV_COLUMNS, "pv_ac_kwh")))
    extra = _csv(records).replace(b"quality_flag\r\n", b"quality_flag,private_location\r\n", 1)
    with pytest.raises(ValueError, match="row 1: unexpected column"):
        parse_meter_csv(extra)


def test_rejects_malformed_csv_and_wrong_row_width():
    header = _csv([])
    with pytest.raises(ValueError, match="row 2: malformed CSV"):
        parse_meter_csv(header + b'"unfinished')
    with pytest.raises(ValueError, match="row 2: expected exactly 13 columns"):
        parse_meter_csv(header + b"first,last\r\n")


def test_rejects_invalid_payload_type_size_and_encoding():
    with pytest.raises(ValueError, match="expected bytes"):
        parse_meter_csv("a,b")
    with pytest.raises(ValueError, match="exceeds 1 MiB"):
        parse_meter_csv(b"x" * (MAX_METER_CSV_BYTES + 1))
    with pytest.raises(ValueError, match="expected UTF-8"):
        parse_meter_csv(_csv([]) + b"\xff")
