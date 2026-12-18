import { buildCandidates, buildOptimizedSchedule, buildOriginalSchedule, computeMetrics, SLOT_STEP_MIN } from "./scheduler";
import type { Candidate, Mode, PlanDataOrigin, PlanResult, ResolvedSession, SatPass, Target } from "./types";
import { createAltitudeCache } from "./visibility";

export interface AssemblePlanOptions {
  dataOrigin?: PlanDataOrigin;
  isPartial?: boolean;
  missingTargetIds?: string[];
  apiVersion?: string | null;
  providerSource?: string | null;
}

/** Turns satellite passes (live, snapshot, or demo) into both schedules and their comparison. */
export function assemblePlan(
  session: ResolvedSession,
  targets: Target[],
  passesByTarget: Record<string, SatPass[]>,
  mode: Mode,
  retrievedAt: number,
  options: AssemblePlanOptions = {},
): PlanResult {
  const altitudeCache = createAltitudeCache(session);
  const candidatesByTarget: Record<string, Candidate[]> = {};
  for (const t of targets) {
    candidatesByTarget[t.id] = buildCandidates(t, passesByTarget[t.id] ?? [], {
      sessionStartMs: session.sessionStartMs,
      sessionEndMs: session.sessionEndMs,
      minAltitude: session.minAltitude,
      bufferMin: session.bufferMin,
      altitudeAt: (ms) => altitudeCache.altitudeAt(t.ra, t.dec, ms),
    });
  }
  const ctx = {
    minAltitude: session.minAltitude,
    sessionStartMs: session.sessionStartMs,
    sessionEndMs: session.sessionEndMs,
    bufferMin: session.bufferMin,
  };
  const original = buildOriginalSchedule(targets, candidatesByTarget, ctx);
  const { schedule: optimized, explanations, decisionFactors } = buildOptimizedSchedule(
    targets,
    candidatesByTarget,
    ctx,
    session.timezone,
  );
  return {
    id: `plan-${retrievedAt}`,
    createdAt: retrievedAt,
    mode,
    dataOrigin: options.dataOrigin ?? (mode === "demo" ? "demo" : "live"),
    isPartial: options.isPartial ?? false,
    missingTargetIds: options.missingTargetIds ?? [],
    apiVersion: options.apiVersion ?? null,
    providerSource: options.providerSource ?? null,
    session,
    targets,
    passesByTarget,
    candidatesByTarget,
    retrievedAt,
    original,
    optimized,
    explanations,
    decisionFactors,
    metrics: computeMetrics(targets.length, original, optimized),
    slotStepMin: SLOT_STEP_MIN,
  };
}
