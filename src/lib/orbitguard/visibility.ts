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

export interface AltitudeCache {
  altitudeAt: (raDeg: number, decDeg: number, utcMs: number) => number;
  size: () => number;
  stats: () => { hits: number; misses: number };
}

/**
 * Memoised horizon-altitude calculator for one observatory site.
 * Reuses a single Observer instance and caches exact (RA, Dec, lat, lon, elev, timestamp)
 * calculations across overlapping candidate windows without altering scientific precision.
 */
export function createAltitudeCache(site: Site): AltitudeCache {
  const observer = new Observer(site.latitude, site.longitude, site.elevation);
  const siteKey = `${site.latitude}|${site.longitude}|${site.elevation}`;
  const cache = new Map<string, number>();
  let hits = 0;
  let misses = 0;

  return {
    altitudeAt(raDeg: number, decDeg: number, utcMs: number): number {
      const key = `${raDeg}|${decDeg}|${siteKey}|${utcMs}`;
      const cached = cache.get(key);
      if (cached !== undefined) {
        hits++;
        return cached;
      }
      misses++;
      const date = new Date(utcMs);
      const j2000 = VectorFromSphere(new Spherical(decDeg, raDeg, 1), date);
      const ofDate = RotateVector(Rotation_EQJ_EQD(date), j2000);
      const eq = EquatorFromVector(ofDate);
      const alt = Horizon(date, observer, eq.ra, eq.dec, "normal").altitude;
      cache.set(key, alt);
      return alt;
    },
    size: () => cache.size,
    stats: () => ({ hits, misses }),
  };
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
  const calc = createAltitudeCache(site);
  for (let t = startMs; t <= endMs; t += step) {
    out.push({ t, altitude: calc.altitudeAt(raDeg, decDeg, t) });
  }
  return out;
}
