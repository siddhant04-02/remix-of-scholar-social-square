import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  _clearMemorySnapshotCacheForTests,
  coversIntervalContiguously,
  getExpectedSessionWindows,
  getSessionSnapshots,
  getSessionTaskStates,
  getTargetSnapshot,
  PENDING_TASK_TTL_MS,
  reconcileSessionSnapshots,
  saveTargetSnapshot,
  saveWindowTaskState,
  SNAPSHOT_TTL_MS,
} from "@/lib/orbitguard/cache";
import { mergePasses } from "@/lib/orbitguard/passes";
import {
  fetchLivePredictions,
  LEGACY_WINDOW_SEC,
  MAX_IN_FLIGHT_TASKS,
  WINDOW_SEC,
  type PredictApi,
} from "@/lib/orbitguard/predict";
import {
  classifyRefreshOutcome,
  formatTargetWindowCount,
  selectTargetsForRefresh,
} from "@/lib/orbitguard/snapshot-status";
import { fetchFovTask, submitFovTask } from "@/lib/satchecker.server";
import type { ResolvedSession, SatPass, Target } from "@/lib/orbitguard/types";

const T0 = Date.UTC(2026, 11, 9, 13, 0);
const MIN = 60_000;

const fourHourSession: ResolvedSession = {
  observatoryName: "Hanle",
  telescopeName: "Test 0.5m",
  latitude: 32.7794,
  longitude: 78.9642,
  elevation: 4500,
  timezone: "Asia/Kolkata",
  date: "2026-12-09",
  sessionStartMs: T0,
  sessionEndMs: T0 + 4 * 60 * MIN,
  minAltitude: 30,
  fovRadius: 2,
  bufferMin: 0,
  dataSource: "celestrak",
};

const fourTargets: Target[] = [
  { id: "m", name: "Mercury", ra: 10, dec: 10, durationMin: 20, priority: "Critical" },
  { id: "a", name: "Andromeda Galaxy", ra: 20, dec: 20, durationMin: 20, priority: "High" },
  { id: "o", name: "Orion Nebula", ra: 30, dec: 30, durationMin: 20, priority: "High" },
  { id: "p", name: "Pleiades", ra: 40, dec: 40, durationMin: 20, priority: "Flexible" },
];

const makePass = (noradId: number, startMs: number): SatPass => ({
  noradId,
  name: `SAT-${noradId}`,
  startMs,
  endMs: startMs + 8_000,
  sampleCount: 9,
  closestMs: startMs + 4_000,
  ra: 10,
  dec: 10,
  altitude: 70,
  azimuth: 180,
  rangeKm: 700,
  angle: 0.4,
  epoch: "2026-12-08 08:08:29 UTC",
  source: "celestrak",
  illuminated: true,
});

beforeEach(() => {
  _clearMemorySnapshotCacheForTests();
  vi.useFakeTimers();
});

afterEach(() => {
  _clearMemorySnapshotCacheForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("OrbitGuard performance & compatibility guarantees", () => {
  it("1. schedules windows in fair round-robin order across 4 targets", async () => {
    const submitOrder: string[] = [];
    const submit = vi.fn<PredictApi["submit"]>().mockImplementation(async ({ data }) => {
      const target = fourTargets.find((t) => t.ra === data.ra)!;
      const wIdx = Math.round(
        (data.startTimeJd - (fourHourSession.sessionStartMs / 86_400_000 + 2_440_587.5)) /
          (WINDOW_SEC / 86_400),
      );
      submitOrder.push(`${target.id}${wIdx}`);
      return { ok: true, taskId: `rr-${target.id}-${wIdx}` };
    });
    const status = vi.fn<PredictApi["status"]>().mockResolvedValue({
      state: "success",
      passes: [],
      totalSatellites: 0,
      sampleCount: 0,
      retrievedAt: Date.now(),
    });

    const p = fetchLivePredictions(
      fourHourSession,
      fourTargets,
      { submit, status },
      () => {},
      new AbortController().signal,
      { concurrency: 1, maxInFlight: 4, initialPollMs: 10 },
    );
    await vi.runAllTimersAsync();
    const outcome = await p;

    expect(outcome.completedTargetIds).toHaveLength(4);
    expect(submitOrder.slice(0, 4)).toEqual(["m0", "a0", "o0", "p0"]);
    expect(submitOrder.slice(4, 8)).toEqual(["m1", "a1", "o1", "p1"]);
    expect(submitOrder.slice(8, 12)).toEqual(["m2", "a2", "o2", "p2"]);
    expect(submitOrder.slice(12, 16)).toEqual(["m3", "a3", "o3", "p3"]);
  });

  it("2. bounds newly submitted upstream tasks in flight to MAX_IN_FLIGHT_TASKS (4)", async () => {
    expect(MAX_IN_FLIGHT_TASKS).toBe(4);
    const inFlight = new Set<string>();
    let peakInFlight = 0;
    let totalSubmitted = 0;
    const pollCounts = new Map<string, number>();

    const submit = vi.fn<PredictApi["submit"]>().mockImplementation(async ({ data }) => {
      totalSubmitted++;
      const taskId = `bounded-${data.ra}-${totalSubmitted}`;
      inFlight.add(taskId);
      peakInFlight = Math.max(peakInFlight, inFlight.size);
      await new Promise((r) => setTimeout(r, 20));
      return { ok: true, taskId };
    });

    const status = vi.fn<PredictApi["status"]>().mockImplementation(async ({ data }) => {
      const c = (pollCounts.get(data.taskId) ?? 0) + 1;
      pollCounts.set(data.taskId, c);
      if (c < 2) {
        return { state: "pending", upstreamStatus: "PROGRESS", progressPct: 50 };
      }
      inFlight.delete(data.taskId);
      return {
        state: "success",
        passes: [],
        totalSatellites: 0,
        sampleCount: 0,
        retrievedAt: Date.now(),
      };
    });

    const p = fetchLivePredictions(
      fourHourSession,
      fourTargets,
      { submit, status },
      () => {},
      new AbortController().signal,
      { concurrency: 4, maxInFlight: 4, initialPollMs: 50 },
    );
    await vi.runAllTimersAsync();
    const outcome = await p;

    expect(peakInFlight).toBeLessThanOrEqual(4);
    expect(outcome.stats.maxNewInFlight).toBeLessThanOrEqual(4);
    expect(outcome.completedTargetIds).toHaveLength(4);
    expect(outcome.totalWindows).toBe(16);
  });

  it("3. preserves and resumes legacy 1800s pending tasks without deleting or resubmitting them", async () => {
    const mercury = fourTargets[0]!;
    const andromeda = fourTargets[1]!;
    const legacyWindows = getExpectedSessionWindows(fourHourSession, LEGACY_WINDOW_SEC);
    expect(legacyWindows).toHaveLength(8);
    const now = Date.now();

    // Save 3 completed + 5 pending legacy 1800s tasks for Mercury.
    for (let i = 0; i < 8; i++) {
      await saveWindowTaskState({
        mode: "live",
        session: fourHourSession,
        target: mercury,
        windowStartMs: legacyWindows[i]!.windowStartMs,
        durationSec: legacyWindows[i]!.durationSec,
        windowSec: LEGACY_WINDOW_SEC,
        taskId: `legacy-m-${i}`,
        status: i < 3 ? "completed" : "pending",
        upstreamStatus: i < 3 ? "SUCCESS" : "PENDING",
        submittedAt: now - 60_000,
        updatedAt: now - 10_000,
        ...(i < 3
          ? {
              passes: [makePass(50000 + i, legacyWindows[i]!.windowStartMs + 60_000)],
              totalSatellites: 1,
              sampleCount: 9,
              retrievedAt: now - 10_000,
            }
          : {}),
      });
    }

    const summary = await getSessionTaskStates(fourHourSession, [mercury, andromeda], now);
    expect(summary.windowSecByTarget[mercury.id]).toBe(LEGACY_WINDOW_SEC);
    expect(summary.windowSecByTarget[andromeda.id]).toBe(WINDOW_SEC);
    expect(summary.byTarget[mercury.id]?.totalWindows).toBe(8);
    expect(summary.byTarget[andromeda.id]?.totalWindows).toBe(4);
    expect(summary.pendingTasks).toHaveLength(5);
    expect(summary.totalExpectedWindows).toBe(12);

    const submit = vi.fn<PredictApi["submit"]>().mockImplementation(async ({ data }) => ({
      ok: true,
      taskId: `new-3600-${data.ra}-${data.startTimeJd}`,
    }));
    const status = vi.fn<PredictApi["status"]>().mockImplementation(async ({ data }) => ({
      state: "success",
      passes: [makePass(data.taskId.startsWith("legacy-") ? 60001 : 70001, T0 + 10 * MIN)],
      totalSatellites: 1,
      sampleCount: 5,
      retrievedAt: Date.now(),
    }));

    const p = fetchLivePredictions(
      fourHourSession,
      [mercury, andromeda],
      { submit, status },
      () => {},
      new AbortController().signal,
      {
        savedTasks: summary.records,
        windowSecByTarget: summary.windowSecByTarget,
        initialPollMs: 10,
      },
    );
    await vi.runAllTimersAsync();
    const outcome = await p;

    // Mercury MUST have zero new submissions (all 5 pending resumed + 3 completed reused).
    const mercurySubmits = submit.mock.calls.filter(([a]) => a.data.ra === mercury.ra);
    expect(mercurySubmits).toHaveLength(0);
    // Andromeda MUST use new 3600s windows (4 submits).
    const andromedaSubmits = submit.mock.calls.filter(([a]) => a.data.ra === andromeda.ra);
    expect(andromedaSubmits).toHaveLength(4);
    for (const [arg] of andromedaSubmits) {
      expect(arg.data.durationSec).toBe(3600);
    }
    expect(outcome.completedTargetIds.sort()).toEqual(["a", "m"]);
    expect(outcome.stats.resumedJobs).toBe(8);
    expect(outcome.metaByTarget[mercury.id]?.windowSec).toBe(LEGACY_WINDOW_SEC);
    expect(outcome.metaByTarget[andromeda.id]?.windowSec).toBe(WINDOW_SEC);
  });

  it("4. creates 4 windows of 3600s for a new 4-hour session and never treats one 1800s task as covering 3600s", async () => {
    expect(WINDOW_SEC).toBe(3600);
    const windows = getExpectedSessionWindows(fourHourSession);
    expect(windows).toHaveLength(4);
    expect(windows.every((w) => w.durationSec === 3600)).toBe(true);

    // One 1800s interval must NEVER satisfy a 3600s interval.
    expect(
      coversIntervalContiguously([{ startMs: T0, endMs: T0 + 1800_000 }], T0, T0 + 3600_000),
    ).toBe(false);
    // Two contiguous 1800s intervals DO satisfy a 3600s interval.
    expect(
      coversIntervalContiguously(
        [
          { startMs: T0, endMs: T0 + 1800_000 },
          { startMs: T0 + 1800_000, endMs: T0 + 3600_000 },
        ],
        T0,
        T0 + 3600_000,
      ),
    ).toBe(true);
    // Gap between two intervals must fail coverage.
    expect(
      coversIntervalContiguously(
        [
          { startMs: T0, endMs: T0 + 1500_000 },
          { startMs: T0 + 1800_000, endMs: T0 + 3600_000 },
        ],
        T0,
        T0 + 3600_000,
      ),
    ).toBe(false);
  });

  it("5. never duplicates upstream submissions when resuming saved pending tasks", async () => {
    const mercury = fourTargets[0]!;
    const windows = getExpectedSessionWindows(fourHourSession, WINDOW_SEC);
    const now = Date.now();
    for (let i = 0; i < windows.length; i++) {
      await saveWindowTaskState({
        mode: "live",
        session: fourHourSession,
        target: mercury,
        windowStartMs: windows[i]!.windowStartMs,
        durationSec: 3600,
        windowSec: WINDOW_SEC,
        taskId: `pending-resume-${i}`,
        status: "pending",
        submittedAt: now - 5_000,
        updatedAt: now - 5_000,
      });
    }
    const saved = await getSessionTaskStates(fourHourSession, [mercury], now);
    const submit = vi.fn<PredictApi["submit"]>();
    const status = vi.fn<PredictApi["status"]>().mockResolvedValue({
      state: "success",
      passes: [],
      totalSatellites: 0,
      sampleCount: 0,
      retrievedAt: now,
    });

    const p = fetchLivePredictions(
      fourHourSession,
      [mercury],
      { submit, status },
      () => {},
      new AbortController().signal,
      { savedTasks: saved.records, initialPollMs: 10 },
    );
    await vi.runAllTimersAsync();
    const out = await p;

    expect(submit).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledTimes(4);
    expect(out.completedTargetIds).toEqual([mercury.id]);
    expect(out.stats.resumedJobs).toBe(4);
  });

  it("6 & 7. skips complete fresh target snapshots on normal refresh and re-fetches all on Force Refresh", async () => {
    const [m, a] = [fourTargets[0]!, fourTargets[1]!];
    const now = Date.now();
    await saveTargetSnapshot({
      mode: "live",
      session: fourHourSession,
      target: m,
      passes: [makePass(12345, T0 + 10 * MIN)],
      totalSatellites: 1,
      sampleCount: 9,
      retrievedAt: now,
      windowSec: WINDOW_SEC,
    });

    const snapSummary = await getSessionSnapshots(fourHourSession, [m, a], now + 1_000);
    expect(snapSummary.matchedTargets).toBe(1);
    expect(snapSummary.missingTargetIds).toEqual([a.id]);

    const normal = selectTargetsForRefresh([m, a], snapSummary, false);
    expect(normal.targetsToFetch.map((t) => t.id)).toEqual([a.id]);
    expect(normal.skippedCompleteIds).toEqual([m.id]);

    const forced = selectTargetsForRefresh([m, a], snapSummary, true);
    expect(forced.targetsToFetch.map((t) => t.id)).toEqual([m.id, a.id]);
    expect(forced.skippedCompleteIds).toEqual([]);
  });

  it("8. computes canonical overall and per-target window counts that agree identically", async () => {
    const [m, a] = [fourTargets[0]!, fourTargets[1]!];
    const mLegacy = getExpectedSessionWindows(fourHourSession, LEGACY_WINDOW_SEC);
    const aCurrent = getExpectedSessionWindows(fourHourSession, WINDOW_SEC);
    const now = Date.now();

    for (let i = 0; i < 4; i++) {
      await saveWindowTaskState({
        mode: "live",
        session: fourHourSession,
        target: m,
        windowStartMs: mLegacy[i]!.windowStartMs,
        durationSec: 1800,
        windowSec: LEGACY_WINDOW_SEC,
        taskId: `canon-m-${i}`,
        status: "completed",
        passes: [],
        retrievedAt: now,
      });
    }
    await saveWindowTaskState({
      mode: "live",
      session: fourHourSession,
      target: a,
      windowStartMs: aCurrent[0]!.windowStartMs,
      durationSec: 3600,
      windowSec: WINDOW_SEC,
      taskId: "canon-a-0",
      status: "completed",
      passes: [],
      retrievedAt: now,
    });

    const reconciled = await reconcileSessionSnapshots(fourHourSession, [m, a], now + 1_000);
    const sumCompleted = Object.values(reconciled.taskSummary.byTarget).reduce(
      (s, t) => s + t.completedWindows,
      0,
    );
    const sumTotal = Object.values(reconciled.taskSummary.byTarget).reduce(
      (s, t) => s + t.totalWindows,
      0,
    );

    expect(reconciled.taskSummary.completedWindows).toBe(sumCompleted);
    expect(reconciled.taskSummary.completedWindows).toBe(5);
    expect(reconciled.taskSummary.totalExpectedWindows).toBe(sumTotal);
    expect(reconciled.taskSummary.totalExpectedWindows).toBe(12);
    expect(formatTargetWindowCount(reconciled.taskSummary, m.id, 99, 99)).toEqual({
      completed: 4,
      total: 8,
    });
    expect(formatTargetWindowCount(reconciled.taskSummary, a.id, 99, 99)).toEqual({
      completed: 1,
      total: 4,
    });

    const notif = classifyRefreshOutcome({
      targetCount: 2,
      outcome: {
        passesByTarget: {},
        partialPassesByTarget: {},
        metaByTarget: {},
        completedTargetIds: [],
        failedTargets: [
          {
            targetId: m.id,
            targetName: m.name,
            error: "Timed out",
            timedOut: true,
            errorKind: "deadline",
            completedWindows: 99, // intentionally mismatched in-memory count
            totalWindows: 99,
            pendingTaskIds: [],
          },
        ],
        tasks: [],
        completedWindows: 99,
        totalWindows: 99,
        resumableTaskCount: 0,
        timedOut: true,
        cancelled: false,
        elapsedMs: 1000,
        retrievedAt: now,
        apiVersion: null,
        providerSource: null,
        stats: {
          totalJobs: 12,
          completedJobs: 5,
          failedJobs: 1,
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
      },
      reconciled,
      snapshotWriteFailures: [],
      taskWriteErrors: [],
      hadNonPersistentWrite: false,
    });
    expect(notif.message).toMatch(/5\/12 windows saved/);
  });

  it("9. computes target snapshot expiry from the earliest constituent window expiry (Math.min)", async () => {
    const mercury = fourTargets[0]!;
    const windows = getExpectedSessionWindows(fourHourSession, WINDOW_SEC);
    const oldestTime = T0 - 25 * MIN;
    const newestTime = T0 - 2 * MIN;

    for (let i = 0; i < windows.length; i++) {
      const retrievedAt = i === 0 ? oldestTime : newestTime;
      await saveWindowTaskState({
        mode: "live",
        session: fourHourSession,
        target: mercury,
        windowStartMs: windows[i]!.windowStartMs,
        durationSec: 3600,
        windowSec: WINDOW_SEC,
        taskId: `exp-${i}`,
        status: "completed",
        passes: [],
        retrievedAt,
      });
    }

    const reconciled = await reconcileSessionSnapshots(fourHourSession, [mercury], T0);
    expect(reconciled.assembledTargetIds).toEqual([mercury.id]);
    const snap = await getTargetSnapshot(fourHourSession, mercury, T0);
    expect(snap?.retrievedAt).toBe(oldestTime);
    expect(snap?.expiresAt).toBe(oldestTime + SNAPSHOT_TTL_MS);
    // 6 minutes later, oldest window (25 + 6 = 31 min) has expired even though newest is only 8 min old!
    expect(await getTargetSnapshot(fourHourSession, mercury, T0 + 6 * MIN)).toBeNull();
    // Explicitly check pending task retention constant remains 1 hour.
    expect(PENDING_TASK_TTL_MS).toBe(60 * 60_000);
  });

  it("10. splits a 60-min window into two contiguous 1800s tasks on too_many_results and reconciles without duplicates", async () => {
    const mercury = fourTargets[0]!;
    const oneHourSession: ResolvedSession = { ...fourHourSession, sessionEndMs: T0 + 60 * MIN };

    const submit = vi.fn<PredictApi["submit"]>().mockImplementation(async ({ data }) => {
      if (data.durationSec === 3600) {
        return {
          ok: false,
          error: "Too many results returned; please request a shorter duration.",
          errorKind: "too_many_results",
        };
      }
      return {
        ok: true,
        taskId: `split-${data.startTimeJd.toFixed(6)}-${data.durationSec}`,
      };
    });

    const dupBoundaryPass = makePass(88888, T0 + 29 * MIN + 50_000);
    const status = vi.fn<PredictApi["status"]>().mockImplementation(async ({ data }) => ({
      state: "success",
      passes: [dupBoundaryPass],
      totalSatellites: 1,
      sampleCount: 9,
      retrievedAt: Date.now(),
    }));

    const p = fetchLivePredictions(
      oneHourSession,
      [mercury],
      { submit, status },
      () => {},
      new AbortController().signal,
      {
        initialPollMs: 10,
        onTaskUpdate: (u) => saveWindowTaskState({ mode: "live", session: oneHourSession, ...u }),
      },
    );
    await vi.runAllTimersAsync();
    const out = await p;

    expect(out.stats.splitJobs).toBe(1);
    expect(out.completedTargetIds).toEqual([mercury.id]);
    expect(out.tasks).toHaveLength(2);
    expect(out.tasks.every((t) => t.durationSec === 1800 && t.windowSec === WINDOW_SEC)).toBe(true);
    expect(out.metrics.summary.totalPolls).toBe(2);

    // Reconciliation must promote the two contiguous 1800s split children under scheme 3600s and deduplicate boundary pass.
    const reconciled = await reconcileSessionSnapshots(oneHourSession, [mercury], Date.now());
    expect(reconciled.snapshotSummary.complete).toBe(true);
    expect(reconciled.snapshotSummary.passesByTarget[mercury.id]).toHaveLength(1);
    expect(reconciled.taskSummary.windowSecByTarget[mercury.id]).toBe(WINDOW_SEC);
  });

  it("10b. classifies HTTP 400 and async FAILURE too_many_results responses in satchecker.server.ts", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);

    fetchMock
      .mockResolvedValueOnce({
        status: 400,
        json: async () => ({ message: "Query returned too many results. Please reduce duration." }),
      } as unknown as Response)
      .mockResolvedValueOnce({
        status: 200,
        json: async () => ({ status: "FAILURE", message: "Result limit exceeded, use a shorter time window." }),
      } as unknown as Response);

    const sub = await submitFovTask({
      latitude: 32.7794,
      longitude: 78.9642,
      elevation: 4500,
      startTimeJd: 2461384.04166667,
      durationSec: 3600,
      ra: 10,
      dec: 10,
      fovRadius: 2,
      dataSource: "celestrak",
    });
    expect(sub.ok).toBe(false);
    if (!sub.ok) expect(sub.errorKind).toBe("too_many_results");

    const st = await fetchFovTask("acee1417-2d11-4101-bdda-e3c21f091c3d", 2);
    expect(st.state).toBe("failed");
    if (st.state === "failed") expect(st.errorKind).toBe("too_many_results");
  });

  it("11. preserves illuminated_only, before_only, data_source=celestrak, group_by=satellite, and FOV params on 3600s submits", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue({
      status: 200,
      json: async () => ({ status: "PENDING", task_id: "acee1417-2d11-4101-bdda-e3c21f091c3d" }),
    } as unknown as Response);
    vi.stubGlobal("fetch", fetchMock);

    await submitFovTask({
      latitude: fourHourSession.latitude,
      longitude: fourHourSession.longitude,
      elevation: fourHourSession.elevation,
      startTimeJd: 2461384.04166667,
      durationSec: WINDOW_SEC,
      ra: 10.6847,
      dec: 41.2688,
      fovRadius: 2.5,
      dataSource: "celestrak",
    });

    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.searchParams.get("duration")).toBe("3600");
    expect(url.searchParams.get("illuminated_only")).toBe("true");
    expect(url.searchParams.get("before_only")).toBe("true");
    expect(url.searchParams.get("data_source")).toBe("celestrak");
    expect(url.searchParams.get("group_by")).toBe("satellite");
    expect(url.searchParams.get("fov_radius")).toBe("2.5");
    expect(url.searchParams.get("async")).toBe("true");
  });

  it("12. fires onTargetComplete immediately when a fast target finishes before slower targets", async () => {
    const [fast, slow] = [fourTargets[0]!, fourTargets[1]!];
    const twoHourSession: ResolvedSession = { ...fourHourSession, sessionEndMs: T0 + 2 * 60 * MIN };
    const events: string[] = [];

    const submit = vi.fn<PredictApi["submit"]>().mockImplementation(async ({ data }) => ({
      ok: true,
      taskId: data.ra === fast.ra ? `fast-${data.startTimeJd}` : `slow-${data.startTimeJd}`,
    }));

    const slowPolls = new Map<string, number>();
    const status = vi.fn<PredictApi["status"]>().mockImplementation(async ({ data }) => {
      if (data.taskId.startsWith("fast-")) {
        return {
          state: "success",
          passes: [makePass(91001, T0 + 10 * MIN)],
          totalSatellites: 1,
          sampleCount: 9,
          retrievedAt: Date.now(),
        };
      }
      const count = (slowPolls.get(data.taskId) ?? 0) + 1;
      slowPolls.set(data.taskId, count);
      if (count < 3) {
        return { state: "pending", upstreamStatus: "PROGRESS", progressPct: count * 30 };
      }
      events.push("slow-task-finished");
      return {
        state: "success",
        passes: [],
        totalSatellites: 0,
        sampleCount: 0,
        retrievedAt: Date.now(),
      };
    });

    const onTargetComplete = vi.fn(async (targetId: string) => {
      events.push(`complete:${targetId}`);
    });

    const p = fetchLivePredictions(
      twoHourSession,
      [fast, slow],
      { submit, status },
      () => {},
      new AbortController().signal,
      { initialPollMs: 10, maxPollIntervalMs: 20, onTargetComplete },
    );
    await vi.runAllTimersAsync();
    const out = await p;

    expect(out.completedTargetIds.sort()).toEqual([fast.id, slow.id].sort());
    expect(onTargetComplete).toHaveBeenCalledTimes(2);
    // Fast target snapshot callback MUST fire before the slower sibling's tasks finish.
    const fastIdx = events.indexOf(`complete:${fast.id}`);
    const slowFinishIdx = events.indexOf("slow-task-finished");
    expect(fastIdx).toBeGreaterThanOrEqual(0);
    expect(slowFinishIdx).toBeGreaterThan(fastIdx);
  });

  it("13. skips redundant onTaskUpdate writes when a pending task's status and progress are unchanged", async () => {
    const mercury = fourTargets[0]!;
    const oneHourSession: ResolvedSession = { ...fourHourSession, sessionEndMs: T0 + 60 * MIN };
    const updates: Array<{ status: string; upstreamStatus: string | null; progressPct: number | null }> = [];
    let pollNum = 0;

    const submit = vi.fn<PredictApi["submit"]>().mockResolvedValue({
      ok: true,
      taskId: "dedupe-task-1",
    });
    const status = vi.fn<PredictApi["status"]>().mockImplementation(async () => {
      pollNum++;
      if (pollNum === 1 || pollNum === 2) {
        return { state: "pending", upstreamStatus: "PENDING", progressPct: null };
      }
      if (pollNum === 3 || pollNum === 4) {
        return { state: "pending", upstreamStatus: "PROGRESS", progressPct: 50 };
      }
      return {
        state: "success",
        passes: [],
        totalSatellites: 0,
        sampleCount: 0,
        retrievedAt: Date.now(),
      };
    });

    const p = fetchLivePredictions(
      oneHourSession,
      [mercury],
      { submit, status },
      () => {},
      new AbortController().signal,
      {
        initialPollMs: 10,
        maxPollIntervalMs: 20,
        onTaskUpdate: (u) => {
          updates.push({
            status: u.status,
            upstreamStatus: u.upstreamStatus,
            progressPct: u.progressPct,
          });
        },
      },
    );
    await vi.runAllTimersAsync();
    await p;

    // Expected writes: initial submit (PENDING/null), change to PROGRESS/50, and terminal completed.
    // Polls 1, 2 (unchanged PENDING/null) and poll 4 (unchanged PROGRESS/50) are deduplicated.
    expect(updates).toEqual([
      { status: "pending", upstreamStatus: "PENDING", progressPct: null },
      { status: "pending", upstreamStatus: "PROGRESS", progressPct: 50 },
      { status: "completed", upstreamStatus: "SUCCESS", progressPct: 100 },
    ]);
  });

  it("14. merges adjacent satellite crossings accurately with O(1) map lookup", () => {
    const passes: SatPass[] = [];
    // Two separate satellites interleaved with adjacent boundary crossings.
    for (let i = 0; i < 400; i++) {
      const startA = T0 + i * 1_000;
      const startB = T0 + i * 1_000;
      passes.push({
        ...makePass(10001, startA),
        endMs: startA + 900,
        sampleCount: 1,
        angle: i === 50 ? 0.05 : 0.8,
      });
      passes.push({
        ...makePass(20002, startB),
        endMs: startB + 900,
        sampleCount: 1,
        angle: i === 120 ? 0.02 : 0.9,
      });
    }
    const merged = mergePasses(passes);
    expect(merged).toHaveLength(2);
    const satA = merged.find((p) => p.noradId === 10001)!;
    const satB = merged.find((p) => p.noradId === 20002)!;
    expect(satA.sampleCount).toBe(400);
    expect(satA.angle).toBe(0.05);
    expect(satB.sampleCount).toBe(400);
    expect(satB.angle).toBe(0.02);
  });

  it("15. prefers HTTP Content-Length header over JSON.stringify when measuring payloadBytes", async () => {
    const jsonSpy = vi.spyOn(JSON, "stringify");
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue({
      status: 200,
      headers: new Headers({ "content-length": "4321" }),
      json: async () => ({ status: "SUCCESS", data: { satellites: {} } }),
    } as unknown as Response);
    vi.stubGlobal("fetch", fetchMock);

    const res = await fetchFovTask("acee1417-2d11-4101-bdda-e3c21f091c3d", 2);
    expect(res.state).toBe("success");
    if (res.state === "success") {
      expect(res.metrics?.payloadBytes).toBe(4321);
    }
    expect(jsonSpy).not.toHaveBeenCalled();
    jsonSpy.mockRestore();
  });

  it("16. single-pass reconcileSessionSnapshots matches separate snapshot and task summaries accurately", async () => {
    const [m, a] = [fourTargets[0]!, fourTargets[1]!];
    const windows = getExpectedSessionWindows(fourHourSession, WINDOW_SEC);
    const now = Date.now();

    // Mercury: all 4 windows complete (ready for promotion).
    for (let i = 0; i < windows.length; i++) {
      await saveWindowTaskState({
        mode: "live",
        session: fourHourSession,
        target: m,
        windowStartMs: windows[i]!.windowStartMs,
        durationSec: 3600,
        windowSec: WINDOW_SEC,
        taskId: `sp-m-${i}`,
        status: "completed",
        passes: i === 0 ? [makePass(33333, T0 + 5 * MIN)] : [],
        totalSatellites: i === 0 ? 1 : 0,
        sampleCount: i === 0 ? 9 : 0,
        retrievedAt: now - (4 - i) * 1_000,
      });
    }
    // Andromeda: 1 completed, 1 pending, 1 failed, 1 missing.
    await saveWindowTaskState({
      mode: "live",
      session: fourHourSession,
      target: a,
      windowStartMs: windows[0]!.windowStartMs,
      durationSec: 3600,
      windowSec: WINDOW_SEC,
      taskId: "sp-a-0",
      status: "completed",
      passes: [],
      retrievedAt: now - 1_000,
    });
    await saveWindowTaskState({
      mode: "live",
      session: fourHourSession,
      target: a,
      windowStartMs: windows[1]!.windowStartMs,
      durationSec: 3600,
      windowSec: WINDOW_SEC,
      taskId: "sp-a-1",
      status: "pending",
      upstreamStatus: "PROGRESS",
      submittedAt: now - 1_000,
    });
    await saveWindowTaskState({
      mode: "live",
      session: fourHourSession,
      target: a,
      windowStartMs: windows[2]!.windowStartMs,
      durationSec: 3600,
      windowSec: WINDOW_SEC,
      taskId: "sp-a-2",
      status: "failed",
      lastError: "Upstream failure",
      submittedAt: now - 1_000,
    });

    const reconciled = await reconcileSessionSnapshots(fourHourSession, [m, a], now);
    expect(reconciled.assembledTargetIds).toEqual([m.id]);
    expect(reconciled.snapshotSummary.matchedTargets).toBe(1);
    expect(reconciled.snapshotSummary.missingTargetIds).toEqual([a.id]);
    expect(reconciled.snapshotSummary.complete).toBe(false);
    expect(reconciled.taskSummary.completedWindows).toBe(5);
    expect(reconciled.taskSummary.pendingTasks).toHaveLength(1);
    expect(reconciled.taskSummary.failedWindows).toBe(1);
    expect(reconciled.taskSummary.missingWindows).toBe(1);
    expect(reconciled.taskSummary.totalExpectedWindows).toBe(8);
    expect(reconciled.taskSummary.byTarget[m.id]?.completedWindows).toBe(4);
    expect(reconciled.taskSummary.byTarget[a.id]).toMatchObject({
      completedWindows: 1,
      pendingWindows: 1,
      failedWindows: 1,
      missingWindows: 1,
      totalWindows: 4,
      resumableTaskCount: 1,
    });

    // Calling again once Mercury already has a snapshot yields identical summaries.
    const second = await reconcileSessionSnapshots(fourHourSession, [m, a], now + 500);
    expect(second.assembledTargetIds).toEqual([]);
    expect(second.snapshotSummary.matchedTargets).toBe(1);
    expect(second.taskSummary.completedWindows).toBe(5);
    expect(second.taskSummary.pendingTasks).toHaveLength(1);
    expect(second.taskSummary.failedWindows).toBe(1);
    expect(second.taskSummary.missingWindows).toBe(1);
  });
});
