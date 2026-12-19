import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FovRequest } from "@/lib/orbitguard/types";
import { fetchFovTask, submitFovTask } from "@/lib/satchecker.server";

const TASK_ID = "acee1417-2d11-4101-bdda-e3c21f091c3d";
const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(body: unknown, status = 200): Response {
  return { status, json: async () => body } as unknown as Response;
}

const request: FovRequest = {
  latitude: 32.7794,
  longitude: 78.9642,
  elevation: 4500,
  startTimeJd: 2461384.04166667,
  durationSec: 900,
  ra: 10.6847,
  dec: 41.2688,
  fovRadius: 2,
  dataSource: "any",
};

const position = {
  altitude: 75.96916954,
  angle: 1.2,
  azimuth: 58.30740168,
  date_time: "2026-12-09 13:14:30 UTC",
  dec: 39.07460782,
  julian_date: 2461384.05174763,
  orbital_data_epoch: "2026-12-08 08:08:29 UTC",
  orbital_data_source: "omm",
  ra: 10.96550598,
  range_km: 836.85307264,
};

function successBody(satellites: unknown, samples = 1, satelliteCount = 1) {
  return {
    status: "SUCCESS",
    source: "IAU CPS SatChecker",
    version: "1.9.0",
    data: {
      satellites,
      total_position_results: samples,
      total_satellites: satelliteCount,
    },
  };
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SatChecker submission", () => {
  it("uses the documented URL and preserves every request parameter", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ status: "PENDING", task_id: TASK_ID }));

    await expect(submitFovTask(request)).resolves.toMatchObject({ ok: true, taskId: TASK_ID });

    const rawUrl = fetchMock.mock.calls[0]?.[0];
    expect(typeof rawUrl).toBe("string");
    const url = new URL(String(rawUrl));
    expect(`${url.origin}${url.pathname}`).toBe("https://satchecker.cps.iau.org/fov/satellite-passes/");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      latitude: "32.7794",
      longitude: "78.9642",
      elevation: "4500",
      start_time_jd: "2461384.04166667",
      duration: "900",
      ra: "10.6847",
      dec: "41.2688",
      fov_radius: "2",
      group_by: "satellite",
      illuminated_only: "true",
      include_orbital_data: "true",
      data_source: "any",
      before_only: "true",
      async: "true",
    });
  });

  it("returns the provider error for a rejected request", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ message: "Invalid observation window" }, 400));
    await expect(submitFovTask(request)).resolves.toMatchObject({
      ok: false,
      error: "Invalid observation window",
      errorKind: "upstream",
    });
  });

  it("rejects a successful HTTP response that has no task id", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ status: "PENDING" }));
    const result = await submitFovTask(request);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/could not read/);
  });

  it("rejects a malformed task id on submission", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ status: "PENDING", task_id: "../../etc/passwd" }));
    const result = await submitFovTask(request);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/could not read/);
  });

  it("returns a timeout error without blocking the RPC with internal retries", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = new Error("Timed out");
    err.name = "TimeoutError";
    fetchMock.mockRejectedValue(err);
    await expect(submitFovTask(request)).resolves.toMatchObject({
      ok: false,
      error: "SatChecker did not answer in time.",
      errorKind: "timeout",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });

  it("supports explicit retry when calling getJson directly", async () => {
    const { getJson } = await import("@/lib/satchecker.server");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = new Error("Timed out");
    err.name = "TimeoutError";
    fetchMock
      .mockRejectedValueOnce(err)
      .mockResolvedValueOnce(jsonResponse({ status: "PENDING", task_id: TASK_ID }));
    await expect(
      getJson("https://satchecker.cps.iau.org/test", { retries: 1, retryDelayMs: 0 }),
    ).resolves.toMatchObject({ status: 200, body: { status: "PENDING", task_id: TASK_ID } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    warnSpy.mockRestore();
  });
});

describe("SatChecker task results", () => {
  it("keeps real in-radius samples and their orbital provenance", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        successBody(
          {
            "COSMOS 1275 DEB (42200)": {
              name: "COSMOS 1275 DEB",
              norad_id: 42200,
              orbital_data: { epoch: "2026-12-08 08:08:29 UTC", source: "spacetrack" },
              positions: [position, { ...position, angle: 2.2, date_time: "2026-12-09 13:14:31 UTC" }],
            },
          },
          2,
        ),
      ),
    );

    const result = await fetchFovTask(TASK_ID, 2);
    expect(result.state).toBe("success");
    if (result.state !== "success") return;
    expect(result.sampleCount).toBe(1);
    expect(result.totalSatellites).toBe(1);
    expect(result.passes).toHaveLength(1);
    expect(result.passes[0]).toMatchObject({
      noradId: 42200,
      name: "COSMOS 1275 DEB",
      epoch: "2026-12-08 08:08:29 UTC",
      source: "spacetrack",
      angle: 1.2,
      illuminated: true,
    });
  });

  it("accepts a valid response with no predicted events", async () => {
    fetchMock.mockResolvedValue(jsonResponse(successBody({}, 0, 0)));
    const result = await fetchFovTask(TASK_ID, 2);
    expect(result).toMatchObject({ state: "success", passes: [], sampleCount: 0, totalSatellites: 0 });
  });

  it.each([
    ["a position with no valid time", successBody({ SAT: { positions: [{ angle: 0.2 }] } })],
    ["a position with a negative angle", successBody({ SAT: { positions: [{ ...position, angle: -0.5 }] } })],
    ["reported positions missing from the result", successBody({}, 1, 0)],
    ["a satellite count that disagrees with the data", successBody({}, 0, 1)],
  ])("rejects invalid data: %s", async (_label, body) => {
    fetchMock.mockResolvedValue(jsonResponse(body));
    const result = await fetchFovTask(TASK_ID, 2);
    expect(result.state).toBe("failed");
    if (result.state === "failed") expect(result.error).toMatch(/invalid satellite prediction data/);
  });

  it("rejects an invalid task id before making a network request", async () => {
    const result = await fetchFovTask("not-a-valid-id/../../secret", 2);
    expect(result).toEqual({
      state: "failed",
      error: "Invalid SatChecker task identifier.",
      errorKind: "unavailable",
      taskUnavailable: true,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps pending tasks pending and surfaces failed tasks", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ status: "PENDING" }))
      .mockResolvedValueOnce(jsonResponse({ status: "FAILURE", message: "Orbital propagation failed" }, 200));
    await expect(fetchFovTask(TASK_ID, 2)).resolves.toMatchObject({
      state: "pending",
      upstreamStatus: "PENDING",
      progressPct: null,
      message: null,
    });
    await expect(fetchFovTask(TASK_ID, 2)).resolves.toMatchObject({
      state: "failed",
      upstreamStatus: "FAILURE",
      error: "Orbital propagation failed",
      errorKind: "upstream",
    });
  });

  it("handles PROGRESS state and extracts percentage from progress or meta fields", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ status: "PROGRESS", progress: 0.45 }))
      .mockResolvedValueOnce(jsonResponse({ task_status: "PROGRESS", meta: { current: 3, total: 4, status: "Propagating" } }));
    await expect(fetchFovTask(TASK_ID, 2)).resolves.toMatchObject({
      state: "pending",
      upstreamStatus: "PROGRESS",
      progressPct: 45,
      message: null,
    });
    await expect(fetchFovTask(TASK_ID, 2)).resolves.toMatchObject({
      state: "pending",
      upstreamStatus: "PROGRESS",
      progressPct: 75,
      message: "Propagating",
    });
  });

  it("supports result wrapper, array-wrapped satellites, and captures API version metadata", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          status: "SUCCESS",
          source: "IAU CPS SatChecker",
          version: "1.9.1",
          result: [
            {
              name: "STARLINK-1001",
              norad_id: 44713,
              orbital_data: { epoch: "2026-12-08 08:08:29 UTC", source: "celestrak" },
              positions: [position],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ status: "SUCCESS", result: [] }));

    const r1 = await fetchFovTask(TASK_ID, 2);
    expect(r1.state).toBe("success");
    if (r1.state === "success") {
      expect(r1.apiVersion).toBe("1.9.1");
      expect(r1.providerSource).toBe("IAU CPS SatChecker");
      expect(r1.totalSatellites).toBe(1);
      expect(r1.passes[0]?.noradId).toBe(44713);
    }

    const r2 = await fetchFovTask(TASK_ID, 2);
    expect(r2).toMatchObject({ state: "success", passes: [], totalSatellites: 0, sampleCount: 0 });
  });

  it.each([
    ["missing data/result payload", { status: "SUCCESS" }],
    ["unrecognised object wrapper", { status: "SUCCESS", data: { unrelated: true } }],
    ["malformed array item", { status: "SUCCESS", data: [{ bad: true }] }],
  ])("rejects malformed SUCCESS payloads: %s", async (_label, body) => {
    fetchMock.mockResolvedValue(jsonResponse(body));
    const result = await fetchFovTask(TASK_ID, 2);
    expect(result.state).toBe("failed");
    if (result.state === "failed") expect(result.error).toMatch(/invalid satellite prediction data/);
  });

  it("gives a helpful error for an unknown task state", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ status: "SOMETHING_NEW" }));
    const result = await fetchFovTask(TASK_ID, 2);
    expect(result.state).toBe("failed");
    if (result.state === "failed") {
      expect(result.error).toMatch(/unknown task state/);
      expect(result.errorKind).toBe("upstream");
    }
  });

  it("marks HTTP 404 and 410 task-status responses as unavailable/expired", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ message: "Task not found" }, 404))
      .mockResolvedValueOnce(jsonResponse({ message: "Task expired" }, 410));

    const r404 = await fetchFovTask(TASK_ID, 2);
    expect(r404).toMatchObject({ state: "failed", errorKind: "unavailable", taskUnavailable: true });

    const r410 = await fetchFovTask(TASK_ID, 2);
    expect(r410).toMatchObject({ state: "failed", errorKind: "unavailable", taskUnavailable: true });
  });

  it("classifies poll timeouts as errorKind timeout", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = new Error("Timed out");
    err.name = "TimeoutError";
    fetchMock.mockRejectedValueOnce(err);

    const res = await fetchFovTask(TASK_ID, 2);
    expect(res).toMatchObject({
      state: "failed",
      error: "SatChecker did not answer in time.",
      errorKind: "timeout",
    });
    warnSpy.mockRestore();
  });

  it.each(["celestrak", "spacetrack", "any"] as const)(
    "forwards data_source=%s explicitly to /fov/satellite-passes/",
    async (dataSource) => {
      fetchMock.mockResolvedValueOnce(jsonResponse({ status: "PENDING", task_id: TASK_ID }));
      await submitFovTask({ ...request, dataSource });
      const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(url.searchParams.get("data_source")).toBe(dataSource);
    },
  );
});
