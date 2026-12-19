import { beforeEach, describe, expect, it } from "vitest";

import {
  _clearMemorySnapshotCacheForTests,
  getSessionSnapshots,
  getTargetSnapshot,
  saveTargetSnapshot,
  SNAPSHOT_TTL_MS,
} from "@/lib/orbitguard/cache";
import { generateDemoPasses } from "@/lib/orbitguard/demo";
import { assemblePlan } from "@/lib/orbitguard/plan";
import { buildCandidates } from "@/lib/orbitguard/scheduler";
import type { ResolvedSession, SatPass, Target } from "@/lib/orbitguard/types";
import { createAltitudeCache, targetAltitude } from "@/lib/orbitguard/visibility";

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
  sessionEndMs: T0 + 120 * MIN,
  minAltitude: 30,
  fovRadius: 1,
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

const realPass: SatPass = {
  noradId: 42200,
  name: "COSMOS 1275 DEB",
  startMs: T0 + 10 * MIN,
  endMs: T0 + 10 * MIN + 8000,
  sampleCount: 9,
  closestMs: T0 + 10 * MIN + 4000,
  ra: 10.96,
  dec: 39.07,
  altitude: 75.9,
  azimuth: 58.3,
  rangeKm: 837,
  angle: 0.8,
  epoch: "2026-12-08 08:08:29 UTC",
  source: "spacetrack",
  illuminated: true,
};

beforeEach(() => {
  _clearMemorySnapshotCacheForTests();
});

describe("prediction snapshot cache", () => {
  it("stores genuine live snapshots and matches only exact query parameters", async () => {
    const saved = await saveTargetSnapshot({
      mode: "live",
      session,
      target,
      passes: [realPass],
      totalSatellites: 1,
      sampleCount: 9,
      retrievedAt: T0,
      apiVersion: "1.9.1",
      providerSource: "IAU CPS SatChecker",
    });
    expect(saved).toBe(true);

    const hit = await getTargetSnapshot(session, target, T0 + 60_000);
    expect(hit).not.toBeNull();
    expect(hit?.apiVersion).toBe("1.9.1");
    expect(hit?.epochs).toEqual(["2026-12-08 08:08:29 UTC"]);
    expect(hit?.passes).toHaveLength(1);

    // Parameter mismatches must miss the cache.
    expect(await getTargetSnapshot({ ...session, fovRadius: 1.5 }, target, T0 + 60_000)).toBeNull();
    expect(await getTargetSnapshot({ ...session, latitude: 33.0 }, target, T0 + 60_000)).toBeNull();
    expect(await getTargetSnapshot({ ...session, dataSource: "celestrak" }, target, T0 + 60_000)).toBeNull();
    expect(await getTargetSnapshot({ ...session, sessionEndMs: session.sessionEndMs + MIN }, target, T0 + 60_000)).toBeNull();
    expect(await getTargetSnapshot(session, { ...target, ra: 11.0 }, T0 + 60_000)).toBeNull();
  });

  it("expires snapshots after the 30-minute freshness window", async () => {
    await saveTargetSnapshot({
      mode: "live",
      session,
      target,
      passes: [realPass],
      totalSatellites: 1,
      sampleCount: 9,
      retrievedAt: T0,
    });
    expect(await getTargetSnapshot(session, target, T0 + SNAPSHOT_TTL_MS - 1)).not.toBeNull();
    expect(await getTargetSnapshot(session, target, T0 + SNAPSHOT_TTL_MS)).toBeNull();
  });

  it("rejects Demo Mode and synthetic passes from entering the snapshot cache", async () => {
    const demoRejected = await saveTargetSnapshot({
      mode: "demo",
      session,
      target,
      passes: [realPass],
      totalSatellites: 1,
      sampleCount: 1,
      retrievedAt: T0,
    });
    expect(demoRejected).toBe(false);

    const syntheticPasses = generateDemoPasses(target, session);
    const syntheticRejected = await saveTargetSnapshot({
      mode: "live",
      session,
      target,
      passes: syntheticPasses,
      totalSatellites: syntheticPasses.length,
      sampleCount: syntheticPasses.length,
      retrievedAt: T0,
    });
    expect(syntheticRejected).toBe(false);

    const summary = await getSessionSnapshots(session, [target], T0 + 1000);
    expect(summary.matchedTargets).toBe(0);
    expect(summary.complete).toBe(false);
  });
});

describe("astronomy memoisation", () => {
  it("produces identical altitude values while reusing cached calculations across overlapping windows", () => {
    const cache = createAltitudeCache(session);
    const cachedCandidates = buildCandidates(target, [realPass], {
      sessionStartMs: session.sessionStartMs,
      sessionEndMs: session.sessionEndMs,
      minAltitude: session.minAltitude,
      bufferMin: session.bufferMin,
      altitudeAt: (ms) => cache.altitudeAt(target.ra, target.dec, ms),
    });
    const uncachedCandidates = buildCandidates(target, [realPass], {
      sessionStartMs: session.sessionStartMs,
      sessionEndMs: session.sessionEndMs,
      minAltitude: session.minAltitude,
      bufferMin: session.bufferMin,
      altitudeAt: (ms) => targetAltitude(target.ra, target.dec, session, ms),
    });

    expect(cachedCandidates).toEqual(uncachedCandidates);
    const stats = cache.stats();
    expect(stats.misses).toBe(121);
    expect(stats.hits).toBeGreaterThan(stats.misses);
  });

  it("preserves non-overlapping blocks and fair comparison in assemblePlan", () => {
    const targets: Target[] = [
      { id: "a", name: "A", ra: 10.6847, dec: 41.2688, durationMin: 20, priority: "Critical" },
      { id: "b", name: "B", ra: 56.75, dec: 24.1167, durationMin: 20, priority: "High" },
      { id: "c", name: "C", ra: 83.8221, dec: -5.3911, durationMin: 20, priority: "Flexible" },
    ];
    const passesByTarget = {
      a: [realPass],
      b: [{ ...realPass, startMs: T0 + 30 * MIN, endMs: T0 + 30 * MIN + 5000 }],
      c: [],
    };
    const plan = assemblePlan(session, targets, passesByTarget, "live", T0, {
      dataOrigin: "snapshot",
      isPartial: false,
      apiVersion: "1.9.1",
    });
    expect(plan.dataOrigin).toBe("snapshot");
    expect(plan.isPartial).toBe(false);
    expect(plan.apiVersion).toBe("1.9.1");
    for (const sched of [plan.original, plan.optimized]) {
      for (let i = 1; i < sched.blocks.length; i++) {
        expect(sched.blocks[i]!.startMs).toBeGreaterThanOrEqual(sched.blocks[i - 1]!.endMs);
      }
    }
  });
});

describe("persistent window task store", () => {
  it("persists and validates exact parameters for pending and completed window tasks", async () => {
    const {
      deleteWindowTaskState,
      getSessionTaskStates,
      getWindowTaskState,
      PENDING_TASK_TTL_MS,
      saveWindowTaskState,
    } = await import("@/lib/orbitguard/cache");

    const taskId = "44444444-4444-4444-4444-444444444444";
    const saved = await saveWindowTaskState({
      mode: "live",
      session: { ...session, dataSource: "celestrak" },
      target,
      windowStartMs: T0,
      durationSec: 1800,
      taskId,
      status: "pending",
      upstreamStatus: "PENDING",
      submittedAt: T0,
      updatedAt: T0,
    });
    expect(saved).toBe(true);

    const celestrakSession = { ...session, dataSource: "celestrak" as const };
    const hit = await getWindowTaskState(celestrakSession, target, T0, 1800, T0 + 1000);
    expect(hit).toMatchObject({ taskId, status: "pending", upstreamStatus: "PENDING" });

    // Mismatched config must miss.
    expect(await getWindowTaskState({ ...celestrakSession, dataSource: "any" }, target, T0, 1800, T0 + 1000)).toBeNull();
    expect(await getWindowTaskState({ ...celestrakSession, fovRadius: 2 }, target, T0, 1800, T0 + 1000)).toBeNull();
    expect(await getWindowTaskState({ ...celestrakSession, latitude: 33 }, target, T0, 1800, T0 + 1000)).toBeNull();
    expect(await getWindowTaskState(celestrakSession, { ...target, ra: 11 }, T0, 1800, T0 + 1000)).toBeNull();
    expect(await getWindowTaskState(celestrakSession, target, T0 + 1800_000, 1800, T0 + 1000)).toBeNull();

    // Pending tasks expire after PENDING_TASK_TTL_MS.
    expect(await getWindowTaskState(celestrakSession, target, T0, 1800, T0 + PENDING_TASK_TTL_MS - 1)).not.toBeNull();
    expect(await getWindowTaskState(celestrakSession, target, T0, 1800, T0 + PENDING_TASK_TTL_MS)).toBeNull();

    // Re-save and verify deleteWindowTaskState clears it.
    await saveWindowTaskState({
      mode: "live",
      session: celestrakSession,
      target,
      windowStartMs: T0,
      durationSec: 1800,
      taskId,
      status: "pending",
      submittedAt: T0,
      updatedAt: T0,
    });
    const summaryBefore = await getSessionTaskStates(celestrakSession, [target], T0 + 1000);
    expect(summaryBefore.pendingTasks).toHaveLength(1);
    expect(summaryBefore.totalExpectedWindows).toBe(2);
    await deleteWindowTaskState(celestrakSession, target, T0, 1800);
    const summaryAfter = await getSessionTaskStates(celestrakSession, [target], T0 + 1000);
    expect(summaryAfter.pendingTasks).toHaveLength(0);
  });

  it("keeps partial completed windows separate from complete target_snapshots and rejects demo/synthetic data", async () => {
    const { getSessionTaskStates, saveWindowTaskState } = await import("@/lib/orbitguard/cache");

    const demoSaved = await saveWindowTaskState({
      mode: "demo",
      session,
      target,
      windowStartMs: T0,
      durationSec: 1800,
      taskId: null,
      status: "completed",
      passes: [realPass],
      retrievedAt: T0,
    });
    expect(demoSaved).toBe(false);

    const syntheticSaved = await saveWindowTaskState({
      mode: "live",
      session,
      target,
      windowStartMs: T0,
      durationSec: 1800,
      taskId: null,
      status: "completed",
      passes: generateDemoPasses(target, session),
      retrievedAt: T0,
    });
    expect(syntheticSaved).toBe(false);

    // Save 1 of 4 windows as completed live data — must NOT create a complete target snapshot.
    const liveSaved = await saveWindowTaskState({
      mode: "live",
      session,
      target,
      windowStartMs: T0,
      durationSec: 3600,
      taskId: "55555555-5555-5555-5555-555555555555",
      status: "completed",
      passes: [realPass],
      totalSatellites: 1,
      sampleCount: 9,
      retrievedAt: T0,
    });
    expect(liveSaved).toBe(true);

    const taskSummary = await getSessionTaskStates(session, [target], T0 + 1000);
    expect(taskSummary.completedWindows).toBe(1);
    expect(taskSummary.totalExpectedWindows).toBe(2);

    const snapSummary = await getSessionSnapshots(session, [target], T0 + 1000);
    expect(snapSummary.matchedTargets).toBe(0);
    expect(snapSummary.complete).toBe(false);

    // Completed window data expires after SNAPSHOT_TTL_MS.
    const expiredSummary = await getSessionTaskStates(session, [target], T0 + SNAPSHOT_TTL_MS);
    expect(expiredSummary.completedWindows).toBe(0);
  });
});
