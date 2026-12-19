import {
  Body,
  Equator,
  EquatorFromVector,
  Observer,
  RotateVector,
  Rotation_EQD_EQJ,
  Rotation_HOR_EQD,
  Spherical,
  VectorFromHorizon,
} from "astronomy-engine";

import type { ResolvedSession, Target } from "./types";

export const PLANET_NAMES = [
  "Mercury",
  "Venus",
  "Earth",
  "Mars",
  "Jupiter",
  "Saturn",
  "Uranus",
  "Neptune",
] as const;

export type PlanetName = (typeof PLANET_NAMES)[number];

export function isPlanetName(value: string): value is PlanetName {
  return (PLANET_NAMES as readonly string[]).includes(value);
}

const round = (value: number) => Number(value.toFixed(6));

/**
 * Converts a planet selection into the fixed J2000 target pointing used by the
 * existing planner. Coordinates are topocentric at the session start, so the
 * existing visibility, FOV and scheduling functions can be reused unchanged.
 */
export function planetTargetForSession(name: PlanetName, session: ResolvedSession): Target {
  const date = new Date(session.sessionStartMs);
  const observer = new Observer(session.latitude, session.longitude, session.elevation);
  let ra: number;
  let dec: number;

  if (name === "Earth") {
    // Earth has no geocentric sky direction from Earth. Its meaningful local
    // direction is the nadir, directly below the observer's feet.
    const horizontal = VectorFromHorizon(new Spherical(-90, 0, 1), date, "normal");
    const ofDate = RotateVector(Rotation_HOR_EQD(date, observer), horizontal);
    const j2000 = RotateVector(Rotation_EQD_EQJ(date), ofDate);
    const equatorial = EquatorFromVector(j2000);
    ra = equatorial.ra * 15;
    dec = equatorial.dec;
  } else {
    const equatorial = Equator(Body[name], date, observer, false, true);
    ra = equatorial.ra * 15;
    dec = equatorial.dec;
  }

  const sessionMinutes = Math.floor((session.sessionEndMs - session.sessionStartMs) / 60_000);
  return {
    id: `planet-${name.toLowerCase()}`,
    name,
    ra: round((ra + 360) % 360),
    dec: round(dec),
    durationMin: Math.max(1, Math.min(20, sessionMinutes)),
    priority: "High",
  };
}
