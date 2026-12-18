import { formatDateTime, formatUtc } from "./time";
import type { PlanResult, Schedule } from "./types";

const cell = (v: string | number) => {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function scheduleToCsv(plan: PlanResult, schedule: Schedule, label: string): string {
  const tz = plan.session.timezone;
  const rows: (string | number)[][] = [
    [
      "schedule",
      "data_mode",
      "target",
      "priority",
      "ra_deg",
      "dec_deg",
      "duration_min",
      "status",
      "start_utc",
      "end_utc",
      `start_local (${tz})`,
      `end_local (${tz})`,
      "predicted_satellite_pass_events",
      "min_target_altitude_deg",
      "max_target_altitude_deg",
      "note",
    ],
  ];
  const baseMode =
    plan.mode === "demo"
      ? "DEMO DATA (synthetic satellite data)"
      : plan.dataOrigin === "snapshot"
        ? `SatChecker snapshot (retrieved ${formatUtc(plan.retrievedAt)})`
        : "live SatChecker";
  const mode = plan.isPartial ? `${baseMode} — PARTIAL PLAN` : baseMode;
  for (const b of schedule.blocks) {
    const t = plan.targets.find((x) => x.id === b.targetId);
    if (!t) continue;
    rows.push([
      label,
      mode,
      t.name,
      t.priority,
      t.ra,
      t.dec,
      t.durationMin,
      "scheduled",
      formatUtc(b.startMs),
      formatUtc(b.endMs),
      formatDateTime(b.startMs, tz),
      formatDateTime(b.endMs, tz),
      b.interference,
      b.minAlt.toFixed(2),
      b.maxAlt.toFixed(2),
      label === "recommended" ? (plan.explanations[t.id] ?? "") : "",
    ]);
  }
  for (const u of schedule.unscheduled) {
    const t = plan.targets.find((x) => x.id === u.targetId);
    if (!t) continue;
    rows.push([
      label,
      mode,
      t.name,
      t.priority,
      t.ra,
      t.dec,
      t.durationMin,
      "unscheduled",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      u.reason,
    ]);
  }
  return rows.map((r) => r.map(cell).join(",")).join("\n") + "\n";
}

export function downloadCsv(filename: string, csv: string) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
