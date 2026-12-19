export type Priority = "Critical" | "High" | "Flexible";
export type DataSource = "any" | "celestrak" | "spacetrack";
export type Mode = "live" | "demo";

export const PRIORITIES: Priority[] = ["Critical", "High", "Flexible"];
export const PRIORITY_RANK: Record<Priority, number> = { Critical: 0, High: 1, Flexible: 2 };

export interface Target {
  id: string;
  name: string;
  /** Right Ascension, degrees (ICRS / J2000) */
  ra: number;
  /** Declination, degrees (ICRS / J2000) */
  dec: number;
  durationMin: number;
  priority: Priority;
}

/** Raw form values. Numbers stay as text until validated. */
export interface PlannerInputs {
  observatoryName: string;
  latitude: string;
  longitude: string;
  elevation: string;
  timezone: string;
  date: string;
  startTime: string;
  endTime: string;
  endsNextDay: boolean;
  minAltitude: string;
  dataSource: DataSource;
  telescopeName: string;
  fovRadius: string;
  bufferMin: string;
  targets: Target[];
}

/** Validated, numeric session settings used by every calculation. */
export interface ResolvedSession {
  observatoryName: string;
  telescopeName: string;
  latitude: number;
  longitude: number;
  elevation: number;
  timezone: string;
  date: string;
  sessionStartMs: number;
  sessionEndMs: number;
  minAltitude: number;
  fovRadius: number;
  bufferMin: number;
  dataSource: DataSource;
}

/**
 * One predicted pass of one satellite through the field of view: consecutive
 * in-FOV position samples of the same satellite grouped together.
 */
export interface SatPass {
  noradId: number | null;
  name: string;
  startMs: number;
  endMs: number;
  sampleCount: number;
  /** Sample closest to the field-of-view centre */
  closestMs: number;
  ra: number | null;
  dec: number | null;
  altitude: number | null;
  azimuth: number | null;
  rangeKm: number | null;
  angle: number | null;
  epoch: string | null;
  source: string | null;
  /** True when the live query requested illuminated-only passes or the API reported it; null when unknown/demo. */
  illuminated?: boolean | null;
}

export interface DecisionFactor {
  influenced: boolean;
  summary: string;
}

export interface DecisionFactors {
  crossings: DecisionFactor;
  altitude: DecisionFactor;
  duration: DecisionFactor;
  priority: DecisionFactor;
}

export interface Candidate {
  startMs: number;
  endMs: number;
  /** Lowest target altitude sampled across the block, degrees */
  minAlt: number;
  maxAlt: number;
  visible: boolean;
  /** Distinct predicted pass events overlapping the block (plus buffer) */
  interference: number;
}

export interface Block {
  targetId: string;
  startMs: number;
  endMs: number;
  interference: number;
  minAlt: number;
  maxAlt: number;
  /** interference / highest count among this target's visible slots; null when that is 0 */
  relativeScore: number | null;
}

export interface Unscheduled {
  targetId: string;
  reason: string;
}

export interface Schedule {
  blocks: Block[];
  unscheduled: Unscheduled[];
  totalInterference: number;
}

export interface PlanMetrics {
  requested: number;
  scheduledOriginal: number;
  scheduledOptimized: number;
  unscheduledOptimized: number;
  originalEvents: number;
  optimizedEvents: number;
  /** null when the original schedule has zero predicted events */
  reductionPct: number | null;
}

export type PlanDataOrigin = "live" | "snapshot" | "demo";

export interface PlanResult {
  id: string;
  createdAt: number;
  mode: Mode;
  dataOrigin?: PlanDataOrigin;
  isPartial?: boolean;
  missingTargetIds?: string[];
  apiVersion?: string | null;
  providerSource?: string | null;
  session: ResolvedSession;
  targets: Target[];
  passesByTarget: Record<string, SatPass[]>;
  candidatesByTarget: Record<string, Candidate[]>;
  retrievedAt: number;
  original: Schedule;
  optimized: Schedule;
  explanations: Record<string, string>;
  decisionFactors?: Record<string, DecisionFactors>;
  metrics: PlanMetrics;
  slotStepMin: number;
}

export interface FovRequest {
  latitude: number;
  longitude: number;
  elevation: number;
  startTimeJd: number;
  durationSec: number;
  ra: number;
  dec: number;
  fovRadius: number;
  dataSource: "any" | "celestrak" | "spacetrack";
}

export interface RpcTimingMetrics {
  requestMs?: number;
  parseMs?: number;
  payloadBytes?: number;
}

export type TaskErrorKind =
  | "timeout"
  | "upstream"
  | "network"
  | "unavailable"
  | "too_many_results";

export type SubmitResult =
  | { ok: true; taskId: string; metrics?: RpcTimingMetrics }
  | { ok: false; error: string; errorKind?: TaskErrorKind; metrics?: RpcTimingMetrics };

export type StatusResult =
  | {
      state: "pending";
      upstreamStatus?: string;
      progressPct?: number | null;
      message?: string | null;
      metrics?: RpcTimingMetrics;
    }
  | {
      state: "failed";
      error: string;
      upstreamStatus?: string;
      errorKind?: TaskErrorKind;
      taskUnavailable?: boolean;
      metrics?: RpcTimingMetrics;
    }
  | {
      state: "success";
      passes: SatPass[];
      totalSatellites: number;
      sampleCount: number;
      retrievedAt: number;
      apiVersion?: string | null;
      providerSource?: string | null;
      metrics?: RpcTimingMetrics;
    };

