import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fetchLivePasses, type PredictApi, type Progress } from "@/lib/orbitguard/predict";
import type { ResolvedSession, SatPass, Target } from "@/lib/orbitguard/types";

const T0 = Date.UTC(2026, 11, 9, 13, 0);
const session: ResolvedSession = {
  observatoryName: "Hanle",
  telescopeName: "Test telescope",
  latitude: 32.7794,
  longitude: 78.9642,
  elevation: 4500,
  timezone: "Asia/Kolkata",
  date: "2026-12-09",
  sessionStartMs: T0,
  sessionEndMs: T0 + 20 * 60_000,
  minAltitude: 30,
  fovRadius: 2,
  bufferMin: 0,
  dataSource: "any",
};
const target: Target = {
  id: "m31",
  name: "Andromeda Galaxy",
  ra: 10.6847,
  dec: 41.2688,
  durationMin: 20,
  priority: "Critical",
};
const pass: SatPass = {
  noradId: 42200,
  name: "COSMOS 1275 DEB",
  startMs: T0 + 14 * 60_000,
  endMs: T0 + 14 * 60_000 + 8000,
  sampleCount: 9,
  closestMs: T0 + 14 * 60_000 + 4000,
  ra: 10.96,
  dec: 39.07,
  altitude: 75.9,
  azimuth: 58.3,
  rangeKm: 837,
  angle: 1.2,
  epoch: "2026-12-08 08:08:29 UTC",
  source: "spacetrack",
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("live prediction orchestration", () => {
  it("maps the request, polls to completion and returns only API passes", async () => {
    const submit = vi.fn<PredictApi["submit"]>().mockResolvedValue({ ok: true, taskId: "acee1417-2d11-4101-bdda-e3c21f091c3d" });
    const status = vi
      .fn<PredictApi["status"]>()
      .mockResolvedValueOnce({ state: "pending" })
      .mockResolvedValueOnce({ state: "success", passes: [pass], totalSatellites: 1, sampleCount: 9, retrievedAt: T0 });
    const progress: Progress[] = [];

    const promise = fetchLivePasses(session, [target], { submit, status }, (p) => progress.push(p), new AbortController().signal);
    await vi.runAllTimersAsync();
    await expect(promise).resolves.toEqual({ m31: [pass] });

    expect(submit).toHaveBeenCalledWith({
      data: {
        latitude: 32.7794,
        longitude: 78.9642,
        elevation: 4500,
        startTimeJd: 2461384.0416666665,
        durationSec: 1200,
        ra: 10.6847,
        dec: 41.2688,
        fovRadius: 2,
        dataSource: "any",
      },
    });
    expect(status).toHaveBeenCalledTimes(2);
    expect(progress.some((p) => p.label.startsWith("Waiting for SatChecker: Andromeda Galaxy"))).toBe(true);
    expect(progress.some((p) => p.label === "Received predictions for Andromeda Galaxy")).toBe(true);
    expect(progress.at(-1)?.label).toBe("All satellite predictions received");
  });

  it("rejects a failed submission without polling or creating passes", async () => {
    const submit = vi.fn<PredictApi["submit"]>().mockResolvedValue({ ok: false, error: "Service unavailable" });
    const status = vi.fn<PredictApi["status"]>();
    await expect(
      fetchLivePasses(session, [target], { submit, status }, () => {}, new AbortController().signal),
    ).rejects.toThrow("Andromeda Galaxy: Service unavailable");
    expect(status).not.toHaveBeenCalled();
  });

  it("rejects a failed asynchronous task", async () => {
    const submit = vi.fn<PredictApi["submit"]>().mockResolvedValue({ ok: true, taskId: "acee1417-2d11-4101-bdda-e3c21f091c3d" });
    const status = vi.fn<PredictApi["status"]>().mockResolvedValue({ state: "failed", error: "Calculation failed" });
    const promise = fetchLivePasses(session, [target], { submit, status }, () => {}, new AbortController().signal);
    const assertion = expect(promise).rejects.toThrow("Andromeda Galaxy: Calculation failed");
    await vi.runAllTimersAsync();
    await assertion;
  });

  it("retries transient poll timeouts and returns API passes when polling recovers", async () => {
    const submit = vi.fn<PredictApi["submit"]>().mockResolvedValue({ ok: true, taskId: "acee1417-2d11-4101-bdda-e3c21f091c3d" });
    const status = vi
      .fn<PredictApi["status"]>()
      .mockResolvedValueOnce({ state: "failed", error: "SatChecker did not answer in time." })
      .mockResolvedValueOnce({ state: "success", passes: [pass], totalSatellites: 1, sampleCount: 9, retrievedAt: T0 });
    const progress: Progress[] = [];

    const promise = fetchLivePasses(session, [target], { submit, status }, (p) => progress.push(p), new AbortController().signal);
    await vi.runAllTimersAsync();
    await expect(promise).resolves.toEqual({ m31: [pass] });
    expect(status).toHaveBeenCalledTimes(2);
    expect(progress.map((p) => p.label)).toContain("SatChecker is slow to respond — retrying: Andromeda Galaxy");
  });

  it("fails cleanly if poll timeouts persist beyond the retry limit", async () => {
    const submit = vi.fn<PredictApi["submit"]>().mockResolvedValue({ ok: true, taskId: "acee1417-2d11-4101-bdda-e3c21f091c3d" });
    const status = vi.fn<PredictApi["status"]>().mockResolvedValue({ state: "failed", error: "SatChecker did not answer in time." });
    const promise = fetchLivePasses(session, [target], { submit, status }, () => {}, new AbortController().signal);
    const assertion = expect(promise).rejects.toThrow("Andromeda Galaxy: SatChecker did not answer in time.");
    await vi.runAllTimersAsync();
    await assertion;
    expect(status).toHaveBeenCalledTimes(3);
  });

  it("retries transient fetch exceptions on submit and status calls", async () => {
    const submit = vi
      .fn<PredictApi["submit"]>()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ ok: true, taskId: "acee1417-2d11-4101-bdda-e3c21f091c3d" });
    const status = vi
      .fn<PredictApi["status"]>()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ state: "success", passes: [pass], totalSatellites: 1, sampleCount: 9, retrievedAt: T0 });
    const progress: Progress[] = [];

    const promise = fetchLivePasses(session, [target], { submit, status }, (p) => progress.push(p), new AbortController().signal);
    await vi.runAllTimersAsync();
    await expect(promise).resolves.toEqual({ m31: [pass] });
    expect(submit).toHaveBeenCalledTimes(2);
    expect(status).toHaveBeenCalledTimes(2);
    expect(progress.map((p) => p.label)).toContain("Retrying Andromeda Galaxy submission to SatChecker");
  });

  it("enforces the shared global deadline instead of polling forever", async () => {
    const submit = vi.fn<PredictApi["submit"]>().mockResolvedValue({ ok: true, taskId: "acee1417-2d11-4101-bdda-e3c21f091c3d" });
    const status = vi.fn<PredictApi["status"]>().mockResolvedValue({ state: "pending", upstreamStatus: "PENDING" });
    const promise = fetchLivePasses(session, [target], { submit, status }, () => {}, new AbortController().signal);
    const assertion = expect(promise).rejects.toThrow(/shared deadline/i);
    await vi.runAllTimersAsync();
    await assertion;
    expect(status.mock.calls.length).toBeGreaterThan(5);
    expect(status.mock.calls.length).toBeLessThan(80);
  });

  it("submits up to 4 targets concurrently before polling completes and preserves partial results on failure", async () => {
    const { fetchLivePredictions } = await import("@/lib/orbitguard/predict");
    const targets: Target[] = [
      { ...target, id: "t1", name: "T1", ra: 10 },
      { ...target, id: "t2", name: "T2", ra: 20 },
      { ...target, id: "t3", name: "T3", ra: 30 },
      { ...target, id: "t4", name: "T4", ra: 40 },
      { ...target, id: "t5", name: "T5", ra: 50 },
    ];
    let active = 0;
    let maxSeen = 0;
    const submitOrder: number[] = [];
    const submit = vi.fn<PredictApi["submit"]>().mockImplementation(async ({ data }) => {
      active++;
      maxSeen = Math.max(maxSeen, active);
      submitOrder.push(data.ra);
      await Promise.resolve();
      active--;
      return { ok: true, taskId: `00000000-0000-0000-0000-${String(data.ra).padStart(12, "0")}` };
    });
    const status = vi.fn<PredictApi["status"]>().mockImplementation(async ({ data }) => {
      if (data.taskId.endsWith("000000000030")) {
        return { state: "failed", error: "Upstream error" };
      }
      return { state: "success", passes: [pass], totalSatellites: 1, sampleCount: 9, retrievedAt: T0, apiVersion: "1.9.1" };
    });
    const progress: Progress[] = [];

    const promise = fetchLivePredictions(
      session,
      targets,
      { submit, status },
      (p) => progress.push(p),
      new AbortController().signal,
      { concurrency: 4, deadlineMs: 30_000, initialPollMs: 100 },
    );
    await vi.runAllTimersAsync();
    const outcome = await promise;

    // All 5 submitted (bounded to <= 4 concurrent active) before polling completed
    expect(submitOrder).toHaveLength(5);
    expect(maxSeen).toBeLessThanOrEqual(4);
    expect(outcome.stats.maxActiveRequests).toBeLessThanOrEqual(4);
    // 4 completed genuinely, 1 failed explicitly (never invented)
    expect(outcome.completedTargetIds.sort()).toEqual(["t1", "t2", "t4", "t5"]);
    expect(outcome.failedTargets).toHaveLength(1);
    expect(outcome.failedTargets[0]?.targetId).toBe("t3");
    expect(outcome.apiVersion).toBe("1.9.1");
  });

  it("surfaces PROGRESS percentages and cancels cleanly when AbortSignal fires", async () => {
    const { fetchLivePredictions } = await import("@/lib/orbitguard/predict");
    const controller = new AbortController();
    const submit = vi.fn<PredictApi["submit"]>().mockResolvedValue({ ok: true, taskId: "acee1417-2d11-4101-bdda-e3c21f091c3d" });
    const status = vi.fn<PredictApi["status"]>().mockImplementation(async () => {
      controller.abort();
      return { state: "pending", upstreamStatus: "PROGRESS", progressPct: 60 };
    });
    const progress: Progress[] = [];

    const promise = fetchLivePredictions(
      session,
      [target],
      { submit, status },
      (p) => progress.push(p),
      controller.signal,
      { initialPollMs: 50 },
    );
    await vi.runAllTimersAsync();
    const outcome = await promise;
    expect(outcome.cancelled).toBe(true);
    expect(outcome.completedTargetIds).toEqual([]);
  });

  it("uses 300s global deadline and 3s-to-10s adaptive polling defaults", async () => {
    const { GLOBAL_DEADLINE_MS, INITIAL_POLL_MS, MAX_POLL_INTERVAL_MS } = await import("@/lib/orbitguard/predict");
    expect(GLOBAL_DEADLINE_MS).toBe(300_000);
    expect(INITIAL_POLL_MS).toBe(3_000);
    expect(MAX_POLL_INTERVAL_MS).toBe(10_000);
  });

  it("forwards dataSource=celestrak explicitly on submit", async () => {
    const submit = vi.fn<PredictApi["submit"]>().mockResolvedValue({ ok: true, taskId: "acee1417-2d11-4101-bdda-e3c21f091c3d" });
    const status = vi.fn<PredictApi["status"]>().mockResolvedValue({
      state: "success",
      passes: [pass],
      totalSatellites: 1,
      sampleCount: 9,
      retrievedAt: T0,
    });

    const promise = fetchLivePasses(
      { ...session, dataSource: "celestrak" },
      [target],
      { submit, status },
      () => {},
      new AbortController().signal,
      { initialPollMs: 10 },
    );
    await vi.runAllTimersAsync();
    await promise;
    expect(submit.mock.calls[0]?.[0].data.dataSource).toBe("celestrak");
  });

  it("prevents duplicate concurrent polling of the same taskId across multiple workers", async () => {
    const { fetchLivePredictions } = await import("@/lib/orbitguard/predict");
    const taskA = "11111111-1111-1111-1111-111111111111";
    const taskB = "22222222-2222-2222-2222-222222222222";
    const multiSession: ResolvedSession = { ...session, sessionEndMs: T0 + 120 * 60_000 };
    let submitCount = 0;
    const submit = vi.fn<PredictApi["submit"]>().mockImplementation(async () => {
      submitCount++;
      return { ok: true, taskId: submitCount === 1 ? taskA : taskB };
    });

    const activeByTask = new Map<string, number>();
    let maxSeenPerTask = 0;
    let pollsA = 0;
    let pollsB = 0;

    const status = vi.fn<PredictApi["status"]>().mockImplementation(async ({ data }) => {
      const next = (activeByTask.get(data.taskId) ?? 0) + 1;
      activeByTask.set(data.taskId, next);
      maxSeenPerTask = Math.max(maxSeenPerTask, next);

      await new Promise((r) => setTimeout(r, 250));

      activeByTask.set(data.taskId, (activeByTask.get(data.taskId) ?? 1) - 1);
      if (data.taskId === taskA) {
        pollsA++;
        return pollsA < 3
          ? { state: "pending", upstreamStatus: "PENDING" }
          : { state: "success", passes: [pass], totalSatellites: 1, sampleCount: 9, retrievedAt: T0 };
      }
      pollsB++;
      return pollsB < 3
        ? { state: "pending", upstreamStatus: "PROGRESS", progressPct: 50 }
        : { state: "success", passes: [], totalSatellites: 0, sampleCount: 0, retrievedAt: T0 };
    });

    const promise = fetchLivePredictions(
      multiSession,
      [target],
      { submit, status },
      () => {},
      new AbortController().signal,
      { concurrency: 4, initialPollMs: 50, maxPollIntervalMs: 100 },
    );
    await vi.runAllTimersAsync();
    const outcome = await promise;

    expect(maxSeenPerTask).toBe(1);
    expect(outcome.stats.maxConcurrentPerTaskId).toBe(1);
    expect(outcome.completedTargetIds).toEqual(["m31"]);
    expect(pollsA).toBe(3);
    expect(pollsB).toBe(3);
  });

  it("resumes saved pending tasks without duplicate submits and reuses fresh completed windows", async () => {
    const { fetchLivePredictions } = await import("@/lib/orbitguard/predict");
    const { buildSessionCacheKey, buildTargetCacheKey, buildWindowTaskCacheKey } = await import("@/lib/orbitguard/cache");
    const twoWindowSession: ResolvedSession = { ...session, sessionEndMs: T0 + 60 * 60_000, dataSource: "celestrak" };
    const now = Date.now();
    const baseParams = {
      latitude: twoWindowSession.latitude,
      longitude: twoWindowSession.longitude,
      elevation: twoWindowSession.elevation,
      sessionStartMs: twoWindowSession.sessionStartMs,
      sessionEndMs: twoWindowSession.sessionEndMs,
      fovRadius: twoWindowSession.fovRadius,
      dataSource: twoWindowSession.dataSource,
      ra: target.ra,
      dec: target.dec,
      illuminatedOnly: true as const,
      beforeOnly: true as const,
      groupBy: "satellite" as const,
      windowSec: 1800,
    };
    const pendingTaskId = "33333333-3333-3333-3333-333333333333";
    const savedTasks = [
      {
        key: buildWindowTaskCacheKey(twoWindowSession, target, T0, 1800, 1800),
        mode: "live" as const,
        sessionKey: buildSessionCacheKey(twoWindowSession, 1800),
        targetKey: buildTargetCacheKey(twoWindowSession, target, 1800),
        targetId: target.id,
        targetName: target.name,
        windowStartMs: T0,
        durationSec: 1800,
        params: baseParams,
        taskId: "completed-task-1",
        status: "completed" as const,
        upstreamStatus: "SUCCESS",
        progressPct: 100,
        submittedAt: now - 5_000,
        updatedAt: now - 1_000,
        expiresAt: now + 60_000,
        lastError: null,
        passes: [pass],
        totalSatellites: 1,
        sampleCount: 9,
        retrievedAt: now - 1_000,
      },
      {
        key: buildWindowTaskCacheKey(twoWindowSession, target, T0 + 30 * 60_000, 1800, 1800),
        mode: "live" as const,
        sessionKey: buildSessionCacheKey(twoWindowSession, 1800),
        targetKey: buildTargetCacheKey(twoWindowSession, target, 1800),
        targetId: target.id,
        targetName: target.name,
        windowStartMs: T0 + 30 * 60_000,
        durationSec: 1800,
        params: baseParams,
        taskId: pendingTaskId,
        status: "pending" as const,
        upstreamStatus: "PROGRESS",
        progressPct: 40,
        submittedAt: now - 5_000,
        updatedAt: now - 1_000,
        expiresAt: now + 60_000,
        lastError: null,
      },
    ];

    const submit = vi.fn<PredictApi["submit"]>();
    const status = vi.fn<PredictApi["status"]>().mockResolvedValue({
      state: "success",
      passes: [],
      totalSatellites: 0,
      sampleCount: 0,
      retrievedAt: now,
    });

    const promise = fetchLivePredictions(
      twoWindowSession,
      [target],
      { submit, status },
      () => {},
      new AbortController().signal,
      { savedTasks, initialPollMs: 10 },
    );
    await vi.runAllTimersAsync();
    const outcome = await promise;

    expect(submit).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenCalledWith({ data: { taskId: pendingTaskId, fovRadius: twoWindowSession.fovRadius } });
    expect(outcome.stats.resumedJobs).toBe(2);
    expect(outcome.completedTargetIds).toEqual(["m31"]);
    expect(outcome.passesByTarget["m31"]).toEqual([pass]);
  });

  it("ignores mismatched saved tasks (e.g. different dataSource or fovRadius) and submits fresh tasks", async () => {
    const { fetchLivePredictions } = await import("@/lib/orbitguard/predict");
    const { buildSessionCacheKey, buildTargetCacheKey, buildWindowTaskCacheKey } = await import("@/lib/orbitguard/cache");
    const now = Date.now();
    const mismatchedSession = { ...session, dataSource: "spacetrack" as const };
    const savedTasks = [
      {
        key: buildWindowTaskCacheKey(mismatchedSession, target, T0, 1200),
        mode: "live" as const,
        sessionKey: buildSessionCacheKey(mismatchedSession),
        targetKey: buildTargetCacheKey(mismatchedSession, target),
        targetId: target.id,
        targetName: target.name,
        windowStartMs: T0,
        durationSec: 1200,
        params: {
          latitude: mismatchedSession.latitude,
          longitude: mismatchedSession.longitude,
          elevation: mismatchedSession.elevation,
          sessionStartMs: mismatchedSession.sessionStartMs,
          sessionEndMs: mismatchedSession.sessionEndMs,
          fovRadius: mismatchedSession.fovRadius,
          dataSource: "spacetrack" as const,
          ra: target.ra,
          dec: target.dec,
          illuminatedOnly: true as const,
          beforeOnly: true as const,
          groupBy: "satellite" as const,
          windowSec: 1800,
        },
        taskId: "wrong-source-task",
        status: "pending" as const,
        upstreamStatus: "PENDING",
        progressPct: null,
        submittedAt: now - 1000,
        updatedAt: now - 1000,
        expiresAt: now + 60_000,
        lastError: null,
      },
    ];

    const submit = vi.fn<PredictApi["submit"]>().mockResolvedValue({ ok: true, taskId: "fresh-task-id-0001" });
    const status = vi.fn<PredictApi["status"]>().mockResolvedValue({
      state: "success",
      passes: [pass],
      totalSatellites: 1,
      sampleCount: 9,
      retrievedAt: now,
    });

    const promise = fetchLivePredictions(
      { ...session, dataSource: "celestrak" },
      [target],
      { submit, status },
      () => {},
      new AbortController().signal,
      { savedTasks, initialPollMs: 10 },
    );
    await vi.runAllTimersAsync();
    const outcome = await promise;

    expect(submit).toHaveBeenCalledTimes(1);
    expect(outcome.stats.resumedJobs).toBe(0);
    expect(status).toHaveBeenCalledWith({ data: { taskId: "fresh-task-id-0001", fovRadius: session.fovRadius } });
  });

  it("preserves 7 successful windows when the 8th window fails and resumes only the 8th window", async () => {
    const { fetchLivePredictions } = await import("@/lib/orbitguard/predict");
    const { saveWindowTaskState, getSessionTaskStates, _clearMemorySnapshotCacheForTests } = await import("@/lib/orbitguard/cache");
    _clearMemorySnapshotCacheForTests();

    const fourHourSession: ResolvedSession = {
      ...session,
      sessionEndMs: T0 + 8 * 30 * 60_000,
      dataSource: "celestrak",
    };

    const submit1 = vi.fn<PredictApi["submit"]>().mockImplementation(async ({ data }) => {
      const idx = Math.round((data.startTimeJd - 2461384.0416666665) / (1800 / 86400));
      return { ok: true, taskId: `win-${idx}` };
    });
    const status1 = vi.fn<PredictApi["status"]>().mockImplementation(async ({ data }) => {
      if (data.taskId === "win-7") {
        return { state: "failed", error: "Upstream propagation error", errorKind: "upstream" };
      }
      const idx = Number(data.taskId.split("-")[1] ?? 0);
      return {
        state: "success",
        passes: [{ ...pass, noradId: 40000 + idx, startMs: T0 + idx * 30 * 60_000, endMs: T0 + idx * 30 * 60_000 + 5000 }],
        totalSatellites: 1,
        sampleCount: 5,
        retrievedAt: Date.now(),
      };
    });

    const p1 = fetchLivePredictions(
      fourHourSession,
      [target],
      { submit: submit1, status: status1 },
      () => {},
      new AbortController().signal,
      {
        windowSec: 1800,
        initialPollMs: 10,
        onTaskUpdate: (u) => saveWindowTaskState({ mode: "live", session: fourHourSession, ...u }),
      },
    );
    await vi.runAllTimersAsync();
    const out1 = await p1;

    expect(out1.completedTargetIds).toEqual([]);
    expect(out1.completedWindows).toBe(7);
    expect(out1.totalWindows).toBe(8);
    expect(out1.partialPassesByTarget["m31"]).toHaveLength(7);
    expect(out1.failedTargets[0]).toMatchObject({
      targetId: "m31",
      completedWindows: 7,
      totalWindows: 8,
      errorKind: "upstream",
    });

    const saved = await getSessionTaskStates(fourHourSession, [target]);
    expect(saved.completedWindows).toBe(7);

    const submit2 = vi.fn<PredictApi["submit"]>().mockResolvedValue({ ok: true, taskId: "win-7-retry" });
    const status2 = vi.fn<PredictApi["status"]>().mockResolvedValue({
      state: "success",
      passes: [{ ...pass, noradId: 40007, startMs: T0 + 7 * 30 * 60_000, endMs: T0 + 7 * 30 * 60_000 + 5000 }],
      totalSatellites: 1,
      sampleCount: 5,
      retrievedAt: Date.now(),
    });

    const p2 = fetchLivePredictions(
      fourHourSession,
      [target],
      { submit: submit2, status: status2 },
      () => {},
      new AbortController().signal,
      {
        savedTasks: saved.records,
        initialPollMs: 10,
        onTaskUpdate: (u) => saveWindowTaskState({ mode: "live", session: fourHourSession, ...u }),
      },
    );
    await vi.runAllTimersAsync();
    const out2 = await p2;

    expect(submit2).toHaveBeenCalledTimes(1);
    expect(status2).toHaveBeenCalledTimes(1);
    expect(out2.completedTargetIds).toEqual(["m31"]);
    expect(out2.passesByTarget["m31"]).toHaveLength(8);
    expect(out2.stats.resumedJobs).toBe(7);
  });

  it("marks unavailable/expired saved task IDs explicitly so the next retry submits a fresh task", async () => {
    const { fetchLivePredictions } = await import("@/lib/orbitguard/predict");
    const { saveWindowTaskState, getWindowTaskState, _clearMemorySnapshotCacheForTests } = await import("@/lib/orbitguard/cache");
    _clearMemorySnapshotCacheForTests();

    const expiredId = "99999999-9999-9999-9999-999999999999";
    await saveWindowTaskState({
      mode: "live",
      session,
      target,
      windowStartMs: T0,
      durationSec: 1200,
      taskId: expiredId,
      status: "pending",
      upstreamStatus: "PENDING",
      submittedAt: Date.now() - 5000,
    });

    const submit = vi.fn<PredictApi["submit"]>();
    const status = vi.fn<PredictApi["status"]>().mockResolvedValue({
      state: "failed",
      error: "Task expired or no longer available.",
      errorKind: "unavailable",
      taskUnavailable: true,
    });

    const updates: string[] = [];
    const saved = await getWindowTaskState(session, target, T0, 1200);
    const p1 = fetchLivePredictions(
      session,
      [target],
      { submit, status },
      () => {},
      new AbortController().signal,
      {
        savedTasks: saved ? [saved] : [],
        initialPollMs: 10,
        onTaskUpdate: (u) => {
          updates.push(`${u.status}:${u.taskId}`);
          return saveWindowTaskState({ mode: "live", session, ...u });
        },
      },
    );
    await vi.runAllTimersAsync();
    const out1 = await p1;

    expect(submit).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledTimes(1);
    expect(updates).toContain("expired:null");
    expect(out1.failedTargets[0]?.errorKind).toBe("unavailable");
    expect(out1.tasks[0]?.taskId).toBeNull();

    const refreshed = await getWindowTaskState(session, target, T0, 1200);
    expect(refreshed?.status).toBe("expired");
    expect(refreshed?.taskId).toBeNull();
  });

  it("persists a late-arriving submitted taskId when cancelled mid-flight without claiming completion", async () => {
    const { fetchLivePredictions } = await import("@/lib/orbitguard/predict");
    const controller = new AbortController();
    const taskId = "late-submit-task-id-0001";
    const updates: Array<{ status: string; taskId: string | null }> = [];
    const progress: Progress[] = [];

    const submit = vi.fn<PredictApi["submit"]>().mockImplementation(async () => {
      controller.abort();
      return { ok: true, taskId };
    });
    const status = vi.fn<PredictApi["status"]>();

    const p = fetchLivePredictions(
      session,
      [target],
      { submit, status },
      (prog) => progress.push(prog),
      controller.signal,
      {
        initialPollMs: 10,
        onTaskUpdate: (u) => {
          updates.push({ status: u.status, taskId: u.taskId });
        },
      },
    );
    await vi.runAllTimersAsync();
    const out = await p;

    expect(out.cancelled).toBe(true);
    expect(out.completedTargetIds).toEqual([]);
    expect(status).not.toHaveBeenCalled();
    expect(updates).toContainEqual({ status: "pending", taskId });
    expect(progress.at(-1)?.label).toBe("Cancelled");
  });

  it("never reverts a late-arriving completed window to pending during cancellation", async () => {
    const { fetchLivePredictions } = await import("@/lib/orbitguard/predict");
    const controller = new AbortController();
    const taskId = "late-complete-task-id-0001";
    const updates: Array<{ status: string; taskId: string | null }> = [];

    const submit = vi.fn<PredictApi["submit"]>().mockResolvedValue({ ok: true, taskId });
    const status = vi.fn<PredictApi["status"]>().mockImplementation(async () => {
      controller.abort();
      return { state: "success", passes: [pass], totalSatellites: 1, sampleCount: 9, retrievedAt: Date.now() };
    });

    const p = fetchLivePredictions(
      session,
      [target],
      { submit, status },
      () => {},
      controller.signal,
      {
        initialPollMs: 10,
        onTaskUpdate: (u) => {
          updates.push({ status: u.status, taskId: u.taskId });
        },
      },
    );
    await vi.runAllTimersAsync();
    const out = await p;

    expect(out.cancelled).toBe(true);
    expect(out.completedTargetIds).toEqual([]);
    expect(updates.at(-1)).toEqual({ status: "completed", taskId });
  });
});
