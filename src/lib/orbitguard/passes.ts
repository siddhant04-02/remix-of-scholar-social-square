import type { SatPass } from "./types";

export interface PositionSample {
  noradId: number | null;
  name: string;
  timeMs: number;
  ra: number | null;
  dec: number | null;
  altitude: number | null;
  azimuth: number | null;
  rangeKm: number | null;
  angle: number | null;
  epoch: string | null;
  source: string | null;
  illuminated?: boolean | null;
}

/** Samples of one satellite further apart than this start a new pass event. */
export const PASS_GAP_MS = 30_000;

const satKey = (s: { noradId: number | null; name: string }) => `${s.noradId ?? "x"}|${s.name}`;

/**
 * Groups in-FOV position samples into pass events: one event per satellite per
 * run of consecutive samples. A sampled position is not a crossing on its own.
 */
export function groupSamplesIntoPasses(samples: PositionSample[], gapMs = PASS_GAP_MS): SatPass[] {
  const bySat = new Map<string, PositionSample[]>();
  for (const s of samples) {
    const key = satKey(s);
    const list = bySat.get(key);
    if (list) list.push(s);
    else bySat.set(key, [s]);
  }
  const passes: SatPass[] = [];
  for (const list of bySat.values()) {
    list.sort((a, b) => a.timeMs - b.timeMs);
    let run: PositionSample[] = [];
    const flush = () => {
      const first = run[0];
      const last = run[run.length - 1];
      if (!first || !last) return;
      let closest = first;
      for (const s of run) {
        if (s.angle !== null && (closest.angle === null || s.angle < closest.angle)) closest = s;
      }
      passes.push({
        noradId: first.noradId,
        name: first.name,
        startMs: first.timeMs,
        endMs: last.timeMs,
        sampleCount: run.length,
        closestMs: closest.timeMs,
        ra: closest.ra,
        dec: closest.dec,
        altitude: closest.altitude,
        azimuth: closest.azimuth,
        rangeKm: closest.rangeKm,
        angle: closest.angle,
        epoch: closest.epoch,
        source: closest.source,
        illuminated: closest.illuminated ?? null,
      });
      run = [];
    };
    for (const s of list) {
      const prev = run[run.length - 1];
      if (prev && s.timeMs - prev.timeMs > gapMs) flush();
      run.push(s);
    }
    flush();
  }
  return passes.sort((a, b) => a.startMs - b.startMs);
}

/** Joins passes of the same satellite that were split across request windows. */
export function mergePasses(passes: SatPass[], gapMs = PASS_GAP_MS): SatPass[] {
  const sorted = [...passes].sort((a, b) => a.startMs - b.startMs);
  const indexBySat = new Map<string, number>();
  const out: SatPass[] = [];
  for (const p of sorted) {
    const key = satKey(p);
    const prevIdx = indexBySat.get(key);
    const prev = prevIdx !== undefined ? out[prevIdx] : undefined;
    if (prev && prevIdx !== undefined && p.startMs - prev.endMs <= gapMs) {
      const closer = p.angle !== null && (prev.angle === null || p.angle < prev.angle);
      const merged: SatPass = closer
        ? { ...p, startMs: prev.startMs, endMs: Math.max(prev.endMs, p.endMs) }
        : { ...prev, endMs: Math.max(prev.endMs, p.endMs) };
      merged.illuminated =
        merged.illuminated ?? prev.illuminated ?? p.illuminated ?? null;
      merged.sampleCount = prev.sampleCount + p.sampleCount;
      out[prevIdx] = merged;
    } else {
      indexBySat.set(key, out.length);
      out.push(p);
    }
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

/** Distinct pass events overlapping [startMs - buffer, endMs + buffer]. */
export function countOverlappingPasses(
  passes: SatPass[],
  startMs: number,
  endMs: number,
  bufferMs = 0,
): number {
  let n = 0;
  for (const p of passes) {
    if (p.startMs <= endMs + bufferMs && p.endMs >= startMs - bufferMs) n++;
  }
  return n;
}
