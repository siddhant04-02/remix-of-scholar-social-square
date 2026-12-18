import { WINDOW_SEC } from "./predict";
import type { Mode, ResolvedSession, SatPass, Target } from "./types";

/** Freshness window for cached genuine SatChecker prediction snapshots (30 minutes). */
export const SNAPSHOT_TTL_MS = 30 * 60_000;

const DB_NAME = "orbitguard-satchecker-cache";
const DB_VERSION = 1;
const STORE_NAME = "target_snapshots";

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
}

const norm = (n: number) => Number(n.toFixed(6));

/**
 * Exact parameter key covering every query field that changes SatChecker FOV results.
 */
export function buildSessionCacheKey(session: ResolvedSession): string {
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
    windowSec: WINDOW_SEC,
  });
}

export function buildTargetCacheKey(session: ResolvedSession, target: Pick<Target, "ra" | "dec">): string {
  return JSON.stringify({
    session: buildSessionCacheKey(session),
    ra: norm(target.ra),
    dec: norm(target.dec),
  });
}

/** Optional in-memory fallback when IndexedDB is unavailable (e.g., SSR or restricted browser context). */
const memoryFallback = new Map<string, TargetSnapshot>();

function hasIndexedDb(): boolean {
  return typeof indexedDB !== "undefined" && indexedDB !== null;
}

function openDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "key" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbGet(key: string): Promise<TargetSnapshot | null> {
  return openDb().then((db) => {
    if (!db) return memoryFallback.get(key) ?? null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readonly");
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(key);
        req.onsuccess = () => resolve((req.result as TargetSnapshot | undefined) ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  });
}

function idbPut(snapshot: TargetSnapshot): Promise<void> {
  memoryFallback.set(snapshot.key, snapshot);
  return openDb().then((db) => {
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        store.put(snapshot);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  });
}

function idbDelete(key: string): Promise<void> {
  memoryFallback.delete(key);
  return openDb().then((db) => {
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        store.delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  });
}

function collectEpochs(passes: SatPass[]): string[] {
  return [...new Set(passes.map((p) => p.epoch).filter((e): e is string => Boolean(e)))];
}

function isSyntheticPass(p: SatPass): boolean {
  return (
    /^DEMO-SAT-/i.test(p.name) ||
    (p.source !== null && /synthetic|demo/i.test(p.source))
  );
}

/**
 * Persists a successfully parsed, genuine SatChecker dataset for one target.
 * Explicitly rejects Demo Mode data or synthetic passes.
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
}): Promise<boolean> {
  if (args.mode !== "live") {
    return false;
  }
  if (args.passes.some(isSyntheticPass)) {
    return false;
  }
  const key = buildTargetCacheKey(args.session, args.target);
  const ttl = args.ttlMs ?? SNAPSHOT_TTL_MS;
  const snapshot: TargetSnapshot = {
    key,
    mode: "live",
    sessionKey: buildSessionCacheKey(args.session),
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
      windowSec: WINDOW_SEC,
    },
    passes: args.passes,
    totalSatellites: args.totalSatellites,
    sampleCount: args.sampleCount,
    retrievedAt: args.retrievedAt,
    expiresAt: args.retrievedAt + ttl,
    apiVersion: args.apiVersion ?? null,
    providerSource: args.providerSource ?? null,
    epochs: collectEpochs(args.passes),
  };
  await idbPut(snapshot);
  return true;
}

/**
 * Returns a fresh, exact-match cached snapshot for one target, or null if absent/expired/invalid.
 */
export async function getTargetSnapshot(
  session: ResolvedSession,
  target: Pick<Target, "ra" | "dec">,
  now = Date.now(),
): Promise<TargetSnapshot | null> {
  const key = buildTargetCacheKey(session, target);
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

  for (const t of targets) {
    const snap = await getTargetSnapshot(session, t, now);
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
  };
}

/** Clears cached snapshots for the given exact session and targets. */
export async function clearTargetSnapshots(
  session: ResolvedSession,
  targets: Pick<Target, "ra" | "dec">[],
): Promise<void> {
  for (const t of targets) {
    await idbDelete(buildTargetCacheKey(session, t));
  }
}

/** Clears the in-memory fallback (primarily for tests). */
export function _clearMemorySnapshotCacheForTests(): void {
  memoryFallback.clear();
}
