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
const CONCURRENCY = 2;
const POLL_MS = 4000;
const MAX_POLL_MS = 8 * 60_000;
const MAX_TRANSIENT_POLL_ERRORS = 2;

const isTransientPollError = (message: string) =>
  message === "SatChecker did not answer in time." ||
  message === "SatChecker could not be reached.";

export interface PredictApi {
  submit: (args: { data: FovRequest }) => Promise<SubmitResult>;
  status: (args: { data: { taskId: string; fovRadius: number } }) => Promise<StatusResult>;
}

export interface Progress {
  done: number;
  total: number;
  label: string;
}

export class PredictionError extends Error {}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new PredictionError("Cancelled."));
    const onAbort = () => {
      clearTimeout(id);
      reject(new PredictionError("Cancelled."));
    };
    const id = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });

/** Live predictions for every target across the whole session. Throws on any failure; never substitutes data. */
export async function fetchLivePasses(
  session: ResolvedSession,
  targets: Target[],
  api: PredictApi,
  onProgress: (p: Progress) => void,
  signal: AbortSignal,
): Promise<Record<string, SatPass[]>> {
  const jobs: { target: Target; startMs: number; durationSec: number }[] = [];
  for (const target of targets) {
    for (let s = session.sessionStartMs; s < session.sessionEndMs; s += WINDOW_SEC * 1000) {
      const durationSec = Math.max(
        60,
        Math.round(Math.min(WINDOW_SEC * 1000, session.sessionEndMs - s) / 1000),
      );
      jobs.push({ target, startMs: s, durationSec });
    }
  }
  const collected: Record<string, SatPass[]> = {};
  for (const t of targets) collected[t.id] = [];
  const runController = new AbortController();
  const abortRun = () => runController.abort();
  if (signal.aborted) abortRun();
  else signal.addEventListener("abort", abortRun, { once: true });
  let done = 0;
  let next = 0;
  let stopped = false;
  onProgress({ done, total: jobs.length, label: "Sending requests to SatChecker" });

  const runJob = async (job: (typeof jobs)[number]) => {
    if (runController.signal.aborted) throw new PredictionError("Cancelled.");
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

    let submitted: SubmitResult | null = null;
    for (let attempt = 0; attempt <= 1; attempt++) {
      onProgress({
        done,
        total: jobs.length,
        label:
          attempt === 0
            ? `Submitting ${job.target.name} to SatChecker`
            : `Retrying ${job.target.name} submission to SatChecker`,
      });
      try {
        submitted = await api.submit({ data: submitData });
      } catch {
        submitted = { ok: false, error: "SatChecker could not be reached." };
      }
      if (submitted.ok) break;
      if (isTransientPollError(submitted.error) && attempt < 1) {
        await sleep(1500, runController.signal);
        continue;
      }
      throw new PredictionError(`${job.target.name}: ${submitted.error}`);
    }
    if (!submitted || !submitted.ok) {
      throw new PredictionError(`${job.target.name}: SatChecker could not be reached.`);
    }

    onProgress({ done, total: jobs.length, label: `Waiting for SatChecker: ${job.target.name}` });
    const started = Date.now();
    let transientErrors = 0;
    for (;;) {
      await sleep(POLL_MS, runController.signal);
      let res: StatusResult;
      try {
        res = await api.status({
          data: { taskId: submitted.taskId, fovRadius: session.fovRadius },
        });
      } catch {
        res = { state: "failed", error: "SatChecker could not be reached." };
      }
      if (res.state === "success") {
        collected[job.target.id]?.push(...res.passes);
        return;
      }
      if (res.state === "failed") {
        if (
          isTransientPollError(res.error) &&
          transientErrors < MAX_TRANSIENT_POLL_ERRORS &&
          Date.now() - started <= MAX_POLL_MS
        ) {
          transientErrors++;
          onProgress({
            done,
            total: jobs.length,
            label: `SatChecker is slow to respond — retrying: ${job.target.name}`,
          });
          continue;
        }
        throw new PredictionError(`${job.target.name}: ${res.error}`);
      }
      transientErrors = 0;
      if (Date.now() - started > MAX_POLL_MS) {
        throw new PredictionError(
          `${job.target.name}: SatChecker did not finish the calculation within ${MAX_POLL_MS / 60_000} minutes.`,
        );
      }
    }
  };

  const worker = async () => {
    while (!stopped && next < jobs.length) {
      const job = jobs[next++];
      if (!job) return;
      await runJob(job);
      if (stopped) return;
      done++;
      onProgress({ done, total: jobs.length, label: `Received predictions for ${job.target.name}` });
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, worker));
  } catch (err) {
    stopped = true;
    next = jobs.length;
    runController.abort();
    if (signal.aborted) throw new PredictionError("Cancelled.");
    if (err instanceof PredictionError && err.message !== "Cancelled.") throw err;
    if (!(err instanceof PredictionError)) console.error(err);
    throw new PredictionError("The satellite prediction service could not be reached.");
  } finally {
    signal.removeEventListener("abort", abortRun);
  }

  const out: Record<string, SatPass[]> = {};
  for (const t of targets) out[t.id] = mergePasses(collected[t.id] ?? []);
  return out;
}
