export interface SolarDirectionENU {
  east: number;
  up: number;
  south: number;
  noonMaxUp: number;
}

/**
 * Compute unit solar vector in local ENU coordinates aligned with realDistrictScene (+X=East, +Y=Up, +Z=South).
 */
export function computeSolarDirectionENU(
  latDeg: number,
  sunHour: number,
  decDeg = 0
): SolarDirectionENU {
  const clampedLat = Math.max(-82, Math.min(82, Number.isFinite(latDeg) ? latDeg : 37.7953));
  const clampedDec = Math.max(-23.44, Math.min(23.44, Number.isFinite(decDeg) ? decDeg : 0));
  const latRad = (clampedLat * Math.PI) / 180;
  const decRad = (clampedDec * Math.PI) / 180;
  const hourAngle = ((sunHour - 12.0) / 12.0) * Math.PI;

  const sinLat = Math.sin(latRad);
  const cosLat = Math.cos(latRad);
  const sinDec = Math.sin(decRad);
  const cosDec = Math.cos(decRad);

  const east = -cosDec * Math.sin(hourAngle);
  const up = sinLat * sinDec + cosLat * cosDec * Math.cos(hourAngle);
  const south = sinLat * cosDec * Math.cos(hourAngle) - cosLat * sinDec;
  const noonMaxUp = Math.max(0.35, sinLat * sinDec + cosLat * cosDec);

  return { east, up, south, noonMaxUp };
}

/**
 * Compute continuous local mean solar hour in [0, 24) from site longitude and UTC timestamp.
 */
export function computeLocalSolarHour(lonDeg: number, utcDate: Date = new Date()): number {
  const safeLon = Number.isFinite(lonDeg) ? lonDeg : -122.3942;
  const utcHours =
    utcDate.getUTCHours() + utcDate.getUTCMinutes() / 60 + utcDate.getUTCSeconds() / 3600;
  const raw = utcHours + safeLon / 15.0;
  return ((raw % 24) + 24) % 24;
}
