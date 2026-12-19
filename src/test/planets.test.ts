import { describe, expect, it } from "vitest";

import {
  PLANET_NAMES,
  isPlanetName,
  planetTargetForSession,
} from "@/lib/orbitguard/planets";
import type { ResolvedSession } from "@/lib/orbitguard/types";
import { targetAltitude } from "@/lib/orbitguard/visibility";

const T0 = Date.UTC(2026, 11, 19, 13, 0);
const session: ResolvedSession = {
  observatoryName: "Hanle",
  telescopeName: "Demo telescope",
  latitude: 32.7794,
  longitude: 78.9642,
  elevation: 4500,
  timezone: "Asia/Kolkata",
  date: "2026-12-19",
  sessionStartMs: T0,
  sessionEndMs: T0 + 4 * 60 * 60_000,
  minAltitude: 30,
  fovRadius: 0.5,
  bufferMin: 0,
  dataSource: "any",
};

describe("Planet Explorer target integration", () => {
  it("creates a valid existing-format target for every planet", () => {
    expect(PLANET_NAMES).toHaveLength(8);
    const coordinates = new Set<string>();
    for (const name of PLANET_NAMES) {
      const target = planetTargetForSession(name, session);
      expect(target.name).toBe(name);
      expect(target.id).toBe(`planet-${name.toLowerCase()}`);
      expect(target.ra).toBeGreaterThanOrEqual(0);
      expect(target.ra).toBeLessThan(360);
      expect(target.dec).toBeGreaterThanOrEqual(-90);
      expect(target.dec).toBeLessThanOrEqual(90);
      expect(target.durationMin).toBe(20);
      expect(Number.isFinite(target.ra) && Number.isFinite(target.dec)).toBe(true);
      coordinates.add(`${target.ra}|${target.dec}`);
    }
    expect(coordinates.size).toBe(8);
  });

  it("places Earth at the observer's nadir rather than inventing sky coordinates", () => {
    const earth = planetTargetForSession("Earth", session);
    const altitude = targetAltitude(earth.ra, earth.dec, session, session.sessionStartMs);
    expect(altitude).toBeCloseTo(-90, 0);
  });

  it("uses session-dependent positions for moving planets", () => {
    const later = { ...session, sessionStartMs: session.sessionStartMs + 86_400_000 };
    const first = planetTargetForSession("Mars", session);
    const next = planetTargetForSession("Mars", later);
    expect(next.ra).not.toBe(first.ra);
  });

  it("recognizes only the eight supported planet names", () => {
    expect(isPlanetName("Saturn")).toBe(true);
    expect(isPlanetName("Pluto")).toBe(false);
    expect(isPlanetName("Andromeda Galaxy")).toBe(false);
  });
});
