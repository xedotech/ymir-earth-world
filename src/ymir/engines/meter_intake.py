"""Validate the four-week, continuously grid-connected meter CSV contract."""

from __future__ import annotations

import csv
import io
import math
import re
from datetime import datetime, timedelta
from decimal import Decimal
from hashlib import sha256
from types import MappingProxyType

from ymir.kernel.spec import UREG

MAX_METER_CSV_BYTES = 1024 * 1024
_WINDOW = timedelta(days=28)
_SOC_COLUMN = "battery_soc_pct_at_start"
METER_CHANNEL_UNITS = MappingProxyType(
    {
        "grid_import_kwh": UREG.kWh,
        "grid_export_kwh": UREG.kWh,
        "non_ev_load_kwh": UREG.kWh,
        "ev_ac_kwh": UREG.kWh,
        "battery_ac_charge_kwh": UREG.kWh,
        "battery_ac_discharge_kwh": UREG.kWh,
        _SOC_COLUMN: UREG.percent,
        "pv_ac_kwh": UREG.kWh,
    }
)
METER_CSV_COLUMNS = (
    "site_key",
    "interval_start_utc",
    "interval_minutes",
    *METER_CHANNEL_UNITS,
    "grid_available",
    "quality_flag",
)
_SITE_KEY = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9_-]{0,62}[A-Za-z0-9])?")
_UTC_TIMESTAMP = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:Z|\+00:00)")
_UNSIGNED_DECIMAL = re.compile(r"(?:0|[1-9][0-9]*)(?:\.[0-9]+)?")


def _utc_start(value: str, row_number: int) -> datetime:
    error = f"row {row_number}, column interval_start_utc: expected an exact UTC timestamp"
    if not _UTC_TIMESTAMP.fullmatch(value):
        raise ValueError(error)
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        raise ValueError(error) from None


def _magnitude(value: str, row_number: int, column: str) -> float:
    error_prefix = f"row {row_number}, column {column}"
    if not _UNSIGNED_DECIMAL.fullmatch(value):
        raise ValueError(f"{error_prefix}: expected a nonnegative plain decimal")
    exact = Decimal(value)
    if column == _SOC_COLUMN and exact > 100:
        raise ValueError(f"{error_prefix}: expected a percentage from 0 through 100")
    magnitude = float(exact)
    if not math.isfinite(magnitude) or Decimal(str(magnitude)) != exact:
        raise ValueError(f"{error_prefix}: decimal magnitude cannot be preserved as a finite float")
    return magnitude


def parse_meter_csv(body: bytes) -> dict:
    """Return native-interval magnitudes in the units declared by METER_CHANNEL_UNITS.

    Rows must form an uninterrupted 28-day UTC window at 15- or 60-minute
    cadence. Supply zero-valued PV readings for sites without PV. The site key
    must be an operator-assigned pseudonym matching the token format. Invalid
    payloads raise ValueError without including submitted field values.
    """
    if not isinstance(body, bytes):
        raise ValueError("meter CSV: expected bytes")  # noqa: TRY004
    if len(body) > MAX_METER_CSV_BYTES:
        raise ValueError("meter CSV: exceeds 1 MiB")
    try:
        decoded = body.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise ValueError("meter CSV: expected UTF-8") from None

    reader = csv.reader(io.StringIO(decoded, newline=""), strict=True)
    channels: dict[str, list[float]] = {column: [] for column in METER_CHANNEL_UNITS}
    site_key = ""
    start = None
    interval_minutes = 0
    interval = timedelta()
    expected_count = 0
    count = 0
    row_number = 1
    try:
        headers = next(reader, [])
        if len(headers) != len(set(headers)):
            raise ValueError("row 1: duplicate column name")
        missing = set(METER_CSV_COLUMNS).difference(headers)
        if missing:
            raise ValueError(f"row 1, column {min(missing)}: missing required column")
        if len(headers) != len(METER_CSV_COLUMNS):
            raise ValueError("row 1: unexpected column")

        while True:
            row_number += 1
            cells = next(reader, None)
            if cells is None:
                break
            if len(cells) != len(headers):
                raise ValueError(f"row {row_number}: expected exactly {len(headers)} columns")
            row = dict(zip(headers, cells, strict=True))
            current_site = row["site_key"]
            if not _SITE_KEY.fullmatch(current_site):
                raise ValueError(f"row {row_number}, column site_key: expected a pseudonym token")
            current = _utc_start(row["interval_start_utc"], row_number)
            cadence = row["interval_minutes"]
            if start is None:
                if current.hour or current.minute or current.second:
                    raise ValueError(
                        "row 2, column interval_start_utc: expected a UTC midnight start"
                    )
                if cadence not in {"15", "60"}:
                    raise ValueError("row 2, column interval_minutes: expected 15 or 60")
                start = current
                site_key = current_site
                interval_minutes = int(cadence)
                interval = timedelta(minutes=interval_minutes)
                expected_count = _WINDOW // interval
            elif current_site != site_key:
                raise ValueError(f"row {row_number}, column site_key: site changed")
            elif cadence != str(interval_minutes):
                raise ValueError(f"row {row_number}, column interval_minutes: cadence changed")
            if count >= expected_count:
                raise ValueError(f"row {row_number}: exceeds the 28-day window")
            if current - start != count * interval:
                raise ValueError(
                    f"row {row_number}, column interval_start_utc: expected the next UTC interval"
                )
            if row["grid_available"] != "1":
                raise ValueError(f"row {row_number}, column grid_available: expected 1")
            if row["quality_flag"] != "ok":
                raise ValueError(f"row {row_number}, column quality_flag: expected ok")
            for column, values in channels.items():
                values.append(_magnitude(row[column], row_number, column))
            count += 1
    except csv.Error:
        raise ValueError(f"row {row_number}: malformed CSV") from None

    if start is None or count != expected_count:
        raise ValueError(
            f"row {row_number}, column interval_start_utc: expected 28 complete UTC days"
        )
    return {
        "site_key": site_key,
        "start_utc": start.isoformat(timespec="seconds").replace("+00:00", "Z"),
        "interval_minutes": interval_minutes,
        "raw_sha256": sha256(body).hexdigest(),
        "channels": channels,
    }
