import { groupSamplesIntoPasses, type PositionSample } from "./orbitguard/passes";
import { parseUtcString } from "./orbitguard/time";
import type { FovRequest, SatPass, StatusResult, SubmitResult } from "./orbitguard/types";

const BASE = "https://satchecker.cps.iau.org";
const REQUEST_TIMEOUT_MS = 25_000;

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

async function getJson(url: string): Promise<{ status: number; body: unknown } | { error: string }> {
  try {
    const res = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { status: res.status, body };
  } catch (err) {
    console.error("SatChecker request failed", err);
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    return {
      error: timedOut
        ? "SatChecker did not answer in time."
        : "SatChecker could not be reached.",
    };
  }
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
  if (isObj(r.body) && typeof r.body["task_id"] === "string") {
    return { ok: true, taskId: r.body["task_id"] };
  }
  return { ok: false, error: "SatChecker returned a response OrbitGuard could not read." };
}

function parseSatellites(data: unknown, fovRadius: number): { passes: SatPass[]; samples: number; sats: number } | null {
  if (!isObj(data) || !isObj(data["satellites"])) return null;
  const satellites = data["satellites"];
  const entries = Object.entries(satellites);
  const reportedSamples = numOrNull(data["total_position_results"]);
  const reportedSatellites = numOrNull(data["total_satellites"]);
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
      const when = strOrNull(pos["date_time"]);
      const jd = numOrNull(pos["julian_date"]);
      const timeMs =
        (when ? parseUtcString(when) : null) ??
        (jd !== null ? Math.round((jd - 2_440_587.5) * 86_400_000) : null);
      const angle = numOrNull(pos["angle"]);
      // A sample without a valid time or angular separation cannot be used safely.
      if (timeMs === null || angle === null) return null;
      // SatChecker pads the search cone; keep only samples inside the requested radius.
      if (angle > fovRadius) continue;
      used = true;
      samples.push({
        noradId,
        name,
        timeMs,
        ra: numOrNull(pos["ra"]),
        dec: numOrNull(pos["dec"]),
        altitude: numOrNull(pos["altitude"]),
        azimuth: numOrNull(pos["azimuth"]),
        rangeKm: numOrNull(pos["range_km"]),
        angle,
        epoch: strOrNull(pos["orbital_data_epoch"]) ?? strOrNull(orbital["epoch"]),
        source: strOrNull(orbital["source"]) ?? strOrNull(pos["orbital_data_source"]),
      });
    }
    if (used) sats++;
  }
  if (reportedSamples !== null && reportedSamples !== rawSamples) return null;
  return { passes: groupSamplesIntoPasses(samples), samples: samples.length, sats };
}

export async function fetchFovTask(taskId: string, fovRadius: number): Promise<StatusResult> {
  const r = await getJson(`${BASE}/fov/task-status/${taskId}`);
  if ("error" in r) return { state: "failed", error: r.error };
  if (r.status < 200 || r.status >= 300) return { state: "failed", error: describe(r.body, r.status) };
  if (!isObj(r.body)) {
    return { state: "failed", error: "SatChecker returned a response OrbitGuard could not read." };
  }
  const status = String(r.body["status"] ?? "").toUpperCase();
  if (status === "PENDING" || status === "PROCESSING" || status === "STARTED" || status === "RETRY") {
    return { state: "pending" };
  }
  if (status === "SUCCESS") {
    const parsed = parseSatellites(r.body["data"], fovRadius);
    if (!parsed) {
      return {
        state: "failed",
        error: "SatChecker returned invalid satellite prediction data. No plan was created; please try again.",
      };
    }
    return {
      state: "success",
      passes: parsed.passes,
      totalSatellites: parsed.sats,
      sampleCount: parsed.samples,
      retrievedAt: Date.now(),
    };
  }
  if (status === "FAILURE" || status === "FAILED" || status === "REVOKED" || status === "CANCELLED") {
    return { state: "failed", error: describe(r.body, r.status) };
  }
  return {
    state: "failed",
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
