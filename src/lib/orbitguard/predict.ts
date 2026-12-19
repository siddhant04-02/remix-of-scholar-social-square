import type { PersistedTaskStatus, WindowTaskSnapshot } from "./cache";
import { mergePasses } from "./passes";
import { utcMsToJulianDate } from "./time";
import type {
  FovRequest,
  ResolvedSession,
  SatPass,
  StatusResult,
  SubmitResult,
  Target,
  TaskErrorKind,
} from "./types";

/** Legacy window duration (30 minutes), preserved for resuming existing tasks without resubmission. */
export const LEGACY_WINDOW_SEC = 1800;
/** Default window duration for new live SatChecker requests (60 minutes). */
export const WINDOW_SEC = 3600;
/** Controlled maximum concurrent requests to SatChecker. */
export const MAX_CONCURRENCY = 4;
/** Maximum newly submitted upstream tasks allowed in flight simultaneously across all targets. */
export const MAX_IN_FLIGHT_TASKS = 4;
/** Minimum window size allowed when splitting a request after a too_many_results error. */
export const MIN_SPLIT_WINDOW_SEC = 900;
/** Shared global deadline for a multi-target plan retrieval (300 seconds / 5 minutes). */
export const GLOBAL_DEADLINE_MS = 300_000;
/** Initial adaptive polling interval and bounded exponential backoff cap. */
export const INITIAL_POLL_MS = 3_000;
export const MAX_POLL_INTERVAL_MS = 10_000;
const POLL_BACKOFF_FACTOR = 1.5;
const SUBMIT_RETRY_DELAY_MS = 1_500;
const MAX_TRANSIENT_SUBMIT_RETRIES = 1;
const MAX_TRANSIENT_POLL_ERRORS = 2;

const isTransientError = (message: string, errorKind?: TaskErrorKind) =>
  errorKind === "timeout" ||
  errorKind === "network" ||
  message === "SatChecker did not answer in time." ||
  message === "SatChecker could not be reached.";

const norm = (n: number) => Number(n.toFixed(6));

function matchesSessionAndTarget(
  saved: WindowTaskSnapshot,
  session: ResolvedSession,
  target: Target,
  windowStartMs: number,
  durationSec: number,
  windowSec: number,
): boolean {
  const p = saved.params;
  return (
    saved.mode === "live" &&
    saved.windowStartMs === windowStartMs &&
    Math.round(saved.durationSec) === Math.round(durationSec) &&
    p.latitude === norm(session.latitude) &&
    p.longitude === norm(session.longitude) &&
    p.elevation === Math.round(session.elevation * 100) / 100 &&
    p.sessionStartMs === session.sessionStartMs &&
    p.sessionEndMs === session.sessionEndMs &&
    p.fovRadius === norm(session.fovRadius) &&
    p.dataSource === session.dataSource &&
    p.ra === norm(target.ra) &&
    p.dec === norm(target.dec) &&
    p.illuminatedOnly === true &&
    p.beforeOnly === true &&
    p.groupBy === "satellite" &&
    p.windowSec === Math.round(windowSec)
  );
}

export interface PredictApi {
  submit: (args: { data: FovRequest }) => Promise<SubmitResult>;
  status: (args: { data: { taskId: string; fovRadius: number } }) => Promise<StatusResult>;
}

export type TargetRunState =
  | "queued"
  | "submitting"
  | "polling"
  | "completed"
  | "failed"
  | "timed_out"
  | "cancelled";

export interface TargetProgress {
  targetId: string;
  targetName: string;
  state: TargetRunState;
  upstreamStatus: string | null;
  progressPct: number | null;
  jobsSubmitted: number;
  jobsDone: number;
  jobsFailed: number;
  jobsTotal: number;
  resumedJobs: number;
  sampleCount: number | null;
  passCount: number | null;
  error: string | null;
}

export interface Progress {
  done: number;
  total: number;
  label: string;
  requestedTargets: number;
  submitted: number;
  completed: number;
  processing: number;
  failed: number;
  elapsedMs: number;
  deadlineMs: number;
  targets: TargetProgress[];
}

export interface FailedTargetInfo {
  targetId: string;
  targetName: string;
  error: string;
  timedOut: boolean;
  errorKind?: TaskErrorKind | "deadline";
  completedWindows: number;
  totalWindows: number;
  pendingTaskIds: string[];
}

export interface TargetMeta {
  totalSatellites: number;
  sampleCount: number;
  retrievedAt: number;
  /** Earliest constituent window expiry when available; undefined lets cache apply default TTL from retrievedAt. */
  expiresAt?: number;
  windowSec: number;
  apiVersion: string | null;
  providerSource: string | null;
}

export interface JobTaskSummary {
  targetId: string;
  targetName: string;
  windowStartMs: number;
  durationSec: number;
  windowSec: number;
  taskId: string | null;
  state: "queued" | "submitting" | "pending" | "success" | "failed" | "timed_out" | "cancelled" | "split";
  upstreamStatus: string | null;
  progressPct: number | null;
  submittedAt: number | null;
  lastError: string | null;
  resumed: boolean;
}

export interface WindowTaskUpdate {
  target: Target;
  windowStartMs: number;
  durationSec: number;
  windowSec: number;
  taskId: string | null;
  status: PersistedTaskStatus;
  upstreamStatus: string | null;
  progressPct: number | null;
  submittedAt: number | null;
  lastError: string | null;
  passes?: SatPass[];
  totalSatellites?: number;
  sampleCount?: number;
  retrievedAt?: number;
  apiVersion?: string | null;
  providerSource?: string | null;
}

export interface TaskTimingMetric {
  targetId: string;
  windowStartMs: number;
  windowDurationSec: number;
  submitMs: number | null;
  timeToFirstStatusMs: number | null;
  timeToSuccessMs: number | null;
  pollCount: number;
  parseMs: number;
  idbWriteMs: number;
  payloadBytes: number;
}

export interface LiveMetricsSummary {
  avgSubmitMs: number | null;
  avgTimeToFirstStatusMs: number | null;
  avgTimeToSuccessMs: number | null;
  totalPolls: number;
  totalParseMs: number;
  totalIdbWriteMs: number;
  totalPayloadBytes: number;
}

export interface LiveFetchOutcome {
  passesByTarget: Record<string, SatPass[]>;
  partialPassesByTarget: Record<string, SatPass[]>;
  metaByTarget: Record<string, TargetMeta>;
  completedTargetIds: string[];
  failedTargets: FailedTargetInfo[];
  tasks: JobTaskSummary[];
  completedWindows: number;
  totalWindows: number;
  resumableTaskCount: number;
  timedOut: boolean;
  cancelled: boolean;
  elapsedMs: number;
  retrievedAt: number;
  apiVersion: string | null;
  providerSource: string | null;
  stats: {
    totalJobs: number;
    completedJobs: number;
    failedJobs: number;
    resumedJobs: number;
    splitJobs: number;
    maxActiveRequests: number;
    maxNewInFlight: number;
    maxConcurrentPerTaskId: number;
  };
  metrics: {
    tasks: TaskTimingMetric[];
    summary: LiveMetricsSummary;
  };
}

export interface FetchLiveOptions {
  concurrency?: number;
  maxInFlight?: number;
  deadlineMs?: number;
  initialPollMs?: number;
  maxPollIntervalMs?: number;
  submitRetryDelayMs?: number;
  /** Default window scheme for targets without an explicit override or legacy saved tasks (defaults to WINDOW_SEC = 3600). */
  windowSec?: number;
  /** Optional per-target window scheme override (e.g., preserving 1800s for targets with existing pending legacy tasks). */
  windowSecByTarget?: Record<string, number>;
  /** Optional persisted task records matching this session; pending tasks are polled without re-submitting and fresh completed windows are reused. */
  savedTasks?: WindowTaskSnapshot[];
  /** Optional callback invoked whenever a window task is submitted, polled, completed, failed, or expired. */
  onTaskUpdate?: (update: WindowTaskUpdate) => void | Promise<unknown>;
  /** Optional callback invoked immediately when all windows for a target finish, allowing eager snapshot persistence. */
  onTargetComplete?: (targetId: string, passes: SatPass[], meta: TargetMeta) => void | Promise<unknown>;
}

export class PredictionError extends Error {
  outcome?: LiveFetchOutcome;
  constructor(message: string, outcome?: LiveFetchOutcome) {
    super(message);
    if (outcome !== undefined) this.outcome = outcome;
  }
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<boolean>((resolve) => {
    if (signal.aborted) return resolve(false);
    if (ms <= 0) return resolve(true);
    const onAbort = () => {
      clearTimeout(id);
      resolve(false);
    };
    const id = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });

interface Job {
  index: number;
  target: Target;
  startMs: number;
  durationSec: number;
  windowSec: number;
  state: "queued" | "submitting" | "pending" | "success" | "failed" | "timed_out" | "cancelled" | "split";
  taskId: string | null;
  upstreamStatus: string | null;
  progressPct: number | null;
  submittedAt: number | null;
  error: string | null;
  errorKind?: TaskErrorKind;
  taskUnavailable?: boolean;
  resumed: boolean;
  transientErrors: number;
  pollIntervalMs: number;
  nextPollAt: number;
  lastPolledAt: number;
  passes: SatPass[];
  totalSatellites: number;
  sampleCount: number;
  retrievedAt: number | null;
  expiresAt: number | null;
  apiVersion: string | null;
  providerSource: string | null;
  lastPersistedSig: string | null;
  metrics: TaskTimingMetric;
}

const createEmptyMetric = (
  targetId: string,
  windowStartMs: number,
  windowDurationSec: number,
): TaskTimingMetric => ({
  targetId,
  windowStartMs,
  windowDurationSec,
  submitMs: null,
  timeToFirstStatusMs: null,
  timeToSuccessMs: null,
  pollCount: 0,
  parseMs: 0,
  idbWriteMs: 0,
  payloadBytes: 0,
});

const avgOf = (values: number[]): number | null =>
  values.length > 0 ? Math.round(values.reduce((sum, v) => sum + v, 0) / values.length) : null;

/**
 * Controlled concurrent two-phase live SatChecker orchestration:
 * 1) Preserves legacy 1800s saved tasks and resumes persisted pending task IDs
 *    without duplicating submissions; defaults new targets to 3600s windows.
 * 2) Orders new window submissions fairly in round-robin order across targets
 *    with bounded in-flight admission (`MAX_IN_FLIGHT_TASKS = 4`).
 * 3) Polls pending task IDs fairly across targets via short-lived RPC calls with
 *    synchronous per-taskId reservation so two workers never poll the same taskId.
 * 4) Splits a window into smaller contiguous intervals on explicit SatChecker
 *    `too_many_results` errors without duplicating or colliding with legacy keys.
 *
 * Preserves all completed window results even when another window fails or times out.
 * Never invents data or substitutes Demo Mode results.
 */
export async function fetchLivePredictions(
  session: ResolvedSession,
  targets: Target[],
  api: PredictApi,
  onProgress: (p: Progress) => void,
  signal: AbortSignal,
  options: FetchLiveOptions = {},
): Promise<LiveFetchOutcome> {
  const concurrency = Math.max(1, options.concurrency ?? MAX_CONCURRENCY);
  const maxInFlight = Math.max(1, options.maxInFlight ?? MAX_IN_FLIGHT_TASKS);
  const deadlineMs = Math.max(1_000, options.deadlineMs ?? GLOBAL_DEADLINE_MS);
  const initialPollMs = Math.max(0, options.initialPollMs ?? INITIAL_POLL_MS);
  const maxPollIntervalMs = Math.max(initialPollMs, options.maxPollIntervalMs ?? MAX_POLL_INTERVAL_MS);
  const submitRetryDelayMs = Math.max(0, options.submitRetryDelayMs ?? SUBMIT_RETRY_DELAY_MS);
  const defaultWindowSec = Math.round(options.windowSec ?? WINDOW_SEC);
  const savedTasks = options.savedTasks ?? [];
  const nowStart = Date.now();

  const startedAt = nowStart;
  const deadlineAt = startedAt + deadlineMs;

  const persistPromises: Promise<void>[] = [];
  const emittedCompletedTargets = new Set<string>();
  const makePendingSig = (
    status: PersistedTaskStatus,
    taskId: string | null,
    upstreamStatus: string | null,
    progressPct: number | null,
    error: string | null,
  ) => `${status}|${taskId ?? ""}|${upstreamStatus ?? ""}|${progressPct ?? ""}|${error ?? ""}`;

  const notifyTaskUpdate = (job: Job, status: PersistedTaskStatus, overrideTaskId?: string | null) => {
    if (!options.onTaskUpdate) return;
    const effectiveTaskId = overrideTaskId !== undefined ? overrideTaskId : job.taskId;
    const sig = makePendingSig(
      status,
      effectiveTaskId,
      job.upstreamStatus,
      job.progressPct,
      job.error,
    );
    // Avoid redundant IndexedDB writes when a pending task's persisted metadata has not changed.
    if (status === "pending" && job.lastPersistedSig === sig) {
      return;
    }
    job.lastPersistedSig = sig;
    const payload: WindowTaskUpdate = {
      target: job.target,
      windowStartMs: job.startMs,
      durationSec: job.durationSec,
      windowSec: job.windowSec,
      taskId: effectiveTaskId,
      status,
      upstreamStatus: job.upstreamStatus,
      progressPct: job.progressPct,
      submittedAt: job.submittedAt,
      lastError: job.error,
      ...(status === "completed"
        ? {
            passes: job.passes,
            totalSatellites: job.totalSatellites,
            sampleCount: job.sampleCount,
            retrievedAt: job.retrievedAt ?? Date.now(),
            apiVersion: job.apiVersion,
            providerSource: job.providerSource,
          }
        : {}),
    };
    const writeStart = Date.now();
    try {
      const maybe = options.onTaskUpdate(payload);
      if (maybe && typeof (maybe as PromiseLike<unknown>).then === "function") {
        persistPromises.push(
          Promise.resolve(maybe).then(
            () => {
              job.metrics.idbWriteMs += Date.now() - writeStart;
            },
            () => {
              if (job.lastPersistedSig === sig) job.lastPersistedSig = null;
              job.metrics.idbWriteMs += Date.now() - writeStart;
            },
          ),
        );
      } else {
        job.metrics.idbWriteMs += Date.now() - writeStart;
      }
    } catch {
      if (job.lastPersistedSig === sig) job.lastPersistedSig = null;
      job.metrics.idbWriteMs += Date.now() - writeStart;
    }
  };

  const makeJobFromSavedOrNew = (
    target: Target,
    startMs: number,
    durationSec: number,
    windowSec: number,
    saved?: WindowTaskSnapshot,
  ): Job => {
    const roundedDur = Math.round(durationSec);
    if (saved && saved.status === "completed" && Array.isArray(saved.passes)) {
      return {
        index: 0,
        target,
        startMs,
        durationSec: roundedDur,
        windowSec,
        state: "success",
        taskId: saved.taskId,
        upstreamStatus: "SUCCESS",
        progressPct: 100,
        submittedAt: saved.submittedAt,
        error: null,
        resumed: true,
        transientErrors: 0,
        pollIntervalMs: initialPollMs,
        nextPollAt: 0,
        lastPolledAt: 0,
        passes: saved.passes,
        totalSatellites: saved.totalSatellites ?? 0,
        sampleCount: saved.sampleCount ?? 0,
        retrievedAt: saved.retrievedAt ?? saved.updatedAt,
        expiresAt: saved.expiresAt,
        apiVersion: saved.apiVersion ?? null,
        providerSource: saved.providerSource ?? null,
        lastPersistedSig: null,
        metrics: createEmptyMetric(target.id, startMs, roundedDur),
      };
    }
    if (saved && saved.status === "pending" && saved.taskId) {
      const upstreamStatus = saved.upstreamStatus ?? "PENDING";
      const progressPct = saved.progressPct ?? null;
      return {
        index: 0,
        target,
        startMs,
        durationSec: roundedDur,
        windowSec,
        state: "pending",
        taskId: saved.taskId,
        upstreamStatus,
        progressPct,
        submittedAt: saved.submittedAt,
        error: null,
        resumed: true,
        transientErrors: 0,
        pollIntervalMs: initialPollMs,
        nextPollAt: nowStart,
        lastPolledAt: 0,
        passes: [],
        totalSatellites: 0,
        sampleCount: 0,
        retrievedAt: null,
        expiresAt: saved.expiresAt,
        apiVersion: null,
        providerSource: null,
        lastPersistedSig: makePendingSig("pending", saved.taskId, upstreamStatus, progressPct, null),
        metrics: createEmptyMetric(target.id, startMs, roundedDur),
      };
    }
    return {
      index: 0,
      target,
      startMs,
      durationSec: roundedDur,
      windowSec,
      state: "queued",
      taskId: null,
      upstreamStatus: null,
      progressPct: null,
      submittedAt: null,
      error: null,
      resumed: false,
      transientErrors: 0,
      pollIntervalMs: initialPollMs,
      nextPollAt: 0,
      lastPolledAt: 0,
      passes: [],
      totalSatellites: 0,
      sampleCount: 0,
      retrievedAt: null,
      expiresAt: null,
      apiVersion: null,
      providerSource: null,
      lastPersistedSig: null,
      metrics: createEmptyMetric(target.id, startMs, roundedDur),
    };
  };

  const findSaved = (
    target: Target,
    startMs: number,
    durationSec: number,
    windowSec: number,
  ): WindowTaskSnapshot | undefined =>
    savedTasks.find(
      (rec) =>
        rec.expiresAt > nowStart &&
        matchesSessionAndTarget(rec, session, target, startMs, durationSec, windowSec),
    );

  // Recursively expand a window if split child records exist under the same windowSec scheme.
  const expandWindowJobs = (
    target: Target,
    startMs: number,
    durationSec: number,
    windowSec: number,
  ): Job[] => {
    const roundedDur = Math.round(durationSec);
    const direct = findSaved(target, startMs, roundedDur, windowSec);
    if (direct && (direct.status === "completed" || (direct.status === "pending" && direct.taskId))) {
      return [makeJobFromSavedOrNew(target, startMs, roundedDur, windowSec, direct)];
    }
    if (windowSec > LEGACY_WINDOW_SEC && roundedDur > MIN_SPLIT_WINDOW_SEC) {
      const firstHalfSec = Math.floor(roundedDur / 2);
      const secondHalfSec = roundedDur - firstHalfSec;
      const hasSplitDescendant = savedTasks.some(
        (rec) =>
          rec.expiresAt > nowStart &&
          rec.mode === "live" &&
          rec.params.windowSec === Math.round(windowSec) &&
          rec.params.ra === norm(target.ra) &&
          rec.params.dec === norm(target.dec) &&
          rec.params.sessionStartMs === session.sessionStartMs &&
          rec.params.sessionEndMs === session.sessionEndMs &&
          rec.params.fovRadius === norm(session.fovRadius) &&
          rec.params.dataSource === session.dataSource &&
          rec.params.latitude === norm(session.latitude) &&
          rec.params.longitude === norm(session.longitude) &&
          rec.params.elevation === Math.round(session.elevation * 100) / 100 &&
          rec.windowStartMs >= startMs &&
          rec.windowStartMs + rec.durationSec * 1000 <= startMs + roundedDur * 1000 &&
          rec.durationSec < roundedDur &&
          (rec.status === "completed" || (rec.status === "pending" && Boolean(rec.taskId))),
      );
      if (hasSplitDescendant) {
        return [
          ...expandWindowJobs(target, startMs, firstHalfSec, windowSec),
          ...expandWindowJobs(target, startMs + firstHalfSec * 1000, secondHalfSec, windowSec),
        ];
      }
    }
    return [makeJobFromSavedOrNew(target, startMs, roundedDur, windowSec, direct)];
  };

  // Determine each target's window scheme: preserve legacy 1800s if any fresh legacy record exists.
  const windowSecByTarget: Record<string, number> = {};
  const perTargetJobs: Job[][] = targets.map((target) => {
    const explicit = options.windowSecByTarget?.[target.id];
    let scheme = explicit !== undefined ? Math.round(explicit) : defaultWindowSec;
    if (explicit === undefined) {
      const hasLegacyActive = savedTasks.some(
        (rec) =>
          rec.expiresAt > nowStart &&
          rec.mode === "live" &&
          rec.params.windowSec === LEGACY_WINDOW_SEC &&
          rec.params.ra === norm(target.ra) &&
          rec.params.dec === norm(target.dec) &&
          rec.params.sessionStartMs === session.sessionStartMs &&
          rec.params.sessionEndMs === session.sessionEndMs &&
          rec.params.fovRadius === norm(session.fovRadius) &&
          rec.params.dataSource === session.dataSource &&
          rec.params.latitude === norm(session.latitude) &&
          rec.params.longitude === norm(session.longitude) &&
          rec.params.elevation === Math.round(session.elevation * 100) / 100 &&
          (rec.status === "completed" || (rec.status === "pending" && Boolean(rec.taskId))),
      );
      if (hasLegacyActive) scheme = LEGACY_WINDOW_SEC;
    }
    windowSecByTarget[target.id] = scheme;

    const targetList: Job[] = [];
    for (let s = session.sessionStartMs; s < session.sessionEndMs; s += scheme * 1000) {
      const durationSec = Math.max(
        60,
        Math.round(Math.min(scheme * 1000, session.sessionEndMs - s) / 1000),
      );
      targetList.push(...expandWindowJobs(target, s, durationSec, scheme));
    }
    return targetList;
  });

  // Window-major round-robin interleaving across targets: [M0, A0, O0, P0, M1, A1, O1, P1, ...]
  const jobs: Job[] = [];
  const maxWindowsPerTarget = perTargetJobs.reduce((m, list) => Math.max(m, list.length), 0);
  for (let wIdx = 0; wIdx < maxWindowsPerTarget; wIdx++) {
    for (const targetList of perTargetJobs) {
      const j = targetList[wIdx];
      if (!j) continue;
      j.index = jobs.length;
      jobs.push(j);
    }
  }

  let nextDynamicIndex = jobs.length;
  let splitJobs = 0;

  const runController = new AbortController();
  let timedOut = false;
  let userCancelled = signal.aborted;

  const onUserAbort = () => {
    userCancelled = true;
    runController.abort();
  };
  if (signal.aborted) {
    runController.abort();
  } else {
    signal.addEventListener("abort", onUserAbort, { once: true });
  }

  const deadlineTimer = setTimeout(() => {
    if (!runController.signal.aborted) {
      timedOut = true;
      runController.abort();
    }
  }, deadlineMs);

  let activeRequests = 0;
  let maxActiveRequests = 0;
  let maxNewInFlight = 0;
  const activePollCountByTaskId = new Map<string, number>();
  let maxConcurrentPerTaskId = 0;

  const trackEnter = () => {
    activeRequests++;
    if (activeRequests > maxActiveRequests) maxActiveRequests = activeRequests;
  };
  const trackExit = () => {
    activeRequests = Math.max(0, activeRequests - 1);
  };

  const countActiveNewInFlight = () =>
    jobs.filter((j) => !j.resumed && (j.state === "submitting" || j.state === "pending")).length;

  const recordNewInFlightHighWater = () => {
    const active = countActiveNewInFlight();
    if (active > maxNewInFlight) maxNewInFlight = active;
  };

  const activeJobs = () => jobs.filter((j) => j.state !== "split");

  const computeTargetSnapshot = (targetId: string, doneJobs: Job[]) => {
    const merged = mergePasses(doneJobs.flatMap((j) => j.passes));
    // Use oldest retrieval time & earliest expiry across constituent windows (never Math.max).
    const tRetrievedAt = Math.min(...doneJobs.map((j) => j.retrievedAt ?? startedAt));
    const expiresValues = doneJobs
      .map((j) => j.expiresAt)
      .filter((v): v is number => typeof v === "number");
    const tExpiresAt =
      expiresValues.length === doneJobs.length ? Math.min(...expiresValues) : undefined;
    const tApiVersion = doneJobs.find((j) => j.apiVersion)?.apiVersion ?? null;
    const tProvider = doneJobs.find((j) => j.providerSource)?.providerSource ?? null;
    const totalSamples = doneJobs.reduce((sum, j) => sum + j.sampleCount, 0);
    const uniqueSats = new Set(merged.map((p) => `${p.noradId ?? "x"}|${p.name}`)).size;
    const meta: TargetMeta = {
      totalSatellites: uniqueSats,
      sampleCount: totalSamples,
      retrievedAt: tRetrievedAt,
      ...(tExpiresAt !== undefined ? { expiresAt: tExpiresAt } : {}),
      windowSec: windowSecByTarget[targetId] ?? defaultWindowSec,
      apiVersion: tApiVersion,
      providerSource: tProvider,
    };
    return { merged, meta };
  };

  const maybeEmitTargetComplete = (triggerJob: Job) => {
    if (!options.onTargetComplete) return;
    const targetId = triggerJob.target.id;
    if (emittedCompletedTargets.has(targetId)) return;
    const tJobs = jobs.filter((j) => j.state !== "split" && j.target.id === targetId);
    if (tJobs.length === 0 || !tJobs.every((j) => j.state === "success")) return;
    emittedCompletedTargets.add(targetId);
    const { merged, meta } = computeTargetSnapshot(targetId, tJobs);
    const writeStart = Date.now();
    try {
      const maybe = options.onTargetComplete(targetId, merged, meta);
      if (maybe && typeof (maybe as PromiseLike<unknown>).then === "function") {
        persistPromises.push(
          Promise.resolve(maybe).then(
            () => {
              triggerJob.metrics.idbWriteMs += Date.now() - writeStart;
            },
            () => {
              triggerJob.metrics.idbWriteMs += Date.now() - writeStart;
            },
          ),
        );
      } else {
        triggerJob.metrics.idbWriteMs += Date.now() - writeStart;
      }
    } catch {
      triggerJob.metrics.idbWriteMs += Date.now() - writeStart;
    }
  };

  const buildProgress = (label: string): Progress => {
    const visibleJobs = activeJobs();
    let submitted = 0;
    let completed = 0;
    let processing = 0;
    let failed = 0;

    const byTarget = new Map<string, Job[]>();
    for (const t of targets) byTarget.set(t.id, []);
    for (const j of visibleJobs) {
      byTarget.get(j.target.id)?.push(j);
      if (j.taskId !== null) submitted++;
      if (j.state === "success") completed++;
      else if (j.state === "submitting" || j.state === "pending") processing++;
      else if (j.state === "failed" || j.state === "timed_out") failed++;
    }

    const targetProgress: TargetProgress[] = targets.map((t) => {
      const tJobs = byTarget.get(t.id) ?? [];
      const jobsTotal = tJobs.length;
      const jobsSubmitted = tJobs.filter((j) => j.taskId !== null).length;
      const jobsDone = tJobs.filter((j) => j.state === "success").length;
      const jobsFailed = tJobs.filter((j) => j.state === "failed" || j.state === "timed_out").length;
      const resumedJobs = tJobs.filter((j) => j.resumed).length;
      const failedJob = tJobs.find((j) => j.error !== null);
      const pctValues = tJobs
        .map((j) => (j.state === "success" ? 100 : j.progressPct))
        .filter((v): v is number => v !== null);
      const progressPct =
        pctValues.length > 0
          ? Math.round(pctValues.reduce((sum, v) => sum + v, 0) / pctValues.length)
          : null;
      const activeJob = tJobs.find((j) => j.state === "pending" && j.upstreamStatus);

      let state: TargetRunState = "queued";
      if (jobsTotal > 0 && jobsDone === jobsTotal) state = "completed";
      else if (tJobs.some((j) => j.state === "timed_out")) state = "timed_out";
      else if (jobsFailed > 0) state = "failed";
      else if (tJobs.some((j) => j.state === "cancelled")) state = "cancelled";
      else if (tJobs.some((j) => j.state === "pending")) state = "polling";
      else if (tJobs.some((j) => j.state === "submitting")) state = "submitting";

      const doneJobs = tJobs.filter((j) => j.state === "success");
      const sampleCount =
        doneJobs.length > 0 ? doneJobs.reduce((sum, j) => sum + j.sampleCount, 0) : null;
      const passCount =
        doneJobs.length > 0
          ? mergePasses(doneJobs.flatMap((j) => j.passes)).length
          : null;

      return {
        targetId: t.id,
        targetName: t.name,
        state,
        upstreamStatus:
          activeJob?.upstreamStatus ?? tJobs.find((j) => j.upstreamStatus)?.upstreamStatus ?? null,
        progressPct,
        jobsSubmitted,
        jobsDone,
        jobsFailed,
        jobsTotal,
        resumedJobs,
        sampleCount,
        passCount,
        error: failedJob?.error ?? null,
      };
    });

    return {
      done: completed,
      total: visibleJobs.length,
      label,
      requestedTargets: targets.length,
      submitted,
      completed,
      processing,
      failed,
      elapsedMs: Date.now() - startedAt,
      deadlineMs,
      targets: targetProgress,
    };
  };

  const emit = (label: string) => {
    if (!runController.signal.aborted) {
      onProgress(buildProgress(label));
    }
  };

  const splitJobOnTooManyResults = (job: Job): boolean => {
    if (job.durationSec <= MIN_SPLIT_WINDOW_SEC) return false;
    const firstHalfSec = Math.floor(job.durationSec / 2);
    const secondHalfSec = job.durationSec - firstHalfSec;
    if (firstHalfSec < Math.floor(MIN_SPLIT_WINDOW_SEC / 2) || secondHalfSec < Math.floor(MIN_SPLIT_WINDOW_SEC / 2)) {
      return false;
    }

    job.state = "split";
    job.error = null;
    delete job.errorKind;
    splitJobs++;

    const childA = makeJobFromSavedOrNew(job.target, job.startMs, firstHalfSec, job.windowSec);
    childA.index = nextDynamicIndex++;
    const childB = makeJobFromSavedOrNew(
      job.target,
      job.startMs + firstHalfSec * 1000,
      secondHalfSec,
      job.windowSec,
    );
    childB.index = nextDynamicIndex++;
    jobs.push(childA, childB);
    emit(`Splitting ${job.target.name} window into ${Math.round(firstHalfSec / 60)}-min requests`);
    return true;
  };

  // Mark only the failing/timed-out window so unaffected sibling windows keep finishing and caching.
  const failSingleJob = (
    job: Job,
    error: string,
    opts: { isTimeout?: boolean; errorKind?: TaskErrorKind; taskUnavailable?: boolean } = {},
  ) => {
    job.state = opts.isTimeout ? "timed_out" : "failed";
    job.error = error;
    if (opts.errorKind !== undefined) job.errorKind = opts.errorKind;
    if (opts.taskUnavailable !== undefined) job.taskUnavailable = opts.taskUnavailable;

    if (opts.taskUnavailable) {
      notifyTaskUpdate(job, "expired", null);
    } else if (job.taskId && isTransientError(error, opts.errorKind)) {
      // Keep the SatChecker taskId marked pending so a later Retry can resume polling instead of duplicating.
      notifyTaskUpdate(job, "pending");
    } else {
      notifyTaskUpdate(job, "failed");
    }
  };

  const initialResumed = jobs.filter((j) => j.resumed && j.state === "pending").length;
  emit(
    initialResumed > 0
      ? `Resuming ${initialResumed} pending SatChecker task${initialResumed === 1 ? "" : "s"}`
      : "Submitting requests to SatChecker",
  );

  // Synchronous reservation set guarantees at most one worker owns or polls any taskId at a time.
  const reservedTaskIds = new Set<string>();

  const submitJob = async (job: Job) => {
    if (runController.signal.aborted || job.state !== "queued") return;
    job.state = "submitting";
    recordNewInFlightHighWater();
    const submitData: FovRequest = {
      latitude: session.latitude,
      longitude: session.longitude,
      elevation: session.elevation,
      startTimeJd: utcMsToJulianDate(job.startMs),
      durationSec: job.durationSec,
      ra: job.target.ra,
      dec: job.target.dec,
      fovRadius: session.fovRadius,
      dataSource: session.dataSource,
    };

    for (let attempt = 0; attempt <= MAX_TRANSIENT_SUBMIT_RETRIES; attempt++) {
      if (runController.signal.aborted) return;
      emit(
        attempt === 0
          ? `Submitting ${job.target.name} to SatChecker`
          : `Retrying ${job.target.name} submission to SatChecker`,
      );
      trackEnter();
      const submitStart = Date.now();
      let submitted: SubmitResult;
      try {
        submitted = await api.submit({ data: submitData });
      } catch {
        submitted = { ok: false, error: "SatChecker could not be reached.", errorKind: "network" };
      } finally {
        trackExit();
      }
      job.metrics.submitMs = submitted.metrics?.requestMs ?? Date.now() - submitStart;

      if (submitted.ok) {
        const receivedAt = Date.now();
        job.taskId = submitted.taskId;
        job.submittedAt = receivedAt;
        job.upstreamStatus = "PENDING";
        job.error = null;
        // Always persist returned task IDs even if the run was just aborted/timed out,
        // so the user can resume this SatChecker job later instead of duplicating it.
        notifyTaskUpdate(job, "pending");
        if (runController.signal.aborted) {
          return;
        }
        job.state = "pending";
        job.nextPollAt = receivedAt + initialPollMs;
        emit(`Submitted ${job.target.name} — waiting for SatChecker`);
        return;
      }

      if (runController.signal.aborted) return;
      if (submitted.errorKind === "too_many_results" && splitJobOnTooManyResults(job)) {
        return;
      }
      if (isTransientError(submitted.error, submitted.errorKind) && attempt < MAX_TRANSIENT_SUBMIT_RETRIES) {
        const ok = await sleep(submitRetryDelayMs, runController.signal);
        if (!ok) return;
        continue;
      }
      failSingleJob(job, submitted.error, {
        isTimeout: false,
        errorKind:
          submitted.errorKind ??
          (submitted.error === "SatChecker did not answer in time." ? "timeout" : "upstream"),
      });
      emit(`${job.target.name} submission failed`);
      return;
    }
  };

  const pollSingleJob = async (job: Job, taskKey: string) => {
    if (runController.signal.aborted || job.state !== "pending" || job.taskId !== taskKey) {
      return;
    }
    const activeCount = (activePollCountByTaskId.get(taskKey) ?? 0) + 1;
    activePollCountByTaskId.set(taskKey, activeCount);
    if (activeCount > maxConcurrentPerTaskId) maxConcurrentPerTaskId = activeCount;
    trackEnter();
    job.metrics.pollCount++;
    job.lastPolledAt = Date.now();
    let res: StatusResult;
    try {
      res = await api.status({
        data: { taskId: taskKey, fovRadius: session.fovRadius },
      });
    } catch {
      res = { state: "failed", error: "SatChecker could not be reached.", errorKind: "network" };
    } finally {
      const remaining = Math.max(0, (activePollCountByTaskId.get(taskKey) ?? 1) - 1);
      if (remaining === 0) activePollCountByTaskId.delete(taskKey);
      else activePollCountByTaskId.set(taskKey, remaining);
      trackExit();
    }

    const responseAt = Date.now();
    if (job.metrics.timeToFirstStatusMs === null) {
      job.metrics.timeToFirstStatusMs = Math.max(0, responseAt - (job.submittedAt ?? startedAt));
    }
    if (res.metrics?.parseMs !== undefined) {
      job.metrics.parseMs += res.metrics.parseMs;
    }
    if (res.metrics?.payloadBytes !== undefined) {
      job.metrics.payloadBytes += res.metrics.payloadBytes;
    }

    if (res.state === "success") {
      job.upstreamStatus = "SUCCESS";
      job.progressPct = 100;
      job.passes = res.passes;
      job.totalSatellites = res.totalSatellites;
      job.sampleCount = res.sampleCount;
      job.retrievedAt = res.retrievedAt;
      job.apiVersion = res.apiVersion ?? null;
      job.providerSource = res.providerSource ?? null;
      job.error = null;
      job.metrics.timeToSuccessMs = Math.max(0, responseAt - (job.submittedAt ?? startedAt));
      // Persist completed live window data even if cancellation fired mid-flight so no valid work is lost.
      notifyTaskUpdate(job, "completed");
      if (runController.signal.aborted) return;
      job.state = "success";
      maybeEmitTargetComplete(job);
      emit(`Received predictions for ${job.target.name}`);
      return;
    }

    if (runController.signal.aborted) return;

    if (res.state === "failed") {
      if (res.errorKind === "too_many_results" && splitJobOnTooManyResults(job)) {
        return;
      }
      if (res.taskUnavailable) {
        failSingleJob(job, res.error, {
          errorKind: "unavailable",
          taskUnavailable: true,
        });
        emit(`${job.target.name} saved task expired`);
        return;
      }
      if (
        isTransientError(res.error, res.errorKind) &&
        job.transientErrors < MAX_TRANSIENT_POLL_ERRORS &&
        Date.now() < deadlineAt
      ) {
        job.transientErrors++;
        job.pollIntervalMs = Math.min(
          maxPollIntervalMs,
          Math.round(job.pollIntervalMs * POLL_BACKOFF_FACTOR),
        );
        job.nextPollAt = Date.now() + job.pollIntervalMs;
        notifyTaskUpdate(job, "pending");
        emit(`SatChecker is slow to respond — retrying: ${job.target.name}`);
        return;
      }
      failSingleJob(job, res.error, {
        errorKind: res.errorKind ?? "upstream",
      });
      emit(`${job.target.name} prediction failed`);
      return;
    }

    // Still pending / PROGRESS / PROCESSING / STARTED / RETRY
    job.transientErrors = 0;
    job.upstreamStatus = res.upstreamStatus ?? "PENDING";
    if (typeof res.progressPct === "number") {
      job.progressPct = res.progressPct;
    }
    job.pollIntervalMs = Math.min(
      maxPollIntervalMs,
      Math.round(job.pollIntervalMs * POLL_BACKOFF_FACTOR),
    );
    job.nextPollAt = Date.now() + job.pollIntervalMs;
    notifyTaskUpdate(job, "pending");
    const statusLabel =
      job.progressPct !== null
        ? `${job.upstreamStatus} (${job.progressPct}%)`
        : job.upstreamStatus;
    emit(`Waiting for SatChecker: ${job.target.name} — ${statusLabel}`);
  };

  try {
    const hasPendingOrQueued = () =>
      jobs.some((j) => j.state === "queued" || j.state === "submitting" || j.state === "pending");

    const targetCompletedCount = (targetId: string): number =>
      jobs.filter((j) => j.target.id === targetId && j.state === "success").length;

    const targetProgressLoad = (targetId: string): number =>
      jobs.filter(
        (j) =>
          j.target.id === targetId &&
          (j.state === "success" || j.state === "submitting" || j.state === "pending"),
      ).length;

    // Select the next queued job fairly: prefer targets with fewer completed/active windows,
    // breaking ties by round-robin order index. Enforces bounded in-flight admission for new submits.
    const claimNextQueuedJob = (): Job | null => {
      if (countActiveNewInFlight() >= maxInFlight) return null;
      let best: Job | null = null;
      let bestLoad = Infinity;
      let bestIndex = Infinity;
      for (const j of jobs) {
        if (j.state !== "queued") continue;
        const load = targetProgressLoad(j.target.id);
        if (load < bestLoad || (load === bestLoad && j.index < bestIndex)) {
          bestLoad = load;
          bestIndex = j.index;
          best = j;
        }
      }
      return best;
    };

    // Reserve synchronously BEFORE any await/sleep. Fairly picks across targets by:
    // fewest completed windows, oldest lastPolledAt, then earliest nextPollAt.
    const claimNextPendingJob = (): { job: Job; taskKey: string } | null => {
      const now = Date.now();
      const unreserved = jobs.filter(
        (j) => j.state === "pending" && j.taskId !== null && !reservedTaskIds.has(j.taskId),
      );
      if (unreserved.length === 0) return null;

      const due = unreserved.filter((j) => j.nextPollAt <= now);
      const pool = due.length > 0 ? due : unreserved;

      let best = pool[0]!;
      let bestCompleted = targetCompletedCount(best.target.id);
      for (let i = 1; i < pool.length; i++) {
        const j = pool[i]!;
        const jCompleted = targetCompletedCount(j.target.id);
        if (due.length > 0) {
          if (
            jCompleted < bestCompleted ||
            (jCompleted === bestCompleted && j.lastPolledAt < best.lastPolledAt) ||
            (jCompleted === bestCompleted &&
              j.lastPolledAt === best.lastPolledAt &&
              j.nextPollAt < best.nextPollAt) ||
            (jCompleted === bestCompleted &&
              j.lastPolledAt === best.lastPolledAt &&
              j.nextPollAt === best.nextPollAt &&
              j.index < best.index)
          ) {
            best = j;
            bestCompleted = jCompleted;
          }
        } else if (
          j.nextPollAt < best.nextPollAt ||
          (j.nextPollAt === best.nextPollAt && jCompleted < bestCompleted) ||
          (j.nextPollAt === best.nextPollAt &&
            jCompleted === bestCompleted &&
            j.lastPolledAt < best.lastPolledAt)
        ) {
          best = j;
          bestCompleted = jCompleted;
        }
      }

      const taskKey = best.taskId as string;
      reservedTaskIds.add(taskKey);
      return { job: best, taskKey };
    };

    const worker = async () => {
      while (!runController.signal.aborted && hasPendingOrQueued()) {
        // Admitted new submissions obey `maxInFlight` so we never flood SatChecker with all 16+ tasks at once.
        const nextSubmit = claimNextQueuedJob();
        if (nextSubmit) {
          await submitJob(nextSubmit);
          continue;
        }

        // Atomically reserve the next pending taskId before sleeping (resumed pending tasks are never blocked by maxInFlight).
        const claimed = claimNextPendingJob();
        if (!claimed) {
          const ok = await sleep(150, runController.signal);
          if (!ok) return;
          continue;
        }

        try {
          const waitMs = Math.max(0, claimed.job.nextPollAt - Date.now());
          if (waitMs > 0) {
            const ok = await sleep(Math.min(waitMs, deadlineAt - Date.now()), runController.signal);
            if (!ok) return;
          }
          // Re-check ownership and state after sleeping before issuing any status request.
          if (
            runController.signal.aborted ||
            claimed.job.state !== "pending" ||
            claimed.job.taskId !== claimed.taskKey ||
            !reservedTaskIds.has(claimed.taskKey)
          ) {
            continue;
          }
          await pollSingleJob(claimed.job, claimed.taskKey);
        } finally {
          reservedTaskIds.delete(claimed.taskKey);
        }
      }
    };

    const workerCount = Math.min(concurrency, Math.max(1, jobs.length));
    await Promise.all(Array.from({ length: workerCount }, worker));
  } finally {
    clearTimeout(deadlineTimer);
    signal.removeEventListener("abort", onUserAbort);
  }

  // Finalize statuses for any incomplete jobs after deadline or cancellation.
  const remainingMinutes = Math.round((deadlineMs / 60_000) * 10) / 10;
  for (const j of jobs) {
    if (j.state === "queued" || j.state === "submitting" || j.state === "pending") {
      if (userCancelled) {
        j.state = "cancelled";
        j.error = "Cancelled before completion.";
        if (j.taskId && j.retrievedAt === null) notifyTaskUpdate(j, "pending");
      } else if (timedOut) {
        j.state = "timed_out";
        j.error = `Did not finish within the ${remainingMinutes}-minute shared deadline.`;
        if (j.taskId && j.retrievedAt === null) notifyTaskUpdate(j, "pending");
      }
    }
  }

  if (persistPromises.length > 0) {
    await Promise.all(persistPromises);
  }

  const visibleJobs = activeJobs();
  const passesByTarget: Record<string, SatPass[]> = {};
  const partialPassesByTarget: Record<string, SatPass[]> = {};
  const metaByTarget: Record<string, TargetMeta> = {};
  const completedTargetIds: string[] = [];
  const failedTargets: FailedTargetInfo[] = [];

  let latestRetrievedAt = startedAt;
  let apiVersion: string | null = null;
  let providerSource: string | null = null;

  for (const t of targets) {
    const tJobs = visibleJobs.filter((j) => j.target.id === t.id);
    const doneJobs = tJobs.filter((j) => j.state === "success");
    const allSucceeded = tJobs.length > 0 && doneJobs.length === tJobs.length;
    if (doneJobs.length > 0) {
      partialPassesByTarget[t.id] = mergePasses(doneJobs.flatMap((j) => j.passes));
    }
    if (allSucceeded) {
      const { merged, meta } = computeTargetSnapshot(t.id, doneJobs);
      passesByTarget[t.id] = merged;
      metaByTarget[t.id] = meta;
      completedTargetIds.push(t.id);
      latestRetrievedAt = Math.max(latestRetrievedAt, meta.retrievedAt);
      if (!apiVersion && meta.apiVersion) apiVersion = meta.apiVersion;
      if (!providerSource && meta.providerSource) providerSource = meta.providerSource;
    } else if (!userCancelled) {
      const bad = tJobs.find((j) => j.state === "failed" || j.state === "timed_out");
      const isTargetTimedOut = tJobs.some((j) => j.state === "timed_out");
      const pendingTaskIds = tJobs
        .filter((j) => j.state !== "success" && !j.taskUnavailable && j.taskId !== null)
        .map((j) => j.taskId as string);
      failedTargets.push({
        targetId: t.id,
        targetName: t.name,
        error: bad?.error ?? "Prediction did not complete.",
        timedOut: isTargetTimedOut,
        errorKind: isTargetTimedOut ? "deadline" : (bad?.errorKind ?? "upstream"),
        completedWindows: doneJobs.length,
        totalWindows: tJobs.length,
        pendingTaskIds,
      });
    }
  }

  const tasks: JobTaskSummary[] = visibleJobs.map((j) => ({
    targetId: j.target.id,
    targetName: j.target.name,
    windowStartMs: j.startMs,
    durationSec: j.durationSec,
    windowSec: j.windowSec,
    taskId: j.taskUnavailable ? null : j.taskId,
    state: j.state,
    upstreamStatus: j.upstreamStatus,
    progressPct: j.progressPct,
    submittedAt: j.submittedAt,
    lastError: j.error,
    resumed: j.resumed,
  }));

  const resumableTaskCount = tasks.filter((t) => t.state !== "success" && t.taskId !== null).length;

  const taskMetrics = visibleJobs.map((j) => ({ ...j.metrics }));
  const metricsSummary: LiveMetricsSummary = {
    avgSubmitMs: avgOf(
      taskMetrics.map((m) => m.submitMs).filter((v): v is number => v !== null),
    ),
    avgTimeToFirstStatusMs: avgOf(
      taskMetrics.map((m) => m.timeToFirstStatusMs).filter((v): v is number => v !== null),
    ),
    avgTimeToSuccessMs: avgOf(
      taskMetrics.map((m) => m.timeToSuccessMs).filter((v): v is number => v !== null),
    ),
    totalPolls: taskMetrics.reduce((sum, m) => sum + m.pollCount, 0),
    totalParseMs: taskMetrics.reduce((sum, m) => sum + m.parseMs, 0),
    totalIdbWriteMs: taskMetrics.reduce((sum, m) => sum + m.idbWriteMs, 0),
    totalPayloadBytes: taskMetrics.reduce((sum, m) => sum + m.payloadBytes, 0),
  };

  if (typeof import.meta !== "undefined" && import.meta.env?.DEV) {
    console.debug("[OrbitGuard metrics]", {
      targets: targets.length,
      completedTargets: completedTargetIds.length,
      windows: visibleJobs.length,
      completedWindows: visibleJobs.filter((j) => j.state === "success").length,
      splitJobs,
      maxNewInFlight,
      maxActiveRequests,
      elapsedMs: Date.now() - startedAt,
      ...metricsSummary,
    });
  }

  onProgress(
    buildProgress(
      userCancelled
        ? "Cancelled"
        : timedOut
          ? `Deadline reached (${completedTargetIds.length} of ${targets.length} targets completed)`
          : failedTargets.length > 0
            ? `Finished with ${failedTargets.length} incomplete target${failedTargets.length === 1 ? "" : "s"}`
            : "All satellite predictions received",
    ),
  );

  return {
    passesByTarget,
    partialPassesByTarget,
    metaByTarget,
    completedTargetIds,
    failedTargets,
    tasks,
    completedWindows: visibleJobs.filter((j) => j.state === "success").length,
    totalWindows: visibleJobs.length,
    resumableTaskCount,
    timedOut,
    cancelled: userCancelled,
    elapsedMs: Date.now() - startedAt,
    retrievedAt: latestRetrievedAt,
    apiVersion,
    providerSource,
    stats: {
      totalJobs: visibleJobs.length,
      completedJobs: visibleJobs.filter((j) => j.state === "success").length,
      failedJobs: visibleJobs.filter((j) => j.state === "failed" || j.state === "timed_out").length,
      resumedJobs: visibleJobs.filter((j) => j.resumed).length,
      splitJobs,
      maxActiveRequests,
      maxNewInFlight,
      maxConcurrentPerTaskId,
    },
    metrics: {
      tasks: taskMetrics,
      summary: metricsSummary,
    },
  };
}

/**
 * Strict wrapper: returns complete live predictions for every target, or throws
 * PredictionError (with partial `.outcome` preserved) if any target fails, times out,
 * or is cancelled. Never substitutes synthetic data.
 */
export async function fetchLivePasses(
  session: ResolvedSession,
  targets: Target[],
  api: PredictApi,
  onProgress: (p: Progress) => void,
  signal: AbortSignal,
  options?: FetchLiveOptions,
): Promise<Record<string, SatPass[]>> {
  const outcome = await fetchLivePredictions(session, targets, api, onProgress, signal, options);
  if (outcome.cancelled) {
    throw new PredictionError("Cancelled.", outcome);
  }
  if (outcome.failedTargets.length > 0) {
    const first = outcome.failedTargets[0]!;
    const msg =
      outcome.failedTargets.length === 1
        ? `${first.targetName}: ${first.error}`
        : `${outcome.failedTargets.length} targets failed (${first.targetName}: ${first.error})`;
    throw new PredictionError(msg, outcome);
  }
  return outcome.passesByTarget;
}
