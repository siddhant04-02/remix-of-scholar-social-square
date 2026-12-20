import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  _clearMemorySnapshotCacheForTests,
  dedupeAndMergePasses,
  getExpectedSessionWindows,
  getSessionSnapshots,
  getSessionTaskStates,
  getStorageHealth,
  getTargetSnapshot,
  reconcileSessionSnapshots,
  saveTargetSnapshotWithResult,
  saveWindowTaskState,
  saveWindowTaskStateWithResult,
  SNAPSHOT_TTL_MS,
  type ReconcileSessionResult,
} from "@/lib/orbitguard/cache";
import { generateDemoPasses } from "@/lib/orbitguard/demo";
import { fetchLivePredictions, type LiveFetchOutcome, type PredictApi } from "@/lib/orbitguard/predict";
import { classifyRefreshOutcome, getGenerateButtonState } from "@/lib/orbitguard/snapshot-status";
import type { ResolvedSession, SatPass, Target } from "@/lib/orbitguard/types";

const T0 = Date.UTC(2026, 11, 9, 13, 0);
const MIN = 60_000;

const session: ResolvedSession = {
  observatoryName: "Hanle",
  telescopeName: "Test 0.5m",
  latitude: 32.7794,
  longitude: 78.9642,
  elevation: 4500,
  timezone: "Asia/Kolkata",
  date: "2026-12-09",
  sessionStartMs: T0,
  sessionEndMs: T0 + 2 * 60 * MIN, // 4 windows of 30 minutes
  minAltitude: 30,
  fovRadius: 1,
  bufferMin: 0,
  dataSource: "celestrak",
};

const target: Target = {
  id: "m31",
  name: "Andromeda Galaxy",
  ra: 10.6847,
  dec: 41.2688,
  durationMin: 20,
  priority: "Critical",
};

const makePass = (overrides: Partial<SatPass> = {}): SatPass => ({
  noradId: 42200,
  name: "COSMOS 1275 DEB",
  startMs: T0 + 10 * MIN,
  endMs: T0 + 10 * MIN + 8_000,
  sampleCount: 9,
  closestMs: T0 + 10 * MIN + 4_000,
  ra: 10.96,
  dec: 39.07,
  altitude: 75.9,
  azimuth: 58.3,
  rangeKm: 837,
  angle: 0.8,
  epoch: "2026-12-08 08:08:29 UTC",
  source: "celestrak",
  illuminated: true,
  ...overrides,
});

function createFakeIndexedDb(options: {
  blockOpen?: boolean;
  failWriteMessage?: string;
  abortWrite?: boolean;
  onVersionChangeClose?: () => void;
}) {
  const stores = new Map<string, Map<string, unknown>>([
    ["target_snapshots", new Map()],
    ["prediction_tasks", new Map()],
  ]);
  const createdDbs: Array<{ onversionchange: (() => void) | null; close: () => void }> = [];

  const mockIndexedDb = {
    open: vi.fn(() => {
      const req: {
        result: unknown;
        error: Error | null;
        onupgradeneeded: (() => void) | null;
        onsuccess: (() => void) | null;
        onerror: (() => void) | null;
        onblocked: (() => void) | null;
      } = {
        result: null,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
      };

      queueMicrotask(() => {
        if (options.blockOpen) {
          req.onblocked?.();
          return;
        }
        const db = {
          objectStoreNames: {
            contains: (name: string) => stores.has(name),
          },
          createObjectStore: (name: string) => {
            if (!stores.has(name)) stores.set(name, new Map());
          },
          onversionchange: null as (() => void) | null,
          onclose: null as (() => void) | null,
          close: vi.fn(() => {
            options.onVersionChangeClose?.();
          }),
          transaction: (storeName: string, _mode: string) => {
            const tx: {
              error: Error | null;
              oncomplete: (() => void) | null;
              onerror: (() => void) | null;
              onabort: (() => void) | null;
              objectStore: (name: string) => unknown;
            } = {
              error: null,
              oncomplete: null,
              onerror: null,
              onabort: null,
              objectStore: () => ({
                get: (key: string) => {
                  const getReq: {
                    result: unknown;
                    error: Error | null;
                    onsuccess: (() => void) | null;
                    onerror: (() => void) | null;
                  } = { result: undefined, error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    getReq.result = stores.get(storeName)?.get(key);
                    getReq.onsuccess?.();
                    tx.oncomplete?.();
                  });
                  return getReq;
                },
                put: (value: { key: string }) => {
                  const putReq: { error: Error | null; onerror: (() => void) | null } = {
                    error: null,
                    onerror: null,
                  };
                  queueMicrotask(() => {
                    if (options.failWriteMessage) {
                      const err = new Error(options.failWriteMessage);
                      putReq.error = err;
                      tx.error = err;
                      putReq.onerror?.();
                      tx.onerror?.();
                      return;
                    }
                    if (options.abortWrite) {
                      tx.error = new Error("Transaction aborted");
                      tx.onabort?.();
                      return;
                    }
                    stores.get(storeName)?.set(value.key, value);
                    tx.oncomplete?.();
                  });
                  return putReq;
                },
                delete: (key: string) => {
                  queueMicrotask(() => {
                    stores.get(storeName)?.delete(key);
                    tx.oncomplete?.();
                  });
                },
              }),
            };
            return tx;
          },
        };
        createdDbs.push(db);
        req.result = db;
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });

      return req;
    }),
  };

  return { mockIndexedDb, createdDbs, stores };
}

beforeEach(() => {
  _clearMemorySnapshotCacheForTests();
});

afterEach(() => {
  _clearMemorySnapshotCacheForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("window-to-snapshot reconciliation", () => {
  it("1. assembles all completed windows into one target_snapshot and deduplicates/merges boundary passes", async () => {
    const windows = getExpectedSessionWindows(session);
    expect(windows).toHaveLength(2);

    // Exact duplicate pass appearing in both window 0 and 1, plus a boundary-split crossing between 1 and 2.
    const dupPass = makePass({ startMs: T0 + 29 * MIN + 50_000, endMs: T0 + 29 * MIN + 58_000, sampleCount: 5 });
    const splitA = makePass({
      noradId: 55555,
      name: "STARLINK-9001",
      startMs: T0 + 59 * MIN + 50_000,
      endMs: T0 + 60 * MIN - 1_000,
      closestMs: T0 + 59 * MIN + 58_000,
      sampleCount: 4,
      angle: 0.4,
    });
    const splitB = makePass({
      noradId: 55555,
      name: "STARLINK-9001",
      startMs: T0 + 60 * MIN + 1_000,
      endMs: T0 + 60 * MIN + 10_000,
      closestMs: T0 + 60 * MIN + 3_000,
      sampleCount: 6,
      angle: 0.2,
    });

    const passesPerWindow: SatPass[][] = [[dupPass, splitA], [dupPass, splitB]];
    for (let i = 0; i < windows.length; i++) {
      await saveWindowTaskState({
        mode: "live",
        session,
        target,
        windowStartMs: windows[i]!.windowStartMs,
        durationSec: windows[i]!.durationSec,
        taskId: `task-${i}`,
        status: "completed",
        upstreamStatus: "SUCCESS",
        passes: passesPerWindow[i]!,
        totalSatellites: passesPerWindow[i]!.length,
        sampleCount: passesPerWindow[i]!.reduce((s, p) => s + p.sampleCount, 0),
        retrievedAt: T0 + i * 1_000,
        apiVersion: "1.9.1",
        providerSource: "IAU CPS SatChecker",
      });
    }

    // Confirm duplicate & boundary-split logic directly.
    const mergedDirect = dedupeAndMergePasses([dupPass, dupPass, splitA, splitB]);
    expect(mergedDirect).toHaveLength(2);
    expect(mergedDirect[0]?.sampleCount).toBe(5);
    expect(mergedDirect[1]?.sampleCount).toBe(10);

    const reconciled = await reconcileSessionSnapshots(session, [target], T0 + 5_000);
    expect(reconciled.assembledTargetIds).toEqual([target.id]);
    expect(reconciled.writeFailures).toHaveLength(0);
    expect(reconciled.snapshotSummary.complete).toBe(true);
    expect(reconciled.snapshotSummary.passesByTarget[target.id]).toHaveLength(2);
    // Oldest constituent window governs snapshot TTL conservatively.
    expect(reconciled.snapshotSummary.oldestRetrievedAt).toBe(T0);
    expect(reconciled.snapshotSummary.expiresAt).toBe(T0 + SNAPSHOT_TTL_MS);
  });

  it("2. treats completed windows with zero satellite crossings as complete, never failed or missing", async () => {
    const windows = getExpectedSessionWindows(session);
    for (let i = 0; i < windows.length; i++) {
      await saveWindowTaskState({
        mode: "live",
        session,
        target,
        windowStartMs: windows[i]!.windowStartMs,
        durationSec: windows[i]!.durationSec,
        taskId: `zero-task-${i}`,
        status: "completed",
        passes: [],
        totalSatellites: 0,
        sampleCount: 0,
        retrievedAt: T0,
      });
    }

    const reconciled = await reconcileSessionSnapshots(session, [target], T0 + 1_000);
    expect(reconciled.assembledTargetIds).toEqual([target.id]);
    expect(reconciled.snapshotSummary.complete).toBe(true);
    expect(reconciled.snapshotSummary.passesByTarget[target.id]).toEqual([]);
    expect(reconciled.taskSummary.completedWindows).toBe(2);
    expect(reconciled.taskSummary.failedWindows).toBe(0);
    expect(reconciled.taskSummary.missingWindows).toBe(0);
  });

  it("3. preserves 7 of 8 completed windows and assembles the target_snapshot once the 8th completes", async () => {
    const eightWindowSession: ResolvedSession = {
      ...session,
      sessionEndMs: T0 + 8 * 30 * MIN,
    };
    const windows = getExpectedSessionWindows(eightWindowSession, 1800);
    expect(windows).toHaveLength(8);

    for (let i = 0; i < 7; i++) {
      await saveWindowTaskState({
        mode: "live",
        session: eightWindowSession,
        target,
        windowStartMs: windows[i]!.windowStartMs,
        durationSec: windows[i]!.durationSec,
        windowSec: 1800,
        taskId: `win-${i}`,
        status: "completed",
        passes: [makePass({ noradId: 40000 + i, startMs: windows[i]!.windowStartMs + 60_000, endMs: windows[i]!.windowStartMs + 68_000 })],
        totalSatellites: 1,
        sampleCount: 9,
        retrievedAt: T0,
      });
    }
    await saveWindowTaskState({
      mode: "live",
      session: eightWindowSession,
      target,
      windowStartMs: windows[7]!.windowStartMs,
      durationSec: windows[7]!.durationSec,
      windowSec: 1800,
      taskId: "win-7",
      status: "pending",
      upstreamStatus: "PENDING",
      submittedAt: T0,
    });

    const before = await reconcileSessionSnapshots(eightWindowSession, [target], T0 + 1_000);
    expect(before.snapshotSummary.complete).toBe(false);
    expect(before.snapshotSummary.matchedTargets).toBe(0);
    expect(before.taskSummary.completedWindows).toBe(7);
    expect(before.taskSummary.pendingTasks).toHaveLength(1);

    // 8th window finishes on resume.
    await saveWindowTaskState({
      mode: "live",
      session: eightWindowSession,
      target,
      windowStartMs: windows[7]!.windowStartMs,
      durationSec: windows[7]!.durationSec,
      windowSec: 1800,
      taskId: "win-7",
      status: "completed",
      passes: [makePass({ noradId: 40007, startMs: windows[7]!.windowStartMs + 60_000, endMs: windows[7]!.windowStartMs + 68_000 })],
      totalSatellites: 1,
      sampleCount: 9,
      retrievedAt: T0 + 2_000,
    });

    const after = await reconcileSessionSnapshots(eightWindowSession, [target], T0 + 3_000);
    expect(after.assembledTargetIds).toEqual([target.id]);
    expect(after.snapshotSummary.complete).toBe(true);
    expect(after.snapshotSummary.passesByTarget[target.id]).toHaveLength(8);
  });

  it("4. reconciles a late-arriving window completion after cancellation without restoring running state", async () => {
    vi.useFakeTimers();
    const shortSession: ResolvedSession = { ...session, sessionEndMs: T0 + 30 * MIN };
    const controller = new AbortController();

    const submit = vi.fn<PredictApi["submit"]>().mockResolvedValue({ ok: true, taskId: "late-task-0001" });
    const status = vi.fn<PredictApi["status"]>().mockImplementation(async () => {
      controller.abort();
      return {
        state: "success",
        passes: [makePass()],
        totalSatellites: 1,
        sampleCount: 9,
        retrievedAt: Date.now(),
      };
    });

    const promise = fetchLivePredictions(
      shortSession,
      [target],
      { submit, status },
      () => {},
      controller.signal,
      {
        initialPollMs: 10,
        onTaskUpdate: (u) => saveWindowTaskStateWithResult({ mode: "live", session: shortSession, ...u }),
      },
    );
    await vi.runAllTimersAsync();
    const outcome = await promise;

    // Cancelled run stayed cancelled.
    expect(outcome.cancelled).toBe(true);
    expect(outcome.completedTargetIds).toEqual([]);

    // Subsequent reconciliation recognizes the persisted late completion and promotes it.
    const reconciled = await reconcileSessionSnapshots(shortSession, [target], Date.now());
    expect(reconciled.assembledTargetIds).toEqual([target.id]);
    expect(reconciled.snapshotSummary.complete).toBe(true);
    expect(await getTargetSnapshot(shortSession, target, Date.now())).not.toBeNull();
  });

  it("5. ignores stale async snapshot reads when guarded by a request-sequence counter", async () => {
    let seq = 0;
    let applied: { complete: boolean; version: string } | null = null;

    const runRead = async (delayMs: number, complete: boolean, version: string) => {
      const id = ++seq;
      await new Promise((r) => setTimeout(r, delayMs));
      if (seq !== id) return;
      applied = { complete, version };
    };

    const olderStale = runRead(40, false, "old");
    const newerFresh = runRead(5, true, "new");
    await Promise.all([olderStale, newerFresh]);

    expect(applied).toEqual({ complete: true, version: "new" });
  });

  it("6. surfaces IndexedDB transaction write errors instead of silently claiming success", async () => {
    const { mockIndexedDb } = createFakeIndexedDb({ failWriteMessage: "QuotaExceededError" });
    vi.stubGlobal("indexedDB", mockIndexedDb);

    const writeRes = await saveTargetSnapshotWithResult({
      mode: "live",
      session,
      target,
      passes: [makePass()],
      totalSatellites: 1,
      sampleCount: 9,
      retrievedAt: T0,
    });
    expect(writeRes.ok).toBe(false);
    expect(writeRes.persisted).toBe(false);
    expect(writeRes.errorCode).toBe("transaction");
    expect(writeRes.error).toMatch(/QuotaExceededError/);

    const health = getStorageHealth();
    expect(health.errorCode).toBe("transaction");

    // Failed write must NOT appear as cached.
    expect(await getTargetSnapshot(session, target, T0 + 1_000)).toBeNull();
  });

  it("7. surfaces blocked IndexedDB upgrades and closes older connections on versionchange", async () => {
    const closedSpy = vi.fn();
    const { mockIndexedDb, createdDbs } = createFakeIndexedDb({ onVersionChangeClose: closedSpy });
    vi.stubGlobal("indexedDB", mockIndexedDb);

    const okRes = await saveTargetSnapshotWithResult({
      mode: "live",
      session,
      target,
      passes: [makePass()],
      totalSatellites: 1,
      sampleCount: 9,
      retrievedAt: T0,
    });
    expect(okRes).toEqual({ ok: true, persisted: true });
    expect(createdDbs).toHaveLength(1);

    // Trigger versionchange on older connection -> must call db.close().
    createdDbs[0]!.onversionchange?.();
    expect(closedSpy).toHaveBeenCalledTimes(1);

    // Now simulate upgrade blocked by another open tab.
    _clearMemorySnapshotCacheForTests();
    const blocked = createFakeIndexedDb({ blockOpen: true });
    vi.stubGlobal("indexedDB", blocked.mockIndexedDb);

    const blockedRes = await saveTargetSnapshotWithResult({
      mode: "live",
      session,
      target,
      passes: [makePass()],
      totalSatellites: 1,
      sampleCount: 9,
      retrievedAt: T0,
    });
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.persisted).toBe(false);
    expect(blockedRes.errorCode).toBe("blocked");
    expect(getStorageHealth().upgradeBlocked).toBe(true);
  });

  it("8. strictly prevents synthetic or demo passes from entering live snapshots via save or reconciliation", async () => {
    const synthetic = generateDemoPasses(target, session);
    const directRes = await saveTargetSnapshotWithResult({
      mode: "live",
      session,
      target,
      passes: synthetic,
      totalSatellites: synthetic.length,
      sampleCount: synthetic.length,
      retrievedAt: T0,
    });
    expect(directRes.ok).toBe(false);
    expect(directRes.errorCode).toBe("rejected");

    const windows = getExpectedSessionWindows(session);
    for (let i = 0; i < windows.length; i++) {
      const saved = await saveWindowTaskState({
        mode: "live",
        session,
        target,
        windowStartMs: windows[i]!.windowStartMs,
        durationSec: windows[i]!.durationSec,
        taskId: `syn-${i}`,
        status: "completed",
        passes: i === 0 ? synthetic : [],
        retrievedAt: T0,
      });
      if (i === 0) expect(saved).toBe(false);
    }

    const reconciled = await reconcileSessionSnapshots(session, [target], T0 + 1_000);
    expect(reconciled.snapshotSummary.complete).toBe(false);
    expect(reconciled.assembledTargetIds).toEqual([]);
  });

  it("9. allows Generate Night Plan to retrieve missing snapshots and explains prerequisites", async () => {
    const emptySnap = await getSessionSnapshots(session, [target], T0);
    const emptyTasks = await getSessionTaskStates(session, [target], T0);

    // No snapshot
    const sNone = getGenerateButtonState({
      mode: "live",
      hydrated: true,
      running: false,
      hasValidSession: true,
      targetCount: 1,
      snapshotSummary: emptySnap,
      taskSummary: emptyTasks,
      storageIssue: null,
    });
    expect(sNone.disabled).toBe(false);
    expect(sNone.reason).toMatch(/Generate Night Plan will retrieve genuine satellite data/);

    // Pending windows
    const sPending = getGenerateButtonState({
      mode: "live",
      hydrated: true,
      running: false,
      hasValidSession: true,
      targetCount: 1,
      snapshotSummary: emptySnap,
      taskSummary: { ...emptyTasks, completedWindows: 2, pendingTasks: [{ key: "k" } as never], totalExpectedWindows: 4 },
      storageIssue: null,
    });
    expect(sPending.disabled).toBe(false);
    expect(sPending.reason).toMatch(/1 window still pending \(2\/4 completed\)/);

    // Failed windows
    const sFailed = getGenerateButtonState({
      mode: "live",
      hydrated: true,
      running: false,
      hasValidSession: true,
      targetCount: 1,
      snapshotSummary: emptySnap,
      taskSummary: { ...emptyTasks, failedWindows: 1, totalExpectedWindows: 4 },
      storageIssue: null,
    });
    expect(sFailed.disabled).toBe(false);
    expect(sFailed.reason).toMatch(/1 window failed or expired/);

    // Blocked DB upgrade
    const sBlocked = getGenerateButtonState({
      mode: "live",
      hydrated: true,
      running: false,
      hasValidSession: true,
      targetCount: 1,
      snapshotSummary: emptySnap,
      taskSummary: emptyTasks,
      storageIssue: { errorCode: "blocked", error: "blocked", upgradeBlocked: true },
    });
    expect(sBlocked.disabled).toBe(false);
    expect(sBlocked.isError).toBe(true);
    expect(sBlocked.reason).toMatch(/close other open OrbitGuard tabs/i);

    // Storage write error
    const sTxErr = getGenerateButtonState({
      mode: "live",
      hydrated: true,
      running: false,
      hasValidSession: true,
      targetCount: 1,
      snapshotSummary: emptySnap,
      taskSummary: emptyTasks,
      storageIssue: { errorCode: "transaction", error: "Quota exceeded", upgradeBlocked: false },
    });
    expect(sTxErr.disabled).toBe(false);
    expect(sTxErr.isError).toBe(true);
    expect(sTxErr.reason).toBe("Quota exceeded");

    // Complete snapshot -> enabled!
    const sReady = getGenerateButtonState({
      mode: "live",
      hydrated: true,
      running: false,
      hasValidSession: true,
      targetCount: 1,
      snapshotSummary: { ...emptySnap, matchedTargets: 1, complete: true },
      taskSummary: emptyTasks,
      storageIssue: null,
    });
    expect(sReady.disabled).toBe(false);
    expect(sReady.reason).toBeNull();
    for (const mode of ["live", "demo"] as const) {
      const args = { mode, hydrated: true, running: false, hasValidSession: false,
        targetCount: 0, snapshotSummary: null, taskSummary: null, storageIssue: null };
      expect(getGenerateButtonState(args).disabled).toBe(false);
      expect(getGenerateButtonState({ ...args, running: true }).disabled).toBe(true);
      expect(getGenerateButtonState({ ...args, hydrated: false }).disabled).toBe(true);
    }

  });

  it("10. classifies success, partial-success, memory-only, and write-failure notifications accurately", async () => {
    const emptySnap = await getSessionSnapshots(session, [target], T0);
    const emptyTasks = await getSessionTaskStates(session, [target], T0);
    const baseOutcome: LiveFetchOutcome = {
      passesByTarget: {},
      partialPassesByTarget: {},
      metaByTarget: {},
      completedTargetIds: [target.id],
      failedTargets: [],
      tasks: [],
      completedWindows: 4,
      totalWindows: 4,
      resumableTaskCount: 0,
      timedOut: false,
      cancelled: false,
      elapsedMs: 12_300,
      retrievedAt: T0,
      apiVersion: "1.9.1",
      providerSource: "IAU CPS SatChecker",
      stats: {
        totalJobs: 4,
        completedJobs: 4,
        failedJobs: 0,
        resumedJobs: 0,
        splitJobs: 0,
        maxActiveRequests: 4,
        maxNewInFlight: 4,
        maxConcurrentPerTaskId: 1,
      },
      metrics: {
        tasks: [],
        summary: {
          avgSubmitMs: null,
          avgTimeToFirstStatusMs: null,
          avgTimeToSuccessMs: null,
          totalPolls: 0,
          totalParseMs: 0,
          totalIdbWriteMs: 0,
          totalPayloadBytes: 0,
        },
      },
    };
    const baseReconciled: ReconcileSessionResult = {
      snapshotSummary: { ...emptySnap, matchedTargets: 1, totalTargets: 1, complete: true },
      taskSummary: { ...emptyTasks, completedWindows: 4, totalExpectedWindows: 4 },
      assembledTargetIds: [],
      writeFailures: [],
      storageHealth: { errorCode: null, error: null, upgradeBlocked: false },
    };

    // True persisted success
    expect(
      classifyRefreshOutcome({
        targetCount: 1,
        outcome: baseOutcome,
        reconciled: baseReconciled,
        snapshotWriteFailures: [],
        taskWriteErrors: [],
        hadNonPersistentWrite: false,
      }).kind,
    ).toBe("success");

    // Failed snapshot write must NEVER show success
    expect(
      classifyRefreshOutcome({
        targetCount: 1,
        outcome: baseOutcome,
        reconciled: { ...baseReconciled, snapshotSummary: { ...emptySnap, complete: false } },
        snapshotWriteFailures: [
          { targetName: target.name, result: { ok: false, persisted: false, errorCode: "transaction", error: "Quota exceeded" } },
        ],
        taskWriteErrors: [],
        hadNonPersistentWrite: false,
      }),
    ).toMatchObject({ kind: "write_error", message: expect.stringMatching(/Quota exceeded/) });

    // Memory-only fallback must NOT show durable success
    expect(
      classifyRefreshOutcome({
        targetCount: 1,
        outcome: baseOutcome,
        reconciled: baseReconciled,
        snapshotWriteFailures: [],
        taskWriteErrors: [],
        hadNonPersistentWrite: true,
      }).kind,
    ).toBe("memory_only");

    // Incomplete snapshot even with zero failedTargets must NOT show success
    expect(
      classifyRefreshOutcome({
        targetCount: 1,
        outcome: baseOutcome,
        reconciled: { ...baseReconciled, snapshotSummary: { ...emptySnap, complete: false, matchedTargets: 0 } },
        snapshotWriteFailures: [],
        taskWriteErrors: [],
        hadNonPersistentWrite: false,
      }).kind,
    ).toBe("incomplete");

    // Partial failure
    expect(
      classifyRefreshOutcome({
        targetCount: 2,
        outcome: {
          ...baseOutcome,
          failedTargets: [
            {
              targetId: "t2",
              targetName: "Orion",
              error: "Upstream failure",
              timedOut: false,
              errorKind: "upstream",
              completedWindows: 2,
              totalWindows: 4,
              pendingTaskIds: [],
            },
          ],
        },
        reconciled: { ...baseReconciled, snapshotSummary: { ...emptySnap, matchedTargets: 1, totalTargets: 2, complete: false } },
        snapshotWriteFailures: [],
        taskWriteErrors: [],
        hadNonPersistentWrite: false,
      }),
    ).toMatchObject({ kind: "partial_failure", toastMessage: "Partial refresh: 1 of 2 targets complete" });
  });
});
