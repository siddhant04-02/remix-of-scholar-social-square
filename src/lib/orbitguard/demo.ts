import type { ResolvedSession, SatPass, Target } from "./types";

/** Small deterministic PRNG so the same demo inputs always give the same demo data. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * SYNTHETIC satellite passes for Demo Mode. Nothing here comes from SatChecker,
 * CelesTrak or Space-Track: identifiers are DEMO-SAT-nnn and there is no orbital epoch.
 * Passes are denser near the start and end of the session, with quieter gaps
 * that differ per target, so the scheduler has something to choose between.
 */
export function generateDemoPasses(target: Target, session: ResolvedSession): SatPass[] {
  const rand = mulberry32(
    hash(`${target.name}|${target.ra}|${target.dec}|${session.date}|${session.fovRadius}`),
  );
  const span = session.sessionEndMs - session.sessionStartMs;
  const hours = span / 3_600_000;
  const fovFactor = Math.min(4, Math.max(0.3, session.fovRadius / 0.5));
  const count = Math.round(hours * 9 * fovFactor);
  const quietCentre = 0.25 + rand() * 0.5;
  const passes: SatPass[] = [];
  let attempts = 0;
  while (passes.length < count && attempts < count * 40) {
    attempts++;
    const x = rand();
    const twilight = 0.25 + 0.75 * Math.pow(Math.abs(x - 0.5) * 2, 1.5);
    const quiet = Math.abs(x - quietCentre) < 0.09 ? 0.08 : 1;
    if (rand() > twilight * quiet) continue;
    const startMs = Math.round(session.sessionStartMs + x * span);
    const lengthMs = Math.round((3 + rand() * 22) * 1000);
    const angle = rand() * session.fovRadius;
    const bearing = rand() * Math.PI * 2;
    const dec = Math.max(-90, Math.min(90, target.dec + angle * Math.sin(bearing)));
    const ra =
      (target.ra +
        (angle * Math.cos(bearing)) / Math.max(0.05, Math.cos((dec * Math.PI) / 180)) +
        360) %
      360;
    passes.push({
      noradId: null,
      name: "",
      startMs,
      endMs: Math.min(session.sessionEndMs, startMs + lengthMs),
      sampleCount: Math.max(1, Math.round(lengthMs / 1000)),
      closestMs: startMs + Math.round(lengthMs / 2),
      ra,
      dec,
      altitude: null,
      azimuth: null,
      rangeKm: null,
      angle,
      epoch: null,
      source: "synthetic demo data",
      illuminated: null,
    });
  }
  passes.sort((a, b) => a.startMs - b.startMs);
  const prefix = (hash(target.name) % 9) + 1;
  return passes.map((p, i) => ({
    ...p,
    name: `DEMO-SAT-${prefix}${String(i + 1).padStart(2, "0")}`,
  }));
}
