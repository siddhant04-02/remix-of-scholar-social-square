import { mergePasses } from "./passes";
import { LEGACY_WINDOW_SEC, MIN_SPLIT_WINDOW_SEC, WINDOW_SEC } from "./predict";
import type { Mode, ResolvedSession, SatPass, Target } from "./types";

/** Supported window schemes, newest default first. */
export const SUPPORTED_WINDOW_SECS = [WINDOW_SEC, LEGACY_WINDOW_SEC] as const;

/** Freshness window for cached genuine SatChecker prediction snapshots (30 minutes). */
export const SNAPSHOT_TTL_MS = 30 * 60_000;
/**
 * Retention window for resumable pending SatChecker task metadata (1 hour).
 * Public SatChecker ReadTheDocs does not formally document an upstream task-result TTL,
 * so this remains explicitly configurable and unexpired records are never silently deleted.
 */
export const PENDING_TASK_TTL_MS = 60 * 60_000;

const DB_NAME = "orbitguard-satchecker-cache";
const DB_VERSION = 2;
const STORE_NAME = "target_snapshots";
const TASK_STORE_NAME = "prediction_tasks";

export type StorageErrorCode = "blocked" | "unavailable" | "transaction" | "rejected";

export interface StorageWriteResult {
  ok: boolean;
  /** True only when the write was committed to IndexedDB (false for memory-only fallback or errors). */
  persisted: boolean;
  errorCode?: StorageErrorCode;
  error?: string;
}

export interface CacheHealthState {
  errorCode: StorageErrorCode | null;
  error: string | null;
  upgradeBlocked: boolean;
}

export interface TargetSnapshot {
  key: string;
  mode: "live";
  sessionKey: string;
  target: {
    ra: number;
    dec: number;
  };
  params: {
    latitude: number;
    longitude: number;
    elevation: number;
    sessionStartMs: number;
    sessionEndMs: number;
    fovRadius: number;
    dataSource: ResolvedSession["dataSource"];
    illuminatedOnly: true;
    beforeOnly: true;
    groupBy: "satellite";
    windowSec: number;
  };
  passes: SatPass[];
  totalSatellites: number;
  sampleCount: number;
  retrievedAt: number;
  expiresAt: number;
  apiVersion: string | null;
  providerSource: string | null;
  epochs: string[];
}

export interface SessionSnapshotSummary {
  matchedTargets: number;
  totalTargets: number;
  complete: boolean;
  oldestRetrievedAt: number | null;
  newestRetrievedAt: number | null;
  expiresAt: number | null;
  apiVersion: string | null;
  providerSource: string | null;
  passesByTarget: Record<string, SatPass[]>;
  missingTargetIds: string[];
  storageErrorCode?: StorageErrorCode | null;
  storageError?: string | null;
  upgradeBlocked?: boolean;
}

export type PersistedTaskStatus = "pending" | "completed" | "failed" | "expired";

export interface WindowTaskSnapshot {
  key: string;
  mode: "live";
  sessionKey: string;
  targetKey: string;
  targetId: string;
  targetName: string;
  windowStartMs: number;
  durationSec: number;
  params: {
    latitude: number;
    longitude: number;
    elevation: number;
    sessionStartMs: number;
    sessionEndMs: number;
    fovRadius: number;
    dataSource: ResolvedSession["dataSource"];
    ra: number;
    dec: number;
    illuminatedOnly: true;
    beforeOnly: true;
    groupBy: "satellite";
    windowSec: number;
  };
  taskId: string | null;
  status: PersistedTaskStatus;
  upstreamStatus: string | null;
  progressPct: number | null;
  submittedAt: number | null;
  updatedAt: number;
  expiresAt: number;
  lastError: string | null;
  /** Present only when status === "completed" and verified live non-synthetic data. */
  passes?: SatPass[];
  totalSatellites?: number;
  sampleCount?: number;
  retrievedAt?: number;
  apiVersion?: string | null;
  providerSource?: string | null;
}

export interface TargetTaskSummary {
  targetId: string;
  targetName: string;
  windowSec: number;
  completedWindows: number;
  pendingWindows: number;
  failedWindows: number;
  missingWindows: number;
  totalWindows: number;
  resumableTaskCount: number;
}

export interface SessionTaskSummary {
  records: WindowTaskSnapshot[];
  byWindowKey: Record<string, WindowTaskSnapshot>;
  byTarget: Record<string, TargetTaskSummary>;
  windowSecByTarget: Record<string, number>;
  completedWindows: number;
  pendingTasks: WindowTaskSnapshot[];
  failedWindows: number;
  missingWindows: number;
  totalExpectedWindows: number;
  storageErrorCode?: StorageErrorCode | null;
  storageError?: string | null;
  upgradeBlocked?: boolean;
}

export interface ReconcileTargetResult {
  status: "already_complete" | "assembled" | "incomplete" | "write_failed";
  snapshot: TargetSnapshot | null;
  windowSec: number;
  completedWindows: number;
  totalWindows: number;
  pendingWindows: number;
  failedWindows: number;
  writeResult?: StorageWriteResult;
}

export interface ReconcileSessionResult {
  snapshotSummary: SessionSnapshotSummary;
  taskSummary: SessionTaskSummary;
  assembledTargetIds: string[];
  writeFailures: Array<{
    targetId: string;
    targetName: string;
    error: string;
    errorCode?: StorageErrorCode;
  }>;
  storageHealth: CacheHealthState;
}

const norm = (n: number) => Number(n.toFixed(6));

/** Single source of truth for the expected windows covering a session for a given window scheme. */
export function getExpectedSessionWindows(
  session: ResolvedSession,
  windowSec: number = WINDOW_SEC,
): Array<{ windowStartMs: number; durationSec: number }> {
  const stepSec = Math.max(60, Math.round(windowSec));
  const windows: Array<{ windowStartMs: number; durationSec: number }> = [];
  for (let s = session.sessionStartMs; s < session.sessionEndMs; s += stepSec * 1000) {
    const durationSec = Math.max(
      60,
      Math.round(Math.min(stepSec * 1000, session.sessionEndMs - s) / 1000),
    );
    windows.push({ windowStartMs: s, durationSec });
  }
  return windows;
}

/**
 * Verifies that the supplied `[startMs, endMs]` intervals contiguously cover
 * `[targetStartMs, targetEndMs]` with zero gaps.
 */
export function coversIntervalContiguously(
  intervals: Array<{ startMs: number; endMs: number }>,
  targetStartMs: number,
  targetEndMs: number,
): boolean {
  if (targetEndMs <= targetStartMs) return true;
  if (intervals.length === 0) return false;
  const sorted = [...intervals]
    .filter((iv) => iv.endMs > iv.startMs)
    .sort((a, b) => a.startMs - b.startMs);
  let covered = targetStartMs;
  for (const iv of sorted) {
    if (iv.endMs <= covered) continue;
    if (iv.startMs > covered) return false;
    covered = iv.endMs;
    if (covered >= targetEndMs) return true;
  }
  return covered >= targetEndMs;
}

/**
 * Exact parameter key covering every query field that changes SatChecker FOV results.
 */
export function buildSessionCacheKey(
  session: ResolvedSession,
  windowSec: number = WINDOW_SEC,
): string {
  return JSON.stringify({
    lat: norm(session.latitude),
    lon: norm(session.longitude),
    elev: Math.round(session.elevation * 100) / 100,
    startMs: session.sessionStartMs,
    endMs: session.sessionEndMs,
    fov: norm(session.fovRadius),
    source: session.dataSource,
    illuminatedOnly: true,
    beforeOnly: true,
    groupBy: "satellite",
    windowSec: Math.round(windowSec),
  });
}

export function buildTargetCacheKey(
  session: ResolvedSession,
  target: Pick<Target, "ra" | "dec">,
  windowSec: number = WINDOW_SEC,
): string {
  return JSON.stringify({
    session: buildSessionCacheKey(session, windowSec),
    ra: norm(target.ra),
    dec: norm(target.dec),
  });
}

/**
 * Exact parameter key covering a single target's SatChecker FOV task window.
 * `windowSec` identifies the session scheme (3600 or legacy 1800) so split child
 * durations (e.g. 1800s inside a 3600s scheme) never collide with legacy 1800s keys.
 */
export function buildWindowTaskCacheKey(
  session: ResolvedSession,
  target: Pick<Target, "ra" | "dec">,
  windowStartMs: number,
  durationSec: number,
  windowSec: number = WINDOW_SEC,
): string {
  return JSON.stringify({
    target: buildTargetCacheKey(session, target, windowSec),
    windowStartMs,
    durationSec: Math.round(durationSec),
  });
}

/** Optional in-memory fallback when IndexedDB is unavailable (e.g., SSR or Node unit tests). */
const memoryFallback = new Map<string, TargetSnapshot>();
const memoryTaskFallback = new Map<string, WindowTaskSnapshot>();

let cachedDb: IDBDatabase | null = null;
let openingDbPromise: Promise<OpenDbResult> | null = null;
let lastStorageHealth: CacheHealthState = {
  errorCode: null,
  error: null,
  upgradeBlocked: false,
};

function setStorageError(errorCode: StorageErrorCode, error: string): void {
  lastStorageHealth = {
    errorCode,
    error,
    upgradeBlocked: errorCode === "blocked",
  };
}

function clearStorageError(): void {
  if (lastStorageHealth.errorCode !== null) {
    lastStorageHealth = {
      errorCode: null,
      error: null,
      upgradeBlocked: false,
    };
  }
}

/** Returns the most recent IndexedDB health status (upgrade blocked, transaction error, etc.). */
export function getStorageHealth(): CacheHealthState {
  return { ...lastStorageHealth };
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== "undefined" && indexedDB !== null;
}

type OpenDbResult =
  | { status: "ok"; db: IDBDatabase }
  | { status: "unavailable" }
  | { status: "blocked"; error: string }
  | { status: "error"; error: string };

const BLOCKED_DB_MESSAGE =
  "Browser storage upgrade is blocked by another open OrbitGuard tab. Close other OrbitGuard tabs and try again.";

function openDb(): Promise<OpenDbResult> {
  if (!hasIndexedDb()) {
    return Promise.resolve({ status: "unavailable" });
  }
  if (cachedDb) {
    return Promise.resolve({ status: "ok", db: cachedDb });
  }
  if (openingDbPromise) {
    return openingDbPromise;
  }

  openingDbPromise = new Promise<OpenDbResult>((resolve) => {
    let settled = false;
    const finish = (result: OpenDbResult) => {
      if (settled) return;
      settled = true;
      openingDbPromise = null;
      resolve(result);
    };

    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "key" });
        }
        if (!db.objectStoreNames.contains(TASK_STORE_NAME)) {
          db.createObjectStore(TASK_STORE_NAME, { keyPath: "key" });
        }
      };
      req.onblocked = () => {
        setStorageError("blocked", BLOCKED_DB_MESSAGE);
        finish({ status: "blocked", error: BLOCKED_DB_MESSAGE });
      };
      req.onerror = () => {
        const msg =
          req.error?.message || "Could not open browser IndexedDB storage for satellite predictions.";
        setStorageError("transaction", msg);
        finish({ status: "error", error: msg });
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          if (cachedDb === db) cachedDb = null;
        };
        if ("onclose" in db) {
          db.onclose = () => {
            if (cachedDb === db) cachedDb = null;
          };
        }
        cachedDb = db;
        clearStorageError();
        if (settled) {
          // Upgrade unblocked after a previous onblocked callback; keep the connection closed or ready.
          return;
        }
        finish({ status: "ok", db });
      };
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? `Could not open browser storage: ${err.message}`
          : "Could not open browser IndexedDB storage.";
      setStorageError("transaction", msg);
      finish({ status: "error", error: msg });
    }
  });

  return openingDbPromise;
}

async function idbGetStore<T>(
  storeName: string,
  fallback: Map<string, T>,
  key: string,
): Promise<T | null> {
  const opened = await openDb();
  if (opened.status === "unavailable") {
    return fallback.get(key) ?? null;
  }
  if (opened.status !== "ok") {
    return null;
  }
  return new Promise((resolve) => {
    try {
      const tx = opened.db.transaction(storeName, "readonly");
      const store = tx.objectStore(storeName);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => {
        const msg = req.error?.message || `Could not read from browser storage (${storeName}).`;
        setStorageError("transaction", msg);
        resolve(null);
      };
    } catch (err) {
      if (cachedDb === opened.db) cachedDb = null;
      const msg =
        err instanceof Error && err.message
          ? `Browser storage read failed: ${err.message}`
          : `Could not read from browser storage (${storeName}).`;
      setStorageError("transaction", msg);
      resolve(null);
    }
  });
}

async function idbPutStore<T extends { key: string }>(
  storeName: string,
  fallback: Map<string, T>,
  value: T,
): Promise<StorageWriteResult> {
  const opened = await openDb();
  if (opened.status === "unavailable") {
    fallback.set(value.key, value);
    return {
      ok: true,
      persisted: false,
      errorCode: "unavailable",
      error: "Browser IndexedDB is unavailable; data is kept only in memory for this session.",
    };
  }
  if (opened.status === "blocked") {
    return {
      ok: false,
      persisted: false,
      errorCode: "blocked",
      error: opened.error,
    };
  }
  if (opened.status === "error") {
    return {
      ok: false,
      persisted: false,
      errorCode: "transaction",
      error: opened.error,
    };
  }

  return new Promise((resolve) => {
    let txErrorMsg: string | null = null;
    try {
      const tx = opened.db.transaction(storeName, "readwrite");
      const store = tx.objectStore(storeName);
      const req = store.put(value);
      req.onerror = () => {
        txErrorMsg = req.error?.message || `Failed to save record in ${storeName}.`;
      };
      tx.oncomplete = () => {
        fallback.set(value.key, value);
        clearStorageError();
        resolve({ ok: true, persisted: true });
      };
      tx.onerror = () => {
        const msg = txErrorMsg ?? tx.error?.message ?? `Failed to save record in ${storeName}.`;
        setStorageError("transaction", msg);
        resolve({ ok: false, persisted: false, errorCode: "transaction", error: msg });
      };
      tx.onabort = () => {
        const msg =
          txErrorMsg ?? tx.error?.message ?? `Browser storage write was aborted (${storeName}).`;
        setStorageError("transaction", msg);
        resolve({ ok: false, persisted: false, errorCode: "transaction", error: msg });
      };
    } catch (err) {
      if (cachedDb === opened.db) cachedDb = null;
      const msg =
        err instanceof Error && err.message
          ? `Browser storage write failed: ${err.message}`
          : `Failed to save record in ${storeName}.`;
      setStorageError("transaction", msg);
      resolve({ ok: false, persisted: false, errorCode: "transaction", error: msg });
    }
  });
}

async function idbDeleteStore<T>(
  storeName: string,
  fallback: Map<string, T>,
  key: string,
): Promise<boolean> {
  fallback.delete(key);
  const opened = await openDb();
  if (opened.status === "unavailable") {
    return true;
  }
  if (opened.status !== "ok") {
    return false;
  }
  return new Promise((resolve) => {
    try {
      const tx = opened.db.transaction(storeName, "readwrite");
      const store = tx.objectStore(storeName);
      store.delete(key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => {
        setStorageError(
          "transaction",
          tx.error?.message || `Failed to delete record from ${storeName}.`,
        );
        resolve(false);
      };
      tx.onabort = () => {
        setStorageError(
          "transaction",
          tx.error?.message || `Browser storage delete was aborted (${storeName}).`,
        );
        resolve(false);
      };
    } catch (err) {
      if (cachedDb === opened.db) cachedDb = null;
      setStorageError(
        "transaction",
        err instanceof Error && err.message
          ? `Browser storage delete failed: ${err.message}`
          : `Failed to delete record from ${storeName}.`,
      );
      resolve(false);
    }
  });
}

const idbGet = (key: string) => idbGetStore(STORE_NAME, memoryFallback, key);
const idbPut = (snapshot: TargetSnapshot) => idbPutStore(STORE_NAME, memoryFallback, snapshot);
const idbDelete = (key: string) => idbDeleteStore(STORE_NAME, memoryFallback, key);

function collectEpochs(passes: SatPass[]): string[] {
  return [...new Set(passes.map((p) => p.epoch).filter((e): e is string => Boolean(e)))];
}

function isSyntheticPass(p: SatPass): boolean {
  return (
    /^DEMO-SAT-/i.test(p.name) ||
    (p.source !== null && /synthetic|demo/i.test(p.source))
  );
}

function matchesExactWindowParams(
  entry: WindowTaskSnapshot,
  session: ResolvedSession,
  target: Pick<Target, "ra" | "dec">,
  windowStartMs: number,
  durationSec: number,
  windowSec: number = WINDOW_SEC,
): boolean {
  const p = entry.params;
  if (!p) return false;
  return (
    entry.mode === "live" &&
    entry.windowStartMs === windowStartMs &&
    Math.round(entry.durationSec) === Math.round(durationSec) &&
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

/** Deduplicates identical pass entries across windows and merges split boundary crossings. */
export function dedupeAndMergePasses(passes: SatPass[]): SatPass[] {
  const seen = new Set<string>();
  const unique: SatPass[] = [];
  for (const p of passes) {
    const key = `${p.noradId ?? "x"}|${p.name}|${p.startMs}|${p.endMs}|${p.closestMs}|${p.angle ?? "n"}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(p);
  }
  return mergePasses(unique);
}

function buildTargetSnapshotObject(args: {
  session: ResolvedSession;
  target: Pick<Target, "ra" | "dec">;
  passes: SatPass[];
  totalSatellites: number;
  sampleCount: number;
  retrievedAt: number;
  apiVersion?: string | null;
  providerSource?: string | null;
  ttlMs?: number;
  expiresAt?: number;
  windowSec?: number;
}): TargetSnapshot {
  const windowSec = Math.round(args.windowSec ?? WINDOW_SEC);
  const key = buildTargetCacheKey(args.session, args.target, windowSec);
  const ttl = args.ttlMs ?? SNAPSHOT_TTL_MS;
  return {
    key,
    mode: "live",
    sessionKey: buildSessionCacheKey(args.session, windowSec),
    target: { ra: norm(args.target.ra), dec: norm(args.target.dec) },
    params: {
      latitude: norm(args.session.latitude),
      longitude: norm(args.session.longitude),
      elevation: Math.round(args.session.elevation * 100) / 100,
      sessionStartMs: args.session.sessionStartMs,
      sessionEndMs: args.session.sessionEndMs,
      fovRadius: norm(args.session.fovRadius),
      dataSource: args.session.dataSource,
      illuminatedOnly: true,
      beforeOnly: true,
      groupBy: "satellite",
      windowSec,
    },
    passes: args.passes,
    totalSatellites: args.totalSatellites,
    sampleCount: args.sampleCount,
    retrievedAt: args.retrievedAt,
    expiresAt: args.expiresAt ?? args.retrievedAt + ttl,
    apiVersion: args.apiVersion ?? null,
    providerSource: args.providerSource ?? null,
    epochs: collectEpochs(args.passes),
  };
}

/**
 * Persists a successfully parsed, genuine SatChecker dataset for one target and reports
 * exact persistence status (`ok`, `persisted`, `errorCode`, `error`).
 * Explicitly rejects Demo Mode data or synthetic passes.
 */
export async function saveTargetSnapshotWithResult(args: {
  mode: Mode;
  session: ResolvedSession;
  target: Pick<Target, "ra" | "dec">;
  passes: SatPass[];
  totalSatellites: number;
  sampleCount: number;
  retrievedAt: number;
  apiVersion?: string | null;
  providerSource?: string | null;
  ttlMs?: number;
  expiresAt?: number;
  windowSec?: number;
}): Promise<StorageWriteResult> {
  if (args.mode !== "live") {
    return {
      ok: false,
      persisted: false,
      errorCode: "rejected",
      error: "Demo Mode data cannot be saved to live prediction snapshots.",
    };
  }
  if (args.passes.some(isSyntheticPass)) {
    return {
      ok: false,
      persisted: false,
      errorCode: "rejected",
      error: "Synthetic passes cannot be saved to live prediction snapshots.",
    };
  }
  const snapshot = buildTargetSnapshotObject(args);
  return idbPut(snapshot);
}

/**
 * Backwards-compatible boolean wrapper around `saveTargetSnapshotWithResult`.
 */
export async function saveTargetSnapshot(args: {
  mode: Mode;
  session: ResolvedSession;
  target: Pick<Target, "ra" | "dec">;
  passes: SatPass[];
  totalSatellites: number;
  sampleCount: number;
  retrievedAt: number;
  apiVersion?: string | null;
  providerSource?: string | null;
  ttlMs?: number;
  expiresAt?: number;
  windowSec?: number;
}): Promise<boolean> {
  const result = await saveTargetSnapshotWithResult(args);
  return result.ok;
}

async function getTargetSnapshotForScheme(
  session: ResolvedSession,
  target: Pick<Target, "ra" | "dec">,
  windowSec: number,
  now: number,
): Promise<TargetSnapshot | null> {
  const key = buildTargetCacheKey(session, target, windowSec);
  const entry = await idbGet(key);
  if (!entry) return null;
  if (entry.mode !== "live" || entry.key !== key) return null;
  if (entry.expiresAt <= now) {
    await idbDelete(key);
    return null;
  }
  if (!Array.isArray(entry.passes) || entry.passes.some(isSyntheticPass)) {
    await idbDelete(key);
    return null;
  }
  return entry;
}

/**
 * Returns a fresh, exact-match cached snapshot for one target (checking default 3600s
 * then legacy 1800s unless `windowSec` is explicitly requested), or null if absent/expired/invalid.
 */
export async function getTargetSnapshot(
  session: ResolvedSession,
  target: Pick<Target, "ra" | "dec">,
  now = Date.now(),
  windowSec?: number,
): Promise<TargetSnapshot | null> {
  if (windowSec !== undefined) {
    return getTargetSnapshotForScheme(session, target, windowSec, now);
  }
  for (const scheme of SUPPORTED_WINDOW_SECS) {
    const found = await getTargetSnapshotForScheme(session, target, scheme, now);
    if (found) return found;
  }
  return null;
}

/**
 * Loads exact-match fresh SatChecker snapshots for a list of targets.
 */
export async function getSessionSnapshots(
  session: ResolvedSession,
  targets: Target[],
  now = Date.now(),
): Promise<SessionSnapshotSummary> {
  const passesByTarget: Record<string, SatPass[]> = {};
  const missingTargetIds: string[] = [];
  let oldestRetrievedAt: number | null = null;
  let newestRetrievedAt: number | null = null;
  let expiresAt: number | null = null;
  let apiVersion: string | null = null;
  let providerSource: string | null = null;

  const snapshots = await Promise.all(targets.map((t) => getTargetSnapshot(session, t, now)));
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i]!;
    const snap = snapshots[i] ?? null;
    if (!snap) {
      missingTargetIds.push(t.id);
      continue;
    }
    passesByTarget[t.id] = snap.passes;
    oldestRetrievedAt =
      oldestRetrievedAt === null ? snap.retrievedAt : Math.min(oldestRetrievedAt, snap.retrievedAt);
    newestRetrievedAt =
      newestRetrievedAt === null ? snap.retrievedAt : Math.max(newestRetrievedAt, snap.retrievedAt);
    expiresAt = expiresAt === null ? snap.expiresAt : Math.min(expiresAt, snap.expiresAt);
    if (!apiVersion && snap.apiVersion) apiVersion = snap.apiVersion;
    if (!providerSource && snap.providerSource) providerSource = snap.providerSource;
  }

  const matchedTargets = targets.length - missingTargetIds.length;
  const health = getStorageHealth();
  return {
    matchedTargets,
    totalTargets: targets.length,
    complete: targets.length > 0 && missingTargetIds.length === 0,
    oldestRetrievedAt,
    newestRetrievedAt,
    expiresAt,
    apiVersion,
    providerSource,
    passesByTarget,
    missingTargetIds,
    storageErrorCode: health.errorCode,
    storageError: health.error,
    upgradeBlocked: health.upgradeBlocked,
  };
}

/**
 * Persists a single SatChecker window task record and returns detailed storage status.
 * Strictly rejects Demo Mode or synthetic passes.
 */
export async function saveWindowTaskStateWithResult(args: {
  mode: Mode;
  session: ResolvedSession;
  target: Target;
  windowStartMs: number;
  durationSec: number;
  windowSec?: number;
  taskId: string | null;
  status: PersistedTaskStatus;
  upstreamStatus?: string | null;
  progressPct?: number | null;
  submittedAt?: number | null;
  updatedAt?: number;
  lastError?: string | null;
  passes?: SatPass[];
  totalSatellites?: number;
  sampleCount?: number;
  retrievedAt?: number;
  apiVersion?: string | null;
  providerSource?: string | null;
  ttlMs?: number;
}): Promise<StorageWriteResult> {
  if (args.mode !== "live") {
    return {
      ok: false,
      persisted: false,
      errorCode: "rejected",
      error: "Demo Mode data cannot be saved to live prediction tasks.",
    };
  }
  if (args.passes && args.passes.some(isSyntheticPass)) {
    return {
      ok: false,
      persisted: false,
      errorCode: "rejected",
      error: "Synthetic passes cannot be saved to live prediction tasks.",
    };
  }

  const durationSec = Math.round(args.durationSec);
  const windowSec = Math.round(args.windowSec ?? WINDOW_SEC);
  const now = args.updatedAt ?? Date.now();
  const key = buildWindowTaskCacheKey(
    args.session,
    args.target,
    args.windowStartMs,
    durationSec,
    windowSec,
  );
  const isCompleted = args.status === "completed";
  const baseTime = isCompleted ? (args.retrievedAt ?? now) : (args.submittedAt ?? now);
  const ttl = args.ttlMs ?? (isCompleted ? SNAPSHOT_TTL_MS : PENDING_TASK_TTL_MS);

  const record: WindowTaskSnapshot = {
    key,
    mode: "live",
    sessionKey: buildSessionCacheKey(args.session, windowSec),
    targetKey: buildTargetCacheKey(args.session, args.target, windowSec),
    targetId: args.target.id,
    targetName: args.target.name,
    windowStartMs: args.windowStartMs,
    durationSec,
    params: {
      latitude: norm(args.session.latitude),
      longitude: norm(args.session.longitude),
      elevation: Math.round(args.session.elevation * 100) / 100,
      sessionStartMs: args.session.sessionStartMs,
      sessionEndMs: args.session.sessionEndMs,
      fovRadius: norm(args.session.fovRadius),
      dataSource: args.session.dataSource,
      ra: norm(args.target.ra),
      dec: norm(args.target.dec),
      illuminatedOnly: true,
      beforeOnly: true,
      groupBy: "satellite",
      windowSec,
    },
    taskId: args.taskId,
    status: args.status,
    upstreamStatus: args.upstreamStatus ?? null,
    progressPct: args.progressPct ?? null,
    submittedAt: args.submittedAt ?? null,
    updatedAt: now,
    expiresAt: baseTime + ttl,
    lastError: args.lastError ?? null,
    ...(isCompleted && args.passes !== undefined
      ? {
          passes: args.passes,
          totalSatellites: args.totalSatellites ?? 0,
          sampleCount: args.sampleCount ?? 0,
          retrievedAt: args.retrievedAt ?? now,
          apiVersion: args.apiVersion ?? null,
          providerSource: args.providerSource ?? null,
        }
      : {}),
  };

  return idbPutStore(TASK_STORE_NAME, memoryTaskFallback, record);
}

/**
 * Backwards-compatible boolean wrapper around `saveWindowTaskStateWithResult`.
 */
export async function saveWindowTaskState(args: {
  mode: Mode;
  session: ResolvedSession;
  target: Target;
  windowStartMs: number;
  durationSec: number;
  windowSec?: number;
  taskId: string | null;
  status: PersistedTaskStatus;
  upstreamStatus?: string | null;
  progressPct?: number | null;
  submittedAt?: number | null;
  updatedAt?: number;
  lastError?: string | null;
  passes?: SatPass[];
  totalSatellites?: number;
  sampleCount?: number;
  retrievedAt?: number;
  apiVersion?: string | null;
  providerSource?: string | null;
  ttlMs?: number;
}): Promise<boolean> {
  const result = await saveWindowTaskStateWithResult(args);
  return result.ok;
}

/**
 * Returns a fresh, exact-parameter window task record, or null if absent, mismatched,
 * synthetic, or expired.
 */
export async function getWindowTaskState(
  session: ResolvedSession,
  target: Pick<Target, "ra" | "dec">,
  windowStartMs: number,
  durationSec: number,
  now = Date.now(),
  windowSec: number = WINDOW_SEC,
): Promise<WindowTaskSnapshot | null> {
  const key = buildWindowTaskCacheKey(session, target, windowStartMs, durationSec, windowSec);
  const entry = await idbGetStore(TASK_STORE_NAME, memoryTaskFallback, key);
  if (!entry) return null;
  if (entry.mode !== "live" || entry.key !== key) return null;
  if (!matchesExactWindowParams(entry, session, target, windowStartMs, durationSec, windowSec)) {
    return null;
  }
  if (entry.expiresAt <= now) {
    await idbDeleteStore(TASK_STORE_NAME, memoryTaskFallback, key);
    return null;
  }
  if (entry.status === "completed") {
    if (!Array.isArray(entry.passes) || entry.passes.some(isSyntheticPass)) {
      await idbDeleteStore(TASK_STORE_NAME, memoryTaskFallback, key);
      return null;
    }
  }
  return entry;
}

/**
 * Resolves a single expected window `[windowStartMs, windowStartMs + durationSec * 1000]`
 * under `windowSec`, returning exact leaf record(s) — including contiguous binary-split
 * child records (e.g., 3600s -> two 1800s -> 900s) persisted under the same scheme.
 */
async function resolveWindowRecordsRecursive(
  session: ResolvedSession,
  target: Pick<Target, "ra" | "dec">,
  windowStartMs: number,
  durationSec: number,
  windowSec: number,
  now: number,
): Promise<WindowTaskSnapshot[]> {
  const roundedDur = Math.round(durationSec);
  const direct = await getWindowTaskState(session, target, windowStartMs, roundedDur, now, windowSec);
  if (direct && (direct.status === "completed" || (direct.status === "pending" && direct.taskId))) {
    return [direct];
  }
  if (windowSec > LEGACY_WINDOW_SEC && roundedDur > MIN_SPLIT_WINDOW_SEC) {
    const firstHalfSec = Math.floor(roundedDur / 2);
    const secondHalfSec = roundedDur - firstHalfSec;
    if (firstHalfSec >= MIN_SPLIT_WINDOW_SEC / 2 && secondHalfSec >= MIN_SPLIT_WINDOW_SEC / 2) {
      const [left, right] = await Promise.all([
        resolveWindowRecordsRecursive(
          session,
          target,
          windowStartMs,
          firstHalfSec,
          windowSec,
          now,
        ),
        resolveWindowRecordsRecursive(
          session,
          target,
          windowStartMs + firstHalfSec * 1000,
          secondHalfSec,
          windowSec,
          now,
        ),
      ]);
      const combined = [...left, ...right];
      if (combined.length > 0) {
        return combined;
      }
    }
  }
  return direct ? [direct] : [];
}

function isWindowCoveredByCompletedRecords(
  records: WindowTaskSnapshot[],
  windowStartMs: number,
  durationSec: number,
): boolean {
  const completedIntervals = records
    .filter((r) => r.status === "completed" && Array.isArray(r.passes))
    .map((r) => ({ startMs: r.windowStartMs, endMs: r.windowStartMs + r.durationSec * 1000 }));
  return coversIntervalContiguously(
    completedIntervals,
    windowStartMs,
    windowStartMs + Math.round(durationSec) * 1000,
  );
}

/**
 * Determines which window scheme applies to a target: keeps legacy 1800s whenever
 * any fresh completed or resumable pending 1800s record (or legacy snapshot) exists so
 * existing tasks are never orphaned or resubmitted; otherwise defaults to 3600s.
 */
async function resolveTargetWindowScheme(
  session: ResolvedSession,
  target: Pick<Target, "ra" | "dec">,
  now: number,
): Promise<{ windowSec: number; legacyRecords: WindowTaskSnapshot[] }> {
  const legacyWindows = getExpectedSessionWindows(session, LEGACY_WINDOW_SEC);
  const legacyEntries = await Promise.all(
    legacyWindows.map((w) =>
      getWindowTaskState(
        session,
        target,
        w.windowStartMs,
        w.durationSec,
        now,
        LEGACY_WINDOW_SEC,
      ),
    ),
  );
  const legacyRecords: WindowTaskSnapshot[] = [];
  let hasActiveLegacyTask = false;
  for (const entry of legacyEntries) {
    if (!entry) continue;
    legacyRecords.push(entry);
    if (entry.status === "completed" || (entry.status === "pending" && entry.taskId)) {
      hasActiveLegacyTask = true;
    }
  }
  if (hasActiveLegacyTask) {
    return { windowSec: LEGACY_WINDOW_SEC, legacyRecords };
  }
  // If a complete fresh snapshot exists under 3600s use 3600s; otherwise if only a legacy 1800s snapshot exists, keep 1800s.
  const currentSnap = await getTargetSnapshotForScheme(session, target, WINDOW_SEC, now);
  if (!currentSnap) {
    const legacySnap = await getTargetSnapshotForScheme(session, target, LEGACY_WINDOW_SEC, now);
    if (legacySnap) {
      return { windowSec: LEGACY_WINDOW_SEC, legacyRecords };
    }
  }
  return { windowSec: WINDOW_SEC, legacyRecords: [] };
}

interface CollectedTargetWindowState {
  windowSec: number;
  expectedWindows: Array<{ windowStartMs: number; durationSec: number }>;
  records: WindowTaskSnapshot[];
  completedRecords: WindowTaskSnapshot[];
  pendingTasks: WindowTaskSnapshot[];
  targetSummary: TargetTaskSummary;
}

async function collectTargetWindowState(
  session: ResolvedSession,
  target: Target,
  now: number,
): Promise<CollectedTargetWindowState> {
  const { windowSec, legacyRecords } = await resolveTargetWindowScheme(session, target, now);
  const expectedWindows = getExpectedSessionWindows(session, windowSec);
  const records: WindowTaskSnapshot[] = [];
  const completedRecords: WindowTaskSnapshot[] = [];
  const pendingTasks: WindowTaskSnapshot[] = [];
  let tCompleted = 0;
  let tPending = 0;
  let tFailed = 0;
  let tResumable = 0;

  if (windowSec === LEGACY_WINDOW_SEC) {
    const legacyByStart = new Map(legacyRecords.map((r) => [r.windowStartMs, r]));
    for (const w of expectedWindows) {
      const entry = legacyByStart.get(w.windowStartMs);
      if (!entry) continue;
      records.push(entry);
      if (entry.status === "completed") {
        tCompleted++;
        if (Array.isArray(entry.passes)) completedRecords.push(entry);
      } else if (entry.status === "pending" && entry.taskId) {
        tPending++;
        tResumable++;
        pendingTasks.push(entry);
      } else if (entry.status === "failed" || entry.status === "expired") {
        tFailed++;
      }
    }
  } else {
    const resolvedPerWindow = await Promise.all(
      expectedWindows.map((w) =>
        resolveWindowRecordsRecursive(
          session,
          target,
          w.windowStartMs,
          w.durationSec,
          windowSec,
          now,
        ),
      ),
    );
    for (let i = 0; i < expectedWindows.length; i++) {
      const w = expectedWindows[i]!;
      const resolved = resolvedPerWindow[i]!;
      for (const entry of resolved) {
        records.push(entry);
        if (entry.status === "pending" && entry.taskId) {
          tResumable++;
          pendingTasks.push(entry);
        }
      }
      if (isWindowCoveredByCompletedRecords(resolved, w.windowStartMs, w.durationSec)) {
        tCompleted++;
        completedRecords.push(
          ...resolved.filter((r) => r.status === "completed" && Array.isArray(r.passes)),
        );
      } else if (resolved.some((r) => r.status === "pending" && r.taskId)) {
        tPending++;
      } else if (resolved.some((r) => r.status === "failed" || r.status === "expired")) {
        tFailed++;
      }
    }
  }

  const tMissing = Math.max(0, expectedWindows.length - tCompleted - tPending - tFailed);
  return {
    windowSec,
    expectedWindows,
    records,
    completedRecords,
    pendingTasks,
    targetSummary: {
      targetId: target.id,
      targetName: target.name,
      windowSec,
      completedWindows: tCompleted,
      pendingWindows: tPending,
      failedWindows: tFailed,
      missingWindows: tMissing,
      totalWindows: expectedWindows.length,
      resumableTaskCount: tResumable,
    },
  };
}

/**
 * Loads all fresh, exact-parameter window task records for the current session and targets.
 * Preserves legacy 1800s targets alongside new 3600s targets and produces canonical
 * `byTarget` counts that sum identically to overall totals.
 */
export async function getSessionTaskStates(
  session: ResolvedSession,
  targets: Target[],
  now = Date.now(),
): Promise<SessionTaskSummary> {
  const collected = await Promise.all(
    targets.map((target) => collectTargetWindowState(session, target, now)),
  );
  const records: WindowTaskSnapshot[] = [];
  const byWindowKey: Record<string, WindowTaskSnapshot> = {};
  const byTarget: Record<string, TargetTaskSummary> = {};
  const windowSecByTarget: Record<string, number> = {};
  const pendingTasks: WindowTaskSnapshot[] = [];
  let completedWindows = 0;
  let failedWindows = 0;
  let missingWindows = 0;
  let totalExpectedWindows = 0;

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i]!;
    const state = collected[i]!;
    windowSecByTarget[target.id] = state.windowSec;
    byTarget[target.id] = state.targetSummary;
    totalExpectedWindows += state.targetSummary.totalWindows;
    completedWindows += state.targetSummary.completedWindows;
    failedWindows += state.targetSummary.failedWindows;
    missingWindows += state.targetSummary.missingWindows;
    for (const entry of state.records) {
      records.push(entry);
      byWindowKey[entry.key] = entry;
    }
    pendingTasks.push(...state.pendingTasks);
  }

  const health = getStorageHealth();
  return {
    records,
    byWindowKey,
    byTarget,
    windowSecByTarget,
    completedWindows,
    pendingTasks,
    failedWindows,
    missingWindows,
    totalExpectedWindows,
    storageErrorCode: health.errorCode,
    storageError: health.error,
    upgradeBlocked: health.upgradeBlocked,
  };
}

interface InternalReconcileTargetResult extends ReconcileTargetResult {
  records: WindowTaskSnapshot[];
  pendingTasks: WindowTaskSnapshot[];
  targetSummary: TargetTaskSummary;
}

async function collectAndReconcileTarget(
  session: ResolvedSession,
  target: Target,
  now: number,
): Promise<InternalReconcileTargetResult> {
  const existing = await getTargetSnapshot(session, target, now);
  if (existing) {
    const scheme = existing.params.windowSec;
    const totalWindows = getExpectedSessionWindows(session, scheme).length;
    return {
      status: "already_complete",
      snapshot: existing,
      windowSec: scheme,
      completedWindows: totalWindows,
      totalWindows,
      pendingWindows: 0,
      failedWindows: 0,
      records: [],
      pendingTasks: [],
      targetSummary: {
        targetId: target.id,
        targetName: target.name,
        windowSec: scheme,
        completedWindows: totalWindows,
        pendingWindows: 0,
        failedWindows: 0,
        missingWindows: 0,
        totalWindows,
        resumableTaskCount: 0,
      },
    };
  }

  const state = await collectTargetWindowState(session, target, now);
  const { windowSec, completedRecords, records, pendingTasks, targetSummary } = state;
  const totalWindows = targetSummary.totalWindows;

  if (totalWindows === 0) {
    return {
      status: "incomplete",
      snapshot: null,
      windowSec,
      completedWindows: 0,
      totalWindows: 0,
      pendingWindows: 0,
      failedWindows: 0,
      records,
      pendingTasks,
      targetSummary,
    };
  }

  // Strictly verify contiguous full-session coverage before promoting to target_snapshots.
  const allIntervals = completedRecords.map((r) => ({
    startMs: r.windowStartMs,
    endMs: r.windowStartMs + r.durationSec * 1000,
  }));
  const fullCoverage =
    targetSummary.completedWindows === totalWindows &&
    coversIntervalContiguously(allIntervals, session.sessionStartMs, session.sessionEndMs);

  if (!fullCoverage) {
    return {
      status: "incomplete",
      snapshot: null,
      windowSec,
      completedWindows: targetSummary.completedWindows,
      totalWindows,
      pendingWindows: targetSummary.pendingWindows,
      failedWindows: targetSummary.failedWindows,
      records,
      pendingTasks,
      targetSummary,
    };
  }

  const mergedPasses = dedupeAndMergePasses(completedRecords.flatMap((r) => r.passes ?? []));
  const oldestRetrievedAt = Math.min(
    ...completedRecords.map((r) => r.retrievedAt ?? r.updatedAt),
  );
  // Target snapshot freshness is bounded by the earliest expiry of its constituent windows.
  const earliestExpiresAt = Math.min(...completedRecords.map((r) => r.expiresAt));
  const totalSamples = completedRecords.reduce((sum, r) => sum + (r.sampleCount ?? 0), 0);
  const uniqueSats = new Set(mergedPasses.map((p) => `${p.noradId ?? "x"}|${p.name}`)).size;
  const apiVersion = completedRecords.find((r) => r.apiVersion)?.apiVersion ?? null;
  const providerSource = completedRecords.find((r) => r.providerSource)?.providerSource ?? null;

  const writeResult = await saveTargetSnapshotWithResult({
    mode: "live",
    session,
    target,
    passes: mergedPasses,
    totalSatellites: uniqueSats,
    sampleCount: totalSamples,
    retrievedAt: oldestRetrievedAt,
    expiresAt: earliestExpiresAt,
    windowSec,
    apiVersion,
    providerSource,
  });

  if (!writeResult.ok) {
    return {
      status: "write_failed",
      snapshot: null,
      windowSec,
      completedWindows: totalWindows,
      totalWindows,
      pendingWindows: 0,
      failedWindows: 0,
      writeResult,
      records,
      pendingTasks,
      targetSummary,
    };
  }

  const saved = buildTargetSnapshotObject({
    session,
    target,
    passes: mergedPasses,
    totalSatellites: uniqueSats,
    sampleCount: totalSamples,
    retrievedAt: oldestRetrievedAt,
    expiresAt: earliestExpiresAt,
    windowSec,
    apiVersion,
    providerSource,
  });

  return {
    status: "assembled",
    snapshot: saved,
    windowSec,
    completedWindows: totalWindows,
    totalWindows,
    pendingWindows: 0,
    failedWindows: 0,
    writeResult,
    records,
    pendingTasks,
    targetSummary: {
      ...targetSummary,
      completedWindows: totalWindows,
      pendingWindows: 0,
      failedWindows: 0,
      missingWindows: 0,
      resumableTaskCount: 0,
    },
  };
}

/**
 * Reconciles one target's saved windows in `prediction_tasks` into a complete
 * `target_snapshots` entry if and only if EVERY expected window is contiguously covered
 * by fresh, exact-parameter matched, non-synthetic completed live records (zero crossings
 * are valid). Uses the earliest constituent window expiry (`Math.min`) for snapshot freshness.
 */
export async function reconcileTargetSnapshotFromWindows(
  session: ResolvedSession,
  target: Target,
  now = Date.now(),
): Promise<ReconcileTargetResult> {
  const { records: _records, pendingTasks: _pending, targetSummary: _sum, ...result } =
    await collectAndReconcileTarget(session, target, now);
  return result;
}

/**
 * Reconciles all targets in the session by promoting complete window sets from
 * `prediction_tasks` into `target_snapshots`, then returns fresh snapshot and task summaries
 * assembled in a single pass without redundant re-reads.
 */
export async function reconcileSessionSnapshots(
  session: ResolvedSession,
  targets: Target[],
  now = Date.now(),
): Promise<ReconcileSessionResult> {
  const results = await Promise.all(
    targets.map((target) => collectAndReconcileTarget(session, target, now)),
  );

  const assembledTargetIds: string[] = [];
  const writeFailures: ReconcileSessionResult["writeFailures"] = [];
  const passesByTarget: Record<string, SatPass[]> = {};
  const missingTargetIds: string[] = [];
  let oldestRetrievedAt: number | null = null;
  let newestRetrievedAt: number | null = null;
  let expiresAt: number | null = null;
  let apiVersion: string | null = null;
  let providerSource: string | null = null;

  const records: WindowTaskSnapshot[] = [];
  const byWindowKey: Record<string, WindowTaskSnapshot> = {};
  const byTarget: Record<string, TargetTaskSummary> = {};
  const windowSecByTarget: Record<string, number> = {};
  const pendingTasks: WindowTaskSnapshot[] = [];
  let completedWindows = 0;
  let failedWindows = 0;
  let missingWindows = 0;
  let totalExpectedWindows = 0;

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i]!;
    const res = results[i]!;

    if (res.status === "assembled") {
      assembledTargetIds.push(target.id);
    } else if (res.status === "write_failed") {
      writeFailures.push({
        targetId: target.id,
        targetName: target.name,
        error: res.writeResult?.error ?? "Failed to save assembled snapshot to browser storage.",
        ...(res.writeResult?.errorCode ? { errorCode: res.writeResult.errorCode } : {}),
      });
    }

    if (res.snapshot) {
      passesByTarget[target.id] = res.snapshot.passes;
      oldestRetrievedAt =
        oldestRetrievedAt === null
          ? res.snapshot.retrievedAt
          : Math.min(oldestRetrievedAt, res.snapshot.retrievedAt);
      newestRetrievedAt =
        newestRetrievedAt === null
          ? res.snapshot.retrievedAt
          : Math.max(newestRetrievedAt, res.snapshot.retrievedAt);
      expiresAt =
        expiresAt === null ? res.snapshot.expiresAt : Math.min(expiresAt, res.snapshot.expiresAt);
      if (!apiVersion && res.snapshot.apiVersion) apiVersion = res.snapshot.apiVersion;
      if (!providerSource && res.snapshot.providerSource) {
        providerSource = res.snapshot.providerSource;
      }
    } else {
      missingTargetIds.push(target.id);
    }

    windowSecByTarget[target.id] = res.windowSec;
    byTarget[target.id] = res.targetSummary;
    totalExpectedWindows += res.targetSummary.totalWindows;
    completedWindows += res.targetSummary.completedWindows;
    failedWindows += res.targetSummary.failedWindows;
    missingWindows += res.targetSummary.missingWindows;
    for (const entry of res.records) {
      records.push(entry);
      byWindowKey[entry.key] = entry;
    }
    pendingTasks.push(...res.pendingTasks);
  }

  const health = getStorageHealth();
  const matchedTargets = targets.length - missingTargetIds.length;
  const snapshotSummary: SessionSnapshotSummary = {
    matchedTargets,
    totalTargets: targets.length,
    complete: targets.length > 0 && missingTargetIds.length === 0,
    oldestRetrievedAt,
    newestRetrievedAt,
    expiresAt,
    apiVersion,
    providerSource,
    passesByTarget,
    missingTargetIds,
    storageErrorCode: health.errorCode,
    storageError: health.error,
    upgradeBlocked: health.upgradeBlocked,
  };

  const taskSummary: SessionTaskSummary = {
    records,
    byWindowKey,
    byTarget,
    windowSecByTarget,
    completedWindows,
    pendingTasks,
    failedWindows,
    missingWindows,
    totalExpectedWindows,
    storageErrorCode: health.errorCode,
    storageError: health.error,
    upgradeBlocked: health.upgradeBlocked,
  };

  return {
    snapshotSummary,
    taskSummary,
    assembledTargetIds,
    writeFailures,
    storageHealth: health,
  };
}

/** Deletes a single persisted window task record (e.g., when a task expires or splits). */
export async function deleteWindowTaskState(
  session: ResolvedSession,
  target: Pick<Target, "ra" | "dec">,
  windowStartMs: number,
  durationSec: number,
  windowSec: number = WINDOW_SEC,
): Promise<void> {
  const key = buildWindowTaskCacheKey(session, target, windowStartMs, durationSec, windowSec);
  await idbDeleteStore(TASK_STORE_NAME, memoryTaskFallback, key);
}

/** Clears cached snapshots for the given exact session and targets across supported schemes. */
export async function clearTargetSnapshots(
  session: ResolvedSession,
  targets: Pick<Target, "ra" | "dec">[],
): Promise<void> {
  for (const t of targets) {
    for (const scheme of SUPPORTED_WINDOW_SECS) {
      await idbDelete(buildTargetCacheKey(session, t, scheme));
    }
  }
}

/** Closes any cached IDB connection and resets in-memory fallback caches and health state (for tests). */
export function _clearMemorySnapshotCacheForTests(): void {
  if (cachedDb) {
    try {
      cachedDb.close();
    } catch {
      // Ignore close errors in tests.
    }
    cachedDb = null;
  }
  openingDbPromise = null;
  memoryFallback.clear();
  memoryTaskFallback.clear();
  lastStorageHealth = {
    errorCode: null,
    error: null,
    upgradeBlocked: false,
  };
}
