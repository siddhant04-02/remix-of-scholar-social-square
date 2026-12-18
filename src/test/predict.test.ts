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
    expect(progress.map((p) => p.label)).toContain("Waiting for SatChecker: Andromeda Galaxy");
    expect(progress.at(-1)?.label).toBe("Received predictions for Andromeda Galaxy");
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

  it("times out instead of polling forever", async () => {
    const submit = vi.fn<PredictApi["submit"]>().mockResolvedValue({ ok: true, taskId: "acee1417-2d11-4101-bdda-e3c21f091c3d" });
    const status = vi.fn<PredictApi["status"]>().mockResolvedValue({ state: "pending" });
    const promise = fetchLivePasses(session, [target], { submit, status }, () => {}, new AbortController().signal);
    const assertion = expect(promise).rejects.toThrow(/within 8 minutes/);
    await vi.runAllTimersAsync();
    await assertion;
    expect(status.mock.calls.length).toBeGreaterThan(100);
  });
});
