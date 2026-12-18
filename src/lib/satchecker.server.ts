import { groupSamplesIntoPasses, type PositionSample } from "./orbitguard/passes";
import { parseUtcString } from "./orbitguard/time";
import type { FovRequest, SatPass, StatusResult, SubmitResult } from "./orbitguard/types";

const BASE = "https://satchecker.cps.iau.org";
// Keep each server-function RPC comfortably above SatChecker's ~27s payload time
// and below reverse-proxy idle cutoffs (retries happen in separate client RPC calls).
const REQUEST_TIMEOUT_MS = 35_000;
const TASK_ID_RE = /^[0-9a-fA-F-]{8,64}$/;

const RETRY_DELAY_MS = 1_000;
const RETRYABLE_STATUSES = new Set([502, 503, 504]);

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const numOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

function describe(body: unknown, status: number): string {
  if (isObj(body)) {
    const msg = body["message"] ?? body["error"] ?? body["info"];
    if (typeof msg === "string" && msg) return msg.slice(0, 300);
  }
  return `SatChecker answered with status ${status}.`;
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function getJson(
  url: string,
  options: { retries?: number; retryDelayMs?: number; signal?: AbortSignal } = {},
): Promise<{ status: number; body: unknown } | { error: string; aborted?: boolean }> {
  const retries = options.retries ?? 0;
  const retryDelayMs = options.retryDelayMs ?? RETRY_DELAY_MS;
  let lastError = "SatChecker could not be reached.";

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (options.signal?.aborted) {
      return { error: "Cancelled.", aborted: true };
    }
    try {
      const timeoutSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      const signal = options.signal
        ? AbortSignal.any([options.signal, timeoutSignal])
        : timeoutSignal;
      const res = await fetch(url, {
        headers: { accept: "application/json" },
        signal,
      });
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        body = null;
      }
      if (RETRYABLE_STATUSES.has(res.status) && attempt < retries) {
        console.warn(`SatChecker returned HTTP ${res.status}; retrying (${attempt + 1}/${retries})`);
        if (retryDelayMs > 0) await delay(retryDelayMs * (attempt + 1));
        continue;
      }
      return { status: res.status, body };
    } catch (err) {
      if (options.signal?.aborted) {
        return { error: "Cancelled.", aborted: true };
      }
      const timedOut =
        err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      lastError = timedOut
        ? "SatChecker did not answer in time."
        : "SatChecker could not be reached.";
      console.warn(
        `SatChecker request ${timedOut ? "timed out" : "failed"} (attempt ${attempt + 1}/${retries + 1}):`,
        err instanceof Error ? err.message : String(err),
      );
      if (attempt < retries) {
        if (retryDelayMs > 0) await delay(retryDelayMs * (attempt + 1));
        continue;
      }
    }
  }

  return { error: lastError };
}

export async function submitFovTask(p: FovRequest): Promise<SubmitResult> {
  const q = new URLSearchParams({
    latitude: String(p.latitude),
    longitude: String(p.longitude),
    elevation: String(p.elevation),
    start_time_jd: p.startTimeJd.toFixed(8),
    duration: String(Math.round(p.durationSec)),
    ra: String(p.ra),
    dec: String(p.dec),
    fov_radius: String(p.fovRadius),
    group_by: "satellite",
    illuminated_only: "true",
    include_orbital_data: "true",
    data_source: p.dataSource,
    before_only: "true",
    async: "true",
  });
  const r = await getJson(`${BASE}/fov/satellite-passes/?${q.toString()}`);
  if ("error" in r) return { ok: false, error: r.error };
  if (r.status < 200 || r.status >= 300) return { ok: false, error: describe(r.body, r.status) };
  if (isObj(r.body) && typeof r.body["task_id"] === "string" && TASK_ID_RE.test(r.body["task_id"])) {
    return { ok: true, taskId: r.body["task_id"] };
  }
  return { ok: false, error: "SatChecker returned a response OrbitGuard could not read." };
}

function extractProgressPct(body: Json): number | null {
  const direct = numOrNull(body["progress"]);
  if (direct !== null) {
    return direct >= 0 && direct <= 1 ? Math.round(direct * 100) : Math.max(0, Math.min(100, Math.round(direct)));
  }
  const nested = body["meta"] ?? body["info"] ?? body["result"] ?? body["data"];
  if (isObj(nested)) {
    const pct = numOrNull(nested["progress"] ?? nested["percent"] ?? nested["percentage"]);
    if (pct !== null) {
      return pct >= 0 && pct <= 1 ? Math.round(pct * 100) : Math.max(0, Math.min(100, Math.round(pct)));
    }
    const current = numOrNull(nested["current"]);
    const total = numOrNull(nested["total"]);
    if (current !== null && total !== null && total > 0) {
      return Math.max(0, Math.min(100, Math.round((current / total) * 100)));
    }
  }
  return null;
}

function parsePositionObject(
  pos: unknown,
  fallbackName: string,
  fallbackNoradId: number | null,
  orbital: Json,
  fovRadius: number,
): PositionSample | "skip" | null {
  if (!isObj(pos)) return null;
  const when = strOrNull(pos["date_time"]) ?? strOrNull(pos["time"]) ?? strOrNull(pos["timestamp"]);
  const jd = numOrNull(pos["julian_date"]) ?? numOrNull(pos["jd"]);
  const timeMs =
    (when ? parseUtcString(when) : null) ??
    (jd !== null ? Math.round((jd - 2_440_587.5) * 86_400_000) : null);
  const angle = numOrNull(pos["angle"]);
  // A sample without a valid time or non-negative angular separation cannot be used safely.
  if (timeMs === null || angle === null || angle < 0) return null;
  // SatChecker pads the search cone; keep only samples inside the requested radius.
  if (angle > fovRadius) return "skip";
  return {
    noradId: numOrNull(pos["norad_id"]) ?? fallbackNoradId,
    name: strOrNull(pos["name"]) ?? fallbackName,
    timeMs,
    ra: numOrNull(pos["ra"]),
    dec: numOrNull(pos["dec"]),
    altitude: numOrNull(pos["altitude"]),
    azimuth: numOrNull(pos["azimuth"]),
    rangeKm: numOrNull(pos["range_km"]),
    angle,
    epoch: strOrNull(pos["orbital_data_epoch"]) ?? strOrNull(orbital["epoch"]),
    source: strOrNull(orbital["source"]) ?? strOrNull(pos["orbital_data_source"]),
    // Live requests pass illuminated_only=true to SatChecker; use explicit boolean when present.
    illuminated: typeof pos["illuminated"] === "boolean" ? pos["illuminated"] : true,
  };
}

function parseSatellites(
  payload: unknown,
  fovRadius: number,
): { passes: SatPass[]; samples: number; sats: number } | null {
  if (payload === null || payload === undefined) return null;

  // Format 1: array-wrapped payload (either satellite entries with positions[], or flat position rows).
  if (Array.isArray(payload)) {
    if (payload.length === 0) {
      return { passes: [], samples: 0, sats: 0 };
    }
    const samples: PositionSample[] = [];
    const seenSats = new Set<string>();
    for (const item of payload) {
      if (!isObj(item)) return null;
      if (Array.isArray(item["positions"])) {
        const name = strOrNull(item["name"]) ?? strOrNull(item["satellite_name"]);
        const noradId = numOrNull(item["norad_id"]);
        if (!name && noradId === null) return null;
        const label = name ?? `NORAD ${noradId}`;
        const orbital = isObj(item["orbital_data"]) ? item["orbital_data"] : {};
        let used = false;
        for (const pos of item["positions"]) {
          const parsed = parsePositionObject(pos, label, noradId, orbital, fovRadius);
          if (parsed === null) return null;
          if (parsed === "skip") continue;
          used = true;
          samples.push(parsed);
        }
        if (used) seenSats.add(`${noradId ?? "x"}|${label}`);
      } else {
        const name = strOrNull(item["name"]) ?? strOrNull(item["satellite_name"]);
        const noradId = numOrNull(item["norad_id"]);
        if (!name && noradId === null) return null;
        const label = name ?? `NORAD ${noradId}`;
        const orbital = isObj(item["orbital_data"]) ? item["orbital_data"] : {};
        const parsed = parsePositionObject(item, label, noradId, orbital, fovRadius);
        if (parsed === null) return null;
        if (parsed === "skip") continue;
        samples.push(parsed);
        seenSats.add(`${noradId ?? "x"}|${label}`);
      }
    }
    return { passes: groupSamplesIntoPasses(samples), samples: samples.length, sats: seenSats.size };
  }

  if (!isObj(payload)) return null;

  // Format 2: { data: ... } or { result: ... } nested wrapper inside payload.
  if (!("satellites" in payload)) {
    if ("data" in payload && payload["data"] !== undefined) {
      return parseSatellites(payload["data"], fovRadius);
    }
    if ("result" in payload && payload["result"] !== undefined) {
      return parseSatellites(payload["result"], fovRadius);
    }
    return null;
  }

  const rawSatellites = payload["satellites"];
  // Format 3: satellites as an array.
  if (Array.isArray(rawSatellites)) {
    const reportedSatellites = numOrNull(payload["total_satellites"]);
    if (reportedSatellites !== null && reportedSatellites !== rawSatellites.length) return null;
    return parseSatellites(rawSatellites, fovRadius);
  }

  // Format 4 (primary live format): { satellites: Record<string, { name?, norad_id?, orbital_data?, positions: [] }> }.
  if (!isObj(rawSatellites)) return null;
  const entries = Object.entries(rawSatellites);
  const reportedSamples = numOrNull(payload["total_position_results"]);
  const reportedSatellites = numOrNull(payload["total_satellites"]);
  if (reportedSatellites !== null && reportedSatellites !== entries.length) return null;

  const samples: PositionSample[] = [];
  let rawSamples = 0;
  let sats = 0;
  for (const [key, raw] of entries) {
    if (!isObj(raw) || !Array.isArray(raw["positions"])) return null;
    const name = strOrNull(raw["name"]) ?? key;
    const noradId = numOrNull(raw["norad_id"]);
    const orbital = isObj(raw["orbital_data"]) ? raw["orbital_data"] : {};
    let used = false;
    for (const pos of raw["positions"]) {
      if (!isObj(pos)) return null;
      rawSamples++;
      const parsed = parsePositionObject(pos, name, noradId, orbital, fovRadius);
      if (parsed === null) return null;
      if (parsed === "skip") continue;
      used = true;
      samples.push(parsed);
    }
    if (used) sats++;
  }
  if (reportedSamples !== null && reportedSamples !== rawSamples) return null;
  return { passes: groupSamplesIntoPasses(samples), samples: samples.length, sats };
}

export async function fetchFovTask(taskId: string, fovRadius: number): Promise<StatusResult> {
  if (!TASK_ID_RE.test(taskId)) {
    return { state: "failed", error: "Invalid SatChecker task identifier." };
  }
  const r = await getJson(`${BASE}/fov/task-status/${encodeURIComponent(taskId)}`);
  if ("error" in r) return { state: "failed", error: r.error };
  if (r.status < 200 || r.status >= 300) return { state: "failed", error: describe(r.body, r.status) };
  if (!isObj(r.body)) {
    return { state: "failed", error: "SatChecker returned a response OrbitGuard could not read." };
  }
  const status = String(r.body["status"] ?? r.body["task_status"] ?? "").toUpperCase();
  if (
    status === "PENDING" ||
    status === "PROGRESS" ||
    status === "PROCESSING" ||
    status === "STARTED" ||
    status === "RETRY"
  ) {
    const progressPct = extractProgressPct(r.body);
    const message =
      strOrNull(r.body["message"]) ??
      (isObj(r.body["meta"]) ? strOrNull(r.body["meta"]["status"]) ?? strOrNull(r.body["meta"]["message"]) : null) ??
      (isObj(r.body["info"]) ? strOrNull(r.body["info"]["status"]) ?? strOrNull(r.body["info"]["message"]) : null);
    return {
      state: "pending",
      upstreamStatus: status,
      progressPct,
      message,
    };
  }
  if (status === "SUCCESS") {
    const payload =
      r.body["data"] !== undefined
        ? r.body["data"]
        : r.body["result"] !== undefined
          ? r.body["result"]
          : null;
    const parsed = parseSatellites(payload, fovRadius);
    if (!parsed) {
      return {
        state: "failed",
        upstreamStatus: status,
        error: "SatChecker returned invalid satellite prediction data. No plan was created; please try again.",
      };
    }
    return {
      state: "success",
      passes: parsed.passes,
      totalSatellites: parsed.sats,
      sampleCount: parsed.samples,
      retrievedAt: Date.now(),
      apiVersion: strOrNull(r.body["version"]),
      providerSource: strOrNull(r.body["source"]),
    };
  }
  if (status === "FAILURE" || status === "FAILED" || status === "REVOKED" || status === "CANCELLED") {
    return { state: "failed", upstreamStatus: status, error: describe(r.body, r.status) };
  }
  return {
    state: "failed",
    ...(status ? { upstreamStatus: status } : {}),
    error: status
      ? `SatChecker returned the unknown task state “${status}”. Please try again.`
      : "SatChecker returned no task state. Please try again.",
  };
}

export async function pingSatChecker(): Promise<{ ok: boolean; checkedAt: number; latencyMs: number | null }> {
  const started = Date.now();
  try {
    const res = await fetch(`${BASE}/`, {
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    return { ok: res.status < 500, checkedAt: Date.now(), latencyMs: Date.now() - started };
  } catch {
    return { ok: false, checkedAt: Date.now(), latencyMs: null };
  }
}
