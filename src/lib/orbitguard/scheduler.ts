import { countOverlappingPasses } from "./passes";
import { formatTime } from "./time";
import {
  PRIORITY_RANK,
  type Block,
  type Candidate,
  type PlanMetrics,
  type SatPass,
  type Schedule,
  type Target,
} from "./types";

export const SLOT_STEP_MIN = 5;
const MIN = 60_000;

export interface CandidateOptions {
  sessionStartMs: number;
  sessionEndMs: number;
  minAltitude: number;
  bufferMin: number;
  stepMin?: number;
  /** Target altitude in degrees at a UTC instant */
  altitudeAt: (utcMs: number) => number;
}

/** Step A-C: candidate start times every `stepMin`, each scored for visibility and interference. */
export function buildCandidates(
  target: Target,
  passes: SatPass[],
  opts: CandidateOptions,
): Candidate[] {
  const step = (opts.stepMin ?? SLOT_STEP_MIN) * MIN;
  const duration = target.durationMin * MIN;
  const out: Candidate[] = [];
  for (let start = opts.sessionStartMs; start + duration <= opts.sessionEndMs; start += step) {
    const end = start + duration;
    let minAlt = Infinity;
    let maxAlt = -Infinity;
    // Visibility is checked across the whole block, once a minute and at its end.
    for (let t = start; t < end; t += MIN) {
      const a = opts.altitudeAt(t);
      if (a < minAlt) minAlt = a;
      if (a > maxAlt) maxAlt = a;
    }
    const last = opts.altitudeAt(end);
    minAlt = Math.min(minAlt, last);
    maxAlt = Math.max(maxAlt, last);
    out.push({
      startMs: start,
      endMs: end,
      minAlt,
      maxAlt,
      visible: Number.isFinite(minAlt) && minAlt >= opts.minAltitude,
      interference: countOverlappingPasses(passes, start, end, opts.bufferMin * MIN),
    });
  }
  return out;
}

const overlaps = (c: { startMs: number; endMs: number }, blocks: Block[]) =>
  blocks.some((b) => c.startMs < b.endMs && c.endMs > b.startMs);

function unscheduledReason(
  target: Target,
  candidates: Candidate[],
  minAltitude: number,
  sessionMinutes: number,
): string {
  if (candidates.length === 0) {
    return `Its ${target.durationMin}-minute observation does not fit in the ${Math.round(sessionMinutes)}-minute session.`;
  }
  const visible = candidates.filter((c) => c.visible);
  if (visible.length === 0) {
    const peak = Math.max(...candidates.map((c) => c.maxAlt));
    return `It never stays above the ${minAltitude}° minimum altitude for a full ${target.durationMin}-minute block during the session (highest altitude reached: ${peak.toFixed(1)}°).`;
  }
  return `All ${visible.length} intervals that meet the altitude requirement overlap observation blocks already allocated to other targets.`;
}

function toBlock(target: Target, c: Candidate, candidates: Candidate[]): Block {
  const peak = Math.max(0, ...candidates.filter((x) => x.visible).map((x) => x.interference));
  return {
    targetId: target.id,
    startMs: c.startMs,
    endMs: c.endMs,
    interference: c.interference,
    minAlt: c.minAlt,
    maxAlt: c.maxAlt,
    relativeScore: peak > 0 ? c.interference / peak : null,
  };
}

function finish(blocks: Block[], unscheduled: Schedule["unscheduled"]): Schedule {
  return {
    blocks: [...blocks].sort((a, b) => a.startMs - b.startMs),
    unscheduled,
    totalInterference: blocks.reduce((sum, b) => sum + b.interference, 0),
  };
}

export interface ScheduleContext {
  minAltitude: number;
  sessionStartMs: number;
  sessionEndMs: number;
  bufferMin?: number;
}

/** Step D: targets in the order entered, each at its earliest eligible interval. */
export function buildOriginalSchedule(
  targets: Target[],
  candidatesByTarget: Record<string, Candidate[]>,
  ctx: ScheduleContext,
): Schedule {
  const blocks: Block[] = [];
  const unscheduled: Schedule["unscheduled"] = [];
  const sessionMin = (ctx.sessionEndMs - ctx.sessionStartMs) / MIN;
  for (const target of targets) {
    const candidates = candidatesByTarget[target.id] ?? [];
    const pick = candidates.find((c) => c.visible && !overlaps(c, blocks));
    if (pick) blocks.push(toBlock(target, pick, candidates));
    else
      unscheduled.push({
        targetId: target.id,
        reason: unscheduledReason(target, candidates, ctx.minAltitude, sessionMin),
      });
  }
  return finish(blocks, unscheduled);
}

export interface OptimizedResult {
  schedule: Schedule;
  explanations: Record<string, string>;
  decisionFactors: Record<string, import("./types").DecisionFactors>;
}

const ordinal = (n: number) => {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
};

/**
 * Step E: greedy heuristic. Targets in priority order (Critical, High, Flexible;
 * entry order within a priority); each takes the eligible interval with the fewest
 * predicted crossing events, earliest first on a tie. Not a global optimum.
 */
export function buildOptimizedSchedule(
  targets: Target[],
  candidatesByTarget: Record<string, Candidate[]>,
  ctx: ScheduleContext,
  timezone = "UTC",
): OptimizedResult {
  const order = targets
    .map((t, i) => ({ t, i }))
    .sort((a, b) => PRIORITY_RANK[a.t.priority] - PRIORITY_RANK[b.t.priority] || a.i - b.i)
    .map((x) => x.t);
  const blocks: Block[] = [];
  const unscheduled: Schedule["unscheduled"] = [];
  const explanations: Record<string, string> = {};
  const decisionFactors: Record<string, import("./types").DecisionFactors> = {};
  const sessionMin = (ctx.sessionEndMs - ctx.sessionStartMs) / MIN;
  const bufferNote =
    ctx.bufferMin && ctx.bufferMin > 0
      ? ` (including a ${ctx.bufferMin}-minute safety buffer on each side)`
      : "";

  for (let idx = 0; idx < order.length; idx++) {
    const target = order[idx]!;
    const rankPos = idx + 1;
    const candidates = candidatesByTarget[target.id] ?? [];
    const visible = candidates.filter((c) => c.visible);
    const filteredByAlt = candidates.length - visible.length;
    const eligible = visible.filter((c) => !overlaps(c, blocks));
    const blocked = visible.length - eligible.length;
    let pick: Candidate | undefined;
    for (const c of eligible) {
      if (!pick || c.interference < pick.interference) pick = c;
    }
    if (!pick) {
      const reason = unscheduledReason(target, candidates, ctx.minAltitude, sessionMin);
      unscheduled.push({ targetId: target.id, reason });
      explanations[target.id] = `Not scheduled. ${reason}`;
      decisionFactors[target.id] = {
        crossings: {
          influenced: false,
          summary: "Not reached because no eligible interval remained.",
        },
        altitude: {
          influenced: candidates.length > 0 && visible.length === 0,
          summary:
            candidates.length === 0
              ? "Not evaluated because the duration exceeded the session."
              : visible.length === 0
                ? `Excluded all ${candidates.length} candidate interval${candidates.length === 1 ? "" : "s"} below ${ctx.minAltitude}°.`
                : `${visible.length} interval${visible.length === 1 ? "" : "s"} met the ${ctx.minAltitude}° minimum.`,
        },
        duration: {
          influenced: candidates.length === 0 || (visible.length === 0 && candidates.length > 0),
          summary:
            candidates.length === 0
              ? `${target.durationMin} min did not fit in the ${Math.round(sessionMin)}-min session.`
              : `Requires a continuous ${target.durationMin}-min block.`,
        },
        priority: {
          influenced: blocked > 0,
          summary:
            blocked > 0
              ? `${target.priority} (${ordinal(rankPos)} of ${order.length}): earlier targets occupied all ${visible.length} visible interval${visible.length === 1 ? "" : "s"}.`
              : `${target.priority} (${ordinal(rankPos)} of ${order.length}).`,
        },
      };
      continue;
    }
    blocks.push(toBlock(target, pick, candidates));
    const counts = eligible.map((c) => c.interference);
    const lo = Math.min(...counts);
    const hi = Math.max(...counts);
    const ties = eligible.filter((c) => c.interference === pick.interference).length;
    const crossingsDiffer = lo !== hi;
    const crossingsSummary = crossingsDiffer
      ? `Chose ${pick.interference} predicted crossing${pick.interference === 1 ? "" : "s"} (lowest in range ${lo}–${hi}${ties > 1 ? `, ${ties} tied so earliest selected` : ""}).`
      : eligible.length === 1
        ? `Only 1 eligible interval existed (${pick.interference} predicted crossing${pick.interference === 1 ? "" : "s"}).`
        : `All ${eligible.length} eligible intervals had ${pick.interference} predicted crossing${pick.interference === 1 ? "" : "s"}, so the earliest was chosen.`;
    const altitudeSummary =
      filteredByAlt > 0
        ? `Excluded ${filteredByAlt} of ${candidates.length} interval${candidates.length === 1 ? "" : "s"} below ${ctx.minAltitude}°. Selected window stays at ${pick.minAlt.toFixed(1)}°–${pick.maxAlt.toFixed(1)}°.`
        : candidates.length === 1
          ? `The single interval met the ${ctx.minAltitude}° minimum (${pick.minAlt.toFixed(1)}°–${pick.maxAlt.toFixed(1)}° during block).`
          : `All ${candidates.length} intervals met the ${ctx.minAltitude}° minimum (${pick.minAlt.toFixed(1)}°–${pick.maxAlt.toFixed(1)}° during block).`;
    const durationSummary = `Fits a continuous ${target.durationMin}-minute block inside the ${Math.round(sessionMin)}-minute session (${candidates.length} candidate start${candidates.length === 1 ? "" : "s"} evaluated).`;
    const prioritySummary =
      blocked > 0
        ? `${target.priority} (${ordinal(rankPos)} of ${order.length}): ${blocked} visible interval${blocked === 1 ? "" : "s"} reserved by higher-priority or earlier targets.`
        : `${target.priority} (${ordinal(rankPos)} of ${order.length}): no visible intervals were blocked by earlier targets.`;

    decisionFactors[target.id] = {
      crossings: { influenced: crossingsDiffer, summary: crossingsSummary },
      altitude: { influenced: filteredByAlt > 0, summary: altitudeSummary },
      duration: { influenced: true, summary: durationSummary },
      priority: { influenced: blocked > 0 || order.length > 1, summary: prioritySummary },
    };

    const parts = [
      crossingsDiffer
        ? `${formatTime(pick.startMs, timezone)}–${formatTime(pick.endMs, timezone)} has ${pick.interference} predicted satellite crossing event${pick.interference === 1 ? "" : "s"}${bufferNote}, the lowest count among the ${eligible.length} eligible candidate interval${eligible.length === 1 ? "" : "s"} (range: ${lo}–${hi}).`
        : eligible.length === 1
          ? `${formatTime(pick.startMs, timezone)}–${formatTime(pick.endMs, timezone)} was selected because it was the only eligible interval (${pick.interference} predicted satellite crossing event${pick.interference === 1 ? "" : "s"}${bufferNote}).`
          : `${formatTime(pick.startMs, timezone)}–${formatTime(pick.endMs, timezone)} was selected because all ${eligible.length} eligible intervals had ${pick.interference} predicted satellite crossing event${pick.interference === 1 ? "" : "s"}${bufferNote}, so the earliest was chosen.`,
      crossingsDiffer
        ? ties > 1
          ? `${ties} eligible intervals tied at that lowest count, so the earliest was chosen.`
          : "No other eligible interval matched that lowest count."
        : "",
      filteredByAlt > 0
        ? `Target altitude excluded ${filteredByAlt} candidate interval${filteredByAlt === 1 ? "" : "s"} below the ${ctx.minAltitude}° minimum; this window stays between ${pick.minAlt.toFixed(1)}° and ${pick.maxAlt.toFixed(1)}°.`
        : `Target altitude stayed between ${pick.minAlt.toFixed(1)}° and ${pick.maxAlt.toFixed(1)}° across the block, above the ${ctx.minAltitude}° minimum (no intervals were excluded by altitude).`,
      `Observation duration (${target.durationMin} min) determined the ${candidates.length} candidate start${candidates.length === 1 ? "" : "s"} that fit inside the ${Math.round(sessionMin)}-minute session.`,
      blocked > 0
        ? `Scientific priority (${target.priority}, scheduled ${ordinal(rankPos)} of ${order.length}) mattered because ${blocked} visible interval${blocked === 1 ? " was" : "s were"} already assigned to targets scheduled earlier.`
        : `Scientific priority (${target.priority}, scheduled ${ordinal(rankPos)} of ${order.length}) gave this target unblocked access to all ${visible.length} visible interval${visible.length === 1 ? "" : "s"}.`,
    ].filter(Boolean);
    explanations[target.id] = parts.join(" ");
  }
  return { schedule: finish(blocks, unscheduled), explanations, decisionFactors };
}

/** Step F. No percentage when the original schedule already has zero predicted events. */
export function computeMetrics(
  requested: number,
  original: Schedule,
  optimized: Schedule,
): PlanMetrics {
  const o = original.totalInterference;
  const n = optimized.totalInterference;
  return {
    requested,
    scheduledOriginal: original.blocks.length,
    scheduledOptimized: optimized.blocks.length,
    unscheduledOptimized: optimized.unscheduled.length,
    originalEvents: o,
    optimizedEvents: n,
    reductionPct: o > 0 ? ((o - n) / o) * 100 : null,
  };
}
