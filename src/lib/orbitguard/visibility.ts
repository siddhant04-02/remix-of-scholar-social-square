import {
  EquatorFromVector,
  Horizon,
  Observer,
  RotateVector,
  Rotation_EQJ_EQD,
  Spherical,
  VectorFromSphere,
} from "astronomy-engine";

export interface Site {
  latitude: number;
  longitude: number;
  elevation: number;
}

/**
 * Altitude of a fixed celestial target above the horizon, in degrees.
 *
 * Assumptions: RA/Dec are ICRS/J2000 degrees. They are precessed and nutated
 * to the equator of date before the horizontal transform. Standard atmospheric
 * refraction is applied. Proper motion and parallax are ignored.
 */
export function targetAltitude(raDeg: number, decDeg: number, site: Site, utcMs: number): number {
  const date = new Date(utcMs);
  const observer = new Observer(site.latitude, site.longitude, site.elevation);
  const j2000 = VectorFromSphere(new Spherical(decDeg, raDeg, 1), date);
  const ofDate = RotateVector(Rotation_EQJ_EQD(date), j2000);
  const eq = EquatorFromVector(ofDate);
  return Horizon(date, observer, eq.ra, eq.dec, "normal").altitude;
}

export function altitudeSeries(
  raDeg: number,
  decDeg: number,
  site: Site,
  startMs: number,
  endMs: number,
  stepMin: number,
): { t: number; altitude: number }[] {
  const out: { t: number; altitude: number }[] = [];
  const step = stepMin * 60_000;
  for (let t = startMs; t <= endMs; t += step) {
    out.push({ t, altitude: targetAltitude(raDeg, decDeg, site, t) });
  }
  return out;
}
