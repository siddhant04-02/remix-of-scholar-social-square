import { useMemo } from "react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { formatTime } from "@/lib/orbitguard/time";
import type { PlanResult } from "@/lib/orbitguard/types";
import { createAltitudeCache } from "@/lib/orbitguard/visibility";

const SERIES_COLORS = [
  "#70d5e8",
  "#d8a65b",
  "#a6ddf7",
  "#6bbf90",
  "#cbd5e1",
  "#d97374",
];

const SAMPLE_STEP_MIN = 5;

export function VisibilityChart({ plan }: { plan: PlanResult }) {
  const { sessionStartMs, sessionEndMs, timezone, minAltitude } = plan.session;

  const data = useMemo(() => {
    const cache = createAltitudeCache(plan.session);
    const stepMs = SAMPLE_STEP_MIN * 60_000;
    const rows: Record<string, string | number>[] = [];
    for (let t = sessionStartMs; t <= sessionEndMs; t += stepMs) {
      const row: Record<string, string | number> = {
        timeMs: t,
        label: formatTime(t, timezone),
      };
      for (const target of plan.targets) {
        row[target.id] = Number(cache.altitudeAt(target.ra, target.dec, t).toFixed(2));
      }
      rows.push(row);
    }
    return rows;
  }, [plan.session, plan.targets, sessionStartMs, sessionEndMs, timezone]);

  if (plan.targets.length === 0 || data.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        No target visibility data to display for this plan.
      </p>
    );
  }

  return (
    <div className="h-[340px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 12, right: 20, left: 0, bottom: 8 }}>
          <CartesianGrid stroke="#283545" strokeDasharray="3 4" strokeOpacity={0.55} />
          <XAxis
            dataKey="label"
            stroke="#516176"
            tick={{ fill: "#aeb9c8", fontSize: 11, fontFamily: "IBM Plex Mono, monospace" }}
            minTickGap={28}
          />
          <YAxis
            domain={[0, 90]}
            ticks={[0, 15, 30, 45, 60, 75, 90]}
            stroke="#516176"
            tickFormatter={(v) => `${v}°`}
            tick={{ fill: "#aeb9c8", fontSize: 11, fontFamily: "IBM Plex Mono, monospace" }}
            width={42}
          />
          <Tooltip
            contentStyle={{
              backgroundColor: "#0b101a",
              borderColor: "#283545",
              borderRadius: "4px",
              fontSize: "12px",
              color: "#e8edf4",
            }}
            labelStyle={{
              color: "#e8edf4",
              fontFamily: "IBM Plex Mono, monospace",
              marginBottom: "4px",
            }}
            formatter={(val, name) => [
              typeof val === "number" ? `${val.toFixed(1)}°` : String(val),
              String(name),
            ]}
          />
          <Legend
            wrapperStyle={{
              fontSize: "11px",
              paddingTop: "10px",
              fontFamily: "IBM Plex Mono, monospace",
              color: "#aeb9c8",
            }}
          />
          <ReferenceLine
            y={minAltitude}
            stroke="#d8a65b"
            strokeDasharray="5 4"
            strokeWidth={1.2}
            label={{
              value: `MIN ${minAltitude}°`,
              position: "insideTopRight",
              fill: "#d8a65b",
              fontSize: 10,
              fontFamily: "IBM Plex Mono, monospace",
            }}
          />
          {plan.targets.map((t, idx) => (
            <Line
              key={t.id}
              type="monotone"
              dataKey={t.id}
              name={t.name}
              stroke={SERIES_COLORS[idx % SERIES_COLORS.length]}
              strokeWidth={1.8}
              dot={false}
              activeDot={{ r: 3.5 }}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
