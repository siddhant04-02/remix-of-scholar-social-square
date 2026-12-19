import { mergePasses } from "./passes";
import { utcMsToJulianDate } from "./time";
import type {
  FovRequest,
  ResolvedSession,
  SatPass,
  StatusResult,
  SubmitResult,
  Target,
} from "./types";

/** SatChecker samples every second, so long sessions are requested in windows. */
export const WINDOW_SEC = 1800;
/** Controlled maximum concurrent requests to SatChecker. */
export const MAX_CONCURRENCY = 4;
/** Shared global deadline for a multi-target plan retrieval (150 seconds). */
export const GLOBAL_DEADLINE_MS = 150_000;
/** Initial polling interval and bounded exponential backoff cap. */
export const INITIAL_POLL_MS = 2_000;
export const MAX_POLL_INTERVAL_MS = 6_000;
const POLL_BACKOFF_FACTOR = 1.5;
const SUBMIT_RETRY_DELAY_MS = 1_500;
const MAX_TRANSIENT_SUBMIT_RETRIES = 1;
const MAX_TRANSIENT_POLL_ERRORS = 2;

const isTransientError = (message: string) =>
  message === "SatChecker did not answer in time." ||
  message === "SatChecker could not be reached.";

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
}

export interface TargetMeta {
  totalSatellites: number;
  sampleCount: number;
  retrievedAt: number;
  apiVersion: string | null;
  providerSource: string | null;
}

export interface LiveFetchOutcome {
  passesByTarget: Record<string, SatPass[]>;
  metaByTarget: Record<string, TargetMeta>;
  completedTargetIds: string[];
  failedTargets: FailedTargetInfo[];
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
    maxActiveRequests: number;
  };
}

export interface FetchLiveOptions {
  concurrency?: number;
  deadlineMs?: number;
  initialPollMs?: number;
  maxPollIntervalMs?: number;
  submitRetryDelayMs?: number;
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
  state: "queued" | "submitting" | "pending" | "success" | "failed" | "timed_out" | "cancelled";
  taskId: string | null;
  upstreamStatus: string | null;
  progressPct: number | null;
  error: string | null;
  transientErrors: number;
  pollIntervalMs: number;
  nextPollAt: number;
  passes: SatPass[];
  totalSatellites: number;
  sampleCount: number;
  retrievedAt: number | null;
  apiVersion: string | null;
  providerSource: string | null;
}

/**
 * Controlled concurrent two-phase live SatChecker orchestration:
 * 1) Submits all target windows concurrently (up to `MAX_CONCURRENCY = 4` active)
 *    without waiting for one task's full polling loop before submitting the next.
 * 2) Polls all pending task IDs concurrently under a single shared controller and
 *    global deadline, using bounded backoff.
 *
 * Preserves completed genuine target results on partial failure or deadline
 * expiry. Never invents data or substitutes Demo Mode results.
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
  const deadlineMs = Math.max(1_000, options.deadlineMs ?? GLOBAL_DEADLINE_MS);
  const initialPollMs = Math.max(0, options.initialPollMs ?? INITIAL_POLL_MS);
  const maxPollIntervalMs = Math.max(initialPollMs, options.maxPollIntervalMs ?? MAX_POLL_INTERVAL_MS);
  const submitRetryDelayMs = Math.max(0, options.submitRetryDelayMs ?? SUBMIT_RETRY_DELAY_MS);

  const startedAt = Date.now();
  const deadlineAt = startedAt + deadlineMs;

  const jobs: Job[] = [];
  for (const target of targets) {
    for (let s = session.sessionStartMs; s < session.sessionEndMs; s += WINDOW_SEC * 1000) {
      const durationSec = Math.max(
        60,
        Math.round(Math.min(WINDOW_SEC * 1000, session.sessionEndMs - s) / 1000),
      );
      jobs.push({
        index: jobs.length,
        target,
        startMs: s,
        durationSec,
        state: "queued",
        taskId: null,
        upstreamStatus: null,
        progressPct: null,
        error: null,
        transientErrors: 0,
        pollIntervalMs: initialPollMs,
        nextPollAt: 0,
        passes: [],
        totalSatellites: 0,
        sampleCount: 0,
        retrievedAt: null,
        apiVersion: null,
        providerSource: null,
      });
    }
  }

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
  const trackEnter = () => {
    activeRequests++;
    if (activeRequests > maxActiveRequests) maxActiveRequests = activeRequests;
  };
  const trackExit = () => {
    activeRequests = Math.max(0, activeRequests - 1);
  };

  const buildProgress = (label: string): Progress => {
    let submitted = 0;
    let completed = 0;
    let processing = 0;
    let failed = 0;

    const byTarget = new Map<string, Job[]>();
    for (const t of targets) byTarget.set(t.id, []);
    for (const j of jobs) {
      byTarget.get(j.target.id)?.push(j);
      if (j.taskId !== null || j.state === "success" || j.state === "failed" || j.state === "timed_out") {
        if (j.taskId !== null) submitted++;
      }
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
        upstreamStatus: activeJob?.upstreamStatus ?? tJobs.find((j) => j.upstreamStatus)?.upstreamStatus ?? null,
        progressPct,
        jobsSubmitted,
        jobsDone,
        jobsFailed,
        jobsTotal,
        sampleCount,
        passCount,
        error: failedJob?.error ?? null,
      };
    });

    return {
      done: completed,
      total: jobs.length,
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

  const emit = (label: string) => onProgress(buildProgress(label));

  // Track which targets already have a fatal error so we stop wasting requests on them.
  const failedTargetIds = new Set<string>();
  const failJob = (job: Job, error: string, isTimeout = false) => {
    job.state = isTimeout ? "timed_out" : "failed";
    job.error = error;
    failedTargetIds.add(job.target.id);
    // Cancel queued sibling windows for this target; leave other targets running.
    for (const sibling of jobs) {
      if (sibling.target.id === job.target.id && sibling.state === "queued") {
        sibling.state = isTimeout ? "timed_out" : "failed";
        sibling.error = error;
      }
    }
  };

  // Phase 1: Submit all window jobs concurrently up to `concurrency` active requests.
  emit("Submitting requests to SatChecker");

  const submittedTaskIds = new Set<string>();
  let submitCursor = 0;

  const submitJob = async (job: Job) => {
    if (runController.signal.aborted || failedTargetIds.has(job.target.id)) return;
    job.state = "submitting";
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
      if (runController.signal.aborted || failedTargetIds.has(job.target.id)) return;
      emit(
        attempt === 0
          ? `Submitting ${job.target.name} to SatChecker`
          : `Retrying ${job.target.name} submission to SatChecker`,
      );
      trackEnter();
      let submitted: SubmitResult;
      try {
        submitted = await api.submit({ data: submitData });
      } catch {
        submitted = { ok: false, error: "SatChecker could not be reached." };
      } finally {
        trackExit();
      }
      if (runController.signal.aborted || failedTargetIds.has(job.target.id)) return;
      if (submitted.ok) {
        if (submittedTaskIds.has(submitted.taskId)) {
          // Guard against duplicate task IDs ever being double-polled.
          job.state = "pending";
          job.taskId = submitted.taskId;
        } else {
          submittedTaskIds.add(submitted.taskId);
          job.taskId = submitted.taskId;
          job.state = "pending";
        }
        job.upstreamStatus = "PENDING";
        job.nextPollAt = Date.now() + initialPollMs;
        emit(`Submitted ${job.target.name} — waiting for SatChecker`);
        return;
      }
      if (isTransientError(submitted.error) && attempt < MAX_TRANSIENT_SUBMIT_RETRIES) {
        const ok = await sleep(submitRetryDelayMs, runController.signal);
        if (!ok) return;
        continue;
      }
      failJob(job, submitted.error, false);
      emit(`${job.target.name} submission failed`);
      return;
    }
  };

  // Shared polling scheduler: polls all pending jobs concurrently without exceeding `concurrency`.
  const pollSingleJob = async (job: Job) => {
    if (!job.taskId || job.state !== "pending" || runController.signal.aborted) return;
    if (failedTargetIds.has(job.target.id)) {
      job.state = "failed";
      job.error = job.error ?? "Another window for this target failed.";
      return;
    }
    trackEnter();
    let res: StatusResult;
    try {
      res = await api.status({
        data: { taskId: job.taskId, fovRadius: session.fovRadius },
      });
    } catch {
      res = { state: "failed", error: "SatChecker could not be reached." };
    } finally {
      trackExit();
    }
    if (runController.signal.aborted || failedTargetIds.has(job.target.id)) return;

    if (res.state === "success") {
      job.state = "success";
      job.upstreamStatus = "SUCCESS";
      job.progressPct = 100;
      job.passes = res.passes;
      job.totalSatellites = res.totalSatellites;
      job.sampleCount = res.sampleCount;
      job.retrievedAt = res.retrievedAt;
      job.apiVersion = res.apiVersion ?? null;
      job.providerSource = res.providerSource ?? null;
      emit(`Received predictions for ${job.target.name}`);
      return;
    }

    if (res.state === "failed") {
      if (
        isTransientError(res.error) &&
        job.transientErrors < MAX_TRANSIENT_POLL_ERRORS &&
        Date.now() < deadlineAt
      ) {
        job.transientErrors++;
        job.pollIntervalMs = Math.min(
          maxPollIntervalMs,
          Math.round(job.pollIntervalMs * POLL_BACKOFF_FACTOR),
        );
        job.nextPollAt = Date.now() + job.pollIntervalMs;
        emit(`SatChecker is slow to respond — retrying: ${job.target.name}`);
        return;
      }
      failJob(job, res.error, false);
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
    const statusLabel =
      job.progressPct !== null
        ? `${job.upstreamStatus} (${job.progressPct}%)`
        : job.upstreamStatus;
    emit(`Waiting for SatChecker: ${job.target.name} — ${statusLabel}`);
  };

  try {
    // Phase 1: submit all jobs concurrently (capped at `concurrency`)
    // AND start polling any already-submitted jobs once submissions are underway
    // so fast early tasks can finish while later windows are still being submitted!
    const inFlightPolls = new Set<string>();
    const hasPendingOrQueued = () =>
      jobs.some((j) => j.state === "queued" || j.state === "submitting" || j.state === "pending");

    const worker = async () => {
      while (!runController.signal.aborted && hasPendingOrQueued()) {
        // Prioritize submitting queued jobs first so all targets enter SatChecker's queue ASAP.
        let nextSubmit: Job | undefined;
        while (submitCursor < jobs.length) {
          const candidate = jobs[submitCursor++];
          if (candidate && candidate.state === "queued" && !failedTargetIds.has(candidate.target.id)) {
            nextSubmit = candidate;
            break;
          }
        }
        if (nextSubmit) {
          await submitJob(nextSubmit);
          continue;
        }

        // Next, pick the pending job that is due for polling earliest.
        const now = Date.now();
        let nextPoll: Job | undefined;
        let earliestDue = Infinity;
        for (const j of jobs) {
          if (
            j.state === "pending" &&
            j.taskId !== null &&
            !inFlightPolls.has(j.taskId) &&
            !failedTargetIds.has(j.target.id)
          ) {
            if (j.nextPollAt < earliestDue) {
              earliestDue = j.nextPollAt;
              nextPoll = j;
            }
          }
        }
        if (!nextPoll || !nextPoll.taskId) {
          // No job ready right now; wait briefly until either another worker finishes or abort fires.
          const ok = await sleep(150, runController.signal);
          if (!ok) return;
          continue;
        }

        const waitMs = Math.max(0, nextPoll.nextPollAt - now);
        if (waitMs > 0) {
          const ok = await sleep(Math.min(waitMs, deadlineAt - Date.now()), runController.signal);
          if (!ok) return;
        }
        if (runController.signal.aborted || nextPoll.state !== "pending" || !nextPoll.taskId) {
          continue;
        }
        const taskKey = nextPoll.taskId;
        inFlightPolls.add(taskKey);
        try {
          await pollSingleJob(nextPoll);
        } finally {
          inFlightPolls.delete(taskKey);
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
  const remainingMinutes = Math.round(deadlineMs / 60_000 * 10) / 10;
  for (const j of jobs) {
    if (j.state === "queued" || j.state === "submitting" || j.state === "pending") {
      if (userCancelled) {
        j.state = "cancelled";
        j.error = "Cancelled before completion.";
      } else if (timedOut) {
        j.state = "timed_out";
        j.error = `Did not finish within the ${remainingMinutes}-minute shared deadline.`;
      }
    }
  }

  const passesByTarget: Record<string, SatPass[]> = {};
  const metaByTarget: Record<string, TargetMeta> = {};
  const completedTargetIds: string[] = [];
  const failedTargets: FailedTargetInfo[] = [];

  let latestRetrievedAt = startedAt;
  let apiVersion: string | null = null;
  let providerSource: string | null = null;

  for (const t of targets) {
    const tJobs = jobs.filter((j) => j.target.id === t.id);
    const allSucceeded = tJobs.length > 0 && tJobs.every((j) => j.state === "success");
    if (allSucceeded) {
      const merged = mergePasses(tJobs.flatMap((j) => j.passes));
      const tRetrievedAt = Math.max(...tJobs.map((j) => j.retrievedAt ?? startedAt));
      const tApiVersion = tJobs.find((j) => j.apiVersion)?.apiVersion ?? null;
      const tProvider = tJobs.find((j) => j.providerSource)?.providerSource ?? null;
      const totalSamples = tJobs.reduce((sum, j) => sum + j.sampleCount, 0);
      const uniqueSats = new Set(merged.map((p) => `${p.noradId ?? "x"}|${p.name}`)).size;

      passesByTarget[t.id] = merged;
      metaByTarget[t.id] = {
        totalSatellites: uniqueSats,
        sampleCount: totalSamples,
        retrievedAt: tRetrievedAt,
        apiVersion: tApiVersion,
        providerSource: tProvider,
      };
      completedTargetIds.push(t.id);
      latestRetrievedAt = Math.max(latestRetrievedAt, tRetrievedAt);
      if (!apiVersion && tApiVersion) apiVersion = tApiVersion;
      if (!providerSource && tProvider) providerSource = tProvider;
    } else if (!userCancelled) {
      const bad = tJobs.find((j) => j.error !== null);
      const isTargetTimedOut = tJobs.some((j) => j.state === "timed_out");
      failedTargets.push({
        targetId: t.id,
        targetName: t.name,
        error: bad?.error ?? "Prediction did not complete.",
        timedOut: isTargetTimedOut,
      });
    }
  }

  emit(
    userCancelled
      ? "Cancelled"
      : timedOut
        ? `Deadline reached (${completedTargetIds.length} of ${targets.length} targets completed)`
        : failedTargets.length > 0
          ? `Finished with ${failedTargets.length} failed target${failedTargets.length === 1 ? "" : "s"}`
          : "All satellite predictions received",
  );

  return {
    passesByTarget,
    metaByTarget,
    completedTargetIds,
    failedTargets,
    timedOut,
    cancelled: userCancelled,
    elapsedMs: Date.now() - startedAt,
    retrievedAt: latestRetrievedAt,
    apiVersion,
    providerSource,
    stats: {
      totalJobs: jobs.length,
      completedJobs: jobs.filter((j) => j.state === "success").length,
      failedJobs: jobs.filter((j) => j.state === "failed" || j.state === "timed_out").length,
      maxActiveRequests,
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
