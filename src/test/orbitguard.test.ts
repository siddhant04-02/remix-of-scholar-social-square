import { describe, expect, it } from "vitest";

import { generateDemoPasses } from "@/lib/orbitguard/demo";
import { countOverlappingPasses, groupSamplesIntoPasses, mergePasses, type PositionSample } from "@/lib/orbitguard/passes";
import { assemblePlan } from "@/lib/orbitguard/plan";
import { buildOptimizedSchedule, buildOriginalSchedule, computeMetrics } from "@/lib/orbitguard/scheduler";
import { utcMsToJulianDate, zonedToUtcMs } from "@/lib/orbitguard/time";
import type { Candidate, ResolvedSession, SatPass, Target } from "@/lib/orbitguard/types";
import { resolveInputs, validateTargetDraft } from "@/lib/orbitguard/validation";
import { targetAltitude } from "@/lib/orbitguard/visibility";

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 9, 13, 0);

const target = (id: string, priority: Target["priority"], durationMin = 20): Target => ({
  id,
  name: id,
  ra: 10,
  dec: 40,
  durationMin,
  priority,
});

const slot = (startMin: number, lenMin: number, interference: number, visible = true): Candidate => ({
  startMs: T0 + startMin * MIN,
  endMs: T0 + (startMin + lenMin) * MIN,
  minAlt: visible ? 50 : 5,
  maxAlt: visible ? 60 : 10,
  visible,
  interference,
});

const ctx = { minAltitude: 30, sessionStartMs: T0, sessionEndMs: T0 + 120 * MIN };

const sample = (noradId: number, sec: number, angle = 0.1): PositionSample => ({
  noradId,
  name: `SAT ${noradId}`,
  timeMs: T0 + sec * 1000,
  ra: 1,
  dec: 1,
  altitude: 40,
  azimuth: 10,
  rangeKm: 500,
  angle,
  epoch: null,
  source: null,
});

describe("time conversion", () => {
  it("converts Asia/Kolkata local time to UTC", () => {
    expect(zonedToUtcMs("2026-12-09", "19:00", "Asia/Kolkata")).toBe(Date.UTC(2026, 11, 9, 13, 30));
  });
  it("accounts for daylight saving time", () => {
    expect(zonedToUtcMs("2026-07-01", "22:00", "America/New_York")).toBe(Date.UTC(2026, 6, 2, 2, 0));
    expect(zonedToUtcMs("2026-01-15", "22:00", "America/New_York")).toBe(Date.UTC(2026, 0, 16, 3, 0));
  });
  it("converts UTC to Julian Date", () => {
    expect(utcMsToJulianDate(Date.UTC(2000, 0, 1, 12, 0))).toBe(2451545.0);
  });
});

describe("target visibility", () => {
  it("puts Polaris near the observer's latitude in altitude", () => {
    const alt = targetAltitude(37.9546, 89.2641, { latitude: 32.78, longitude: 78.96, elevation: 4500 }, T0);
    expect(Math.abs(alt - 32.78)).toBeLessThan(1.2);
  });
  it("keeps a far-southern target below the horizon from a northern site", () => {
    const alt = targetAltitude(80, -80, { latitude: 32.78, longitude: 78.96, elevation: 4500 }, T0);
    expect(alt).toBeLessThan(0);
  });
  it("gives different altitudes for different observatories", () => {
    const a = targetAltitude(83.8221, -5.3911, { latitude: 32.78, longitude: 78.96, elevation: 0 }, T0);
    const b = targetAltitude(83.8221, -5.3911, { latitude: -30.24, longitude: -70.74, elevation: 0 }, T0);
    expect(Math.abs(a - b)).toBeGreaterThan(5);
  });
});

describe("pass events", () => {
  it("counts consecutive samples of one satellite as one pass", () => {
    const passes = groupSamplesIntoPasses([sample(1, 0), sample(1, 1), sample(1, 2), sample(2, 1)]);
    expect(passes).toHaveLength(2);
    expect(passes.find((p) => p.noradId === 1)?.sampleCount).toBe(3);
  });
  it("splits samples separated by a long gap into separate passes", () => {
    expect(groupSamplesIntoPasses([sample(1, 0), sample(1, 1), sample(1, 600)])).toHaveLength(2);
  });
  it("joins a pass that was split across request windows", () => {
    const a = groupSamplesIntoPasses([sample(1, 0), sample(1, 1)]);
    const b = groupSamplesIntoPasses([sample(1, 2), sample(1, 3)]);
    expect(mergePasses([...a, ...b])).toHaveLength(1);
  });
  it("counts only passes overlapping the interval", () => {
    const passes = groupSamplesIntoPasses([sample(1, 10), sample(2, 700), sample(3, 5000)]);
    expect(countOverlappingPasses(passes, T0, T0 + 20 * MIN)).toBe(2);
  });
});

describe("scheduler", () => {
  it("picks the interval with the fewest predicted passes and records decision factors", () => {
    const t = target("a", "High");
    const { schedule, explanations, decisionFactors } = buildOptimizedSchedule(
      [t],
      { a: [slot(0, 20, 5), slot(5, 20, 1), slot(10, 20, 3)] },
      ctx,
    );
    expect(schedule.blocks[0]?.startMs).toBe(T0 + 5 * MIN);
    expect(schedule.totalInterference).toBe(1);
    expect(decisionFactors["a"]?.crossings.influenced).toBe(true);
    expect(decisionFactors["a"]?.altitude.influenced).toBe(false);
    expect(decisionFactors["a"]?.duration.influenced).toBe(true);
    expect(explanations["a"]).toMatch(/duration \(20 min\)/i);
    expect(explanations["a"]).toMatch(/Scientific priority \(High/i);
  });
  it("prefers the earlier interval on a tie", () => {
    const t = target("a", "High");
    const { schedule } = buildOptimizedSchedule([t], { a: [slot(0, 20, 2), slot(5, 20, 1), slot(30, 20, 1)] }, ctx);
    expect(schedule.blocks[0]?.startMs).toBe(T0 + 5 * MIN);
  });
  it("lets Critical choose before High and Flexible", () => {
    const flex = target("flex", "Flexible");
    const crit = target("crit", "Critical");
    const same = [slot(0, 20, 0), slot(20, 20, 4)];
    const { schedule } = buildOptimizedSchedule([flex, crit], { flex: same, crit: same }, ctx);
    expect(schedule.blocks.find((b) => b.targetId === "crit")?.startMs).toBe(T0);
    expect(schedule.blocks.find((b) => b.targetId === "flex")?.startMs).toBe(T0 + 20 * MIN);
  });
  it("never overlaps observation blocks", () => {
    const ts = [target("a", "Critical"), target("b", "High"), target("c", "Flexible")];
    const cands = [slot(0, 20, 0), slot(5, 20, 0), slot(10, 20, 0), slot(20, 20, 1), slot(40, 20, 2)];
    for (const s of [
      buildOptimizedSchedule(ts, { a: cands, b: cands, c: cands }, ctx).schedule,
      buildOriginalSchedule(ts, { a: cands, b: cands, c: cands }, ctx),
    ]) {
      expect(s.blocks).toHaveLength(3);
      for (let i = 1; i < s.blocks.length; i++) {
        expect(s.blocks[i]!.startMs).toBeGreaterThanOrEqual(s.blocks[i - 1]!.endMs);
      }
    }
  });
  it("ignores intervals below the minimum altitude and marks altitude as influential", () => {
    const t = target("a", "High");
    const { schedule, decisionFactors } = buildOptimizedSchedule(
      [t],
      { a: [slot(0, 20, 0, false), slot(5, 20, 7)] },
      ctx,
    );
    expect(schedule.blocks[0]?.startMs).toBe(T0 + 5 * MIN);
    expect(decisionFactors["a"]?.altitude.influenced).toBe(true);
    expect(decisionFactors["a"]?.altitude.summary).toMatch(/Excluded 1 of 2/);
  });
  it("reports why a target could not be scheduled", () => {
    const ts = [target("a", "Critical"), target("b", "High"), target("low", "High")];
    const { schedule } = buildOptimizedSchedule(
      ts,
      { a: [slot(0, 20, 0)], b: [slot(5, 20, 0)], low: [slot(0, 20, 0, false)] },
      ctx,
    );
    expect(schedule.blocks).toHaveLength(1);
    expect(schedule.unscheduled.find((u) => u.targetId === "b")?.reason).toMatch(/overlap/);
    expect(schedule.unscheduled.find((u) => u.targetId === "low")?.reason).toMatch(/minimum altitude/);
  });
  it("keeps the original order in the baseline schedule", () => {
    const ts = [target("flex", "Flexible"), target("crit", "Critical")];
    const same = [slot(0, 20, 4), slot(20, 20, 0)];
    const s = buildOriginalSchedule(ts, { flex: same, crit: same }, ctx);
    expect(s.blocks.find((b) => b.targetId === "flex")?.startMs).toBe(T0);
    expect(s.totalInterference).toBe(4);
  });
  it("gives no percentage when the original schedule has zero events", () => {
    const empty = { blocks: [], unscheduled: [], totalInterference: 0 };
    expect(computeMetrics(1, empty, empty).reductionPct).toBeNull();
    expect(computeMetrics(1, { ...empty, totalInterference: 8 }, { ...empty, totalInterference: 2 }).reductionPct).toBe(75);
  });
});

describe("validation", () => {
  const base = {
    observatoryName: "",
    latitude: "32.78",
    longitude: "78.96",
    elevation: "4500",
    timezone: "Asia/Kolkata",
    date: "2026-12-09",
    startTime: "18:30",
    endTime: "22:30",
    endsNextDay: false,
    minAltitude: "30",
    dataSource: "any" as const,
    telescopeName: "",
    fovRadius: "0.5",
    bufferMin: "0",
    targets: [target("a", "High")],
  };
  it("accepts a valid plan and converts the session to UTC", () => {
    const r = resolveInputs(base);
    expect(r.errors).toEqual({});
    expect(r.session?.sessionStartMs).toBe(Date.UTC(2026, 11, 9, 13, 0));
  });
  it("rejects out-of-range coordinates, bad timezone, bad FOV and an empty queue", () => {
    const r = resolveInputs({ ...base, latitude: "95", longitude: "-190", timezone: "Mars/Olympus", fovRadius: "0", targets: [] });
    expect(Object.keys(r.errors).sort()).toEqual(["fovRadius", "latitude", "longitude", "targets", "timezone"]);
    expect(r.session).toBeNull();
  });
  it("rejects an end time before the start time unless it ends the next day", () => {
    expect(resolveInputs({ ...base, endTime: "02:00" }).errors["endTime"]).toBeDefined();
    expect(resolveInputs({ ...base, endTime: "02:00", endsNextDay: true }).errors).toEqual({});
  });
  it("rejects an observation longer than the session", () => {
    expect(resolveInputs({ ...base, targets: [target("a", "High", 600)] }).errors["targets"]).toBeDefined();
  });
  it("rejects invalid target values", () => {
    const e = validateTargetDraft({ name: "", ra: "400", dec: "-95", durationMin: "0", priority: "High" });
    expect(Object.keys(e).sort()).toEqual(["dec", "durationMin", "name", "ra"]);
  });
});

describe("demo mode", () => {
  const session: ResolvedSession = {
    observatoryName: "",
    telescopeName: "",
    latitude: 32.78,
    longitude: 78.96,
    elevation: 4500,
    timezone: "Asia/Kolkata",
    date: "2026-12-09",
    sessionStartMs: T0,
    sessionEndMs: T0 + 240 * MIN,
    minAltitude: 30,
    fovRadius: 0.5,
    bufferMin: 0,
    dataSource: "any",
  };
  const andromeda: Target = { id: "m31", name: "Andromeda Galaxy", ra: 10.6847, dec: 41.2688, durationMin: 20, priority: "Critical" };
  it("only uses synthetic identifiers, no orbital epoch, and null illumination", () => {
    const passes: SatPass[] = generateDemoPasses(andromeda, session);
    expect(passes.length).toBeGreaterThan(5);
    expect(
      passes.every(
        (p) =>
          /^DEMO-SAT-\d{3}$/.test(p.name) &&
          p.noradId === null &&
          p.epoch === null &&
          p.illuminated === null,
      ),
    ).toBe(true);
  });
  it("builds a full plan with decision factors in which the recommendation is never worse than the original for one target", () => {
    const plan = assemblePlan(session, [andromeda], { m31: generateDemoPasses(andromeda, session) }, "demo", T0);
    expect(plan.mode).toBe("demo");
    expect(plan.optimized.blocks).toHaveLength(1);
    expect(plan.metrics.optimizedEvents).toBeLessThanOrEqual(plan.metrics.originalEvents);
    expect(plan.decisionFactors?.["m31"]).toBeDefined();
  });
});
