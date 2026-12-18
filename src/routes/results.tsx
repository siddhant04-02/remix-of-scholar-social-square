import { createFileRoute, Link } from "@tanstack/react-router";
import { Download, Telescope } from "lucide-react";

import { DemoBadge } from "@/components/orbitguard/AppShell";
import { useOrbitGuard } from "@/components/orbitguard/store";
import { EmptyState, EventCount, Metric, PageHeader, Panel, PriorityBadge } from "@/components/orbitguard/ui";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { downloadCsv, scheduleToCsv } from "@/lib/orbitguard/csv";
import { formatDateTime, formatTime, formatUtc } from "@/lib/orbitguard/time";
import type { PlanResult, Schedule } from "@/lib/orbitguard/types";

export const Route = createFileRoute("/results")({
  head: () => ({
    meta: [
      { title: "Plan Results — OrbitGuard" },
      {
        name: "description",
        content:
          "Compare the original observation schedule with the OrbitGuard recommendation and review predicted satellite pass events.",
      },
      { property: "og:title", content: "Plan Results — OrbitGuard" },
      {
        property: "og:description",
        content: "Original versus recommended observation schedule, with predicted satellite pass events.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Results,
});

function ScheduleTable({ plan, schedule, peak }: { plan: PlanResult; schedule: Schedule; peak: number }) {
  const tz = plan.session.timezone;
  return (
    <>
      <div className="overflow-x-auto rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Target</TableHead>
              <TableHead>Priority</TableHead>
              <TableHead>Start</TableHead>
              <TableHead>End</TableHead>
              <TableHead className="text-right">Predicted passes</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {schedule.blocks.map((b) => {
              const t = plan.targets.find((x) => x.id === b.targetId);
              if (!t) return null;
              return (
                <TableRow key={b.targetId}>
                  <TableCell className="font-medium text-foreground">{t.name}</TableCell>
                  <TableCell>
                    <PriorityBadge priority={t.priority} />
                  </TableCell>
                  <TableCell className="font-mono">{formatTime(b.startMs, tz)}</TableCell>
                  <TableCell className="font-mono">{formatTime(b.endMs, tz)}</TableCell>
                  <TableCell className="text-right">
                    <EventCount count={b.interference} peak={peak} />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      {schedule.unscheduled.map((u) => (
        <p key={u.targetId} className="mt-3 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm text-warning">
          <span className="font-semibold">
            {plan.targets.find((x) => x.id === u.targetId)?.name ?? "Target"} was not scheduled.
          </span>{" "}
          {u.reason}
        </p>
      ))}
    </>
  );
}

function Results() {
  const { hydrated, plan } = useOrbitGuard();
  if (!hydrated) return <p className="text-sm text-muted-foreground">Loading your plan…</p>;
  if (!plan) {
    return (
      <>
        <PageHeader title="Plan Results" subtitle="Your schedules appear here after you generate a plan." />
        <EmptyState
          icon={<Telescope className="size-8" />}
          title="No plan generated yet"
          text="Fill in the planner and press Generate Observation Plan."
          action={
            <Button asChild>
              <Link to="/planner">Create Night Plan</Link>
            </Button>
          }
        />
      </>
    );
  }
  const m = plan.metrics;
  const tz = plan.session.timezone;
  const peak = Math.max(0, ...plan.original.blocks.map((b) => b.interference), ...plan.optimized.blocks.map((b) => b.interference));
  const events = plan.targets.flatMap((t) => (plan.passesByTarget[t.id] ?? []).map((p) => ({ t, p })));
  const totalSamples = events.reduce((sum, { p }) => sum + p.sampleCount, 0);

  return (
    <>
      <PageHeader
        title="Plan Results"
        subtitle={`${plan.session.date}, ${formatTime(plan.session.sessionStartMs, tz)}–${formatTime(plan.session.sessionEndMs, tz)} (${tz}). Retrieved ${formatDateTime(plan.retrievedAt, tz)}.`}
        actions={plan.mode === "demo" ? <DemoBadge /> : undefined}
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <Metric label="Targets requested" value={m.requested} />
        <Metric label="Targets scheduled" value={m.scheduledOptimized} tone="success" />
        <Metric
          label="Predicted crossings, original"
          value={m.originalEvents}
          hint="Grouped crossing events, not confirmed streaks"
          tone="warning"
        />
        <Metric
          label="Predicted crossings, recommended"
          value={m.optimizedEvents}
          hint="Grouped crossing events, not confirmed streaks"
          tone="primary"
        />
        <Metric
          label="Relative reduction"
          value={m.reductionPct === null ? "–" : `${m.reductionPct.toFixed(0)}%`}
          hint={
            m.reductionPct === null
              ? "Not shown: baseline has zero predicted crossings"
              : "In predicted crossing events, not actual image contamination"
          }
        />
      </div>

      <Tabs defaultValue="compare" className="mt-6">
        <TabsList className="h-auto flex-wrap justify-start gap-1 bg-surface p-1">
          <TabsTrigger value="compare">Schedules</TabsTrigger>
          <TabsTrigger value="targets">Targets</TabsTrigger>
          <TabsTrigger value="events">Satellite events</TabsTrigger>
          <TabsTrigger value="export">Export</TabsTrigger>
        </TabsList>

        <TabsContent value="compare" className="mt-5 space-y-4">
          <p className="rounded-lg border border-border bg-surface/70 px-4 py-2.5 text-xs text-muted-foreground">
            Fair comparison: both schedules use the exact same{" "}
            {plan.mode === "demo" ? "DEMO DATA synthetic crossings" : "SatChecker crossing predictions"}
            , target durations, {plan.session.minAltitude}° minimum altitude check,{" "}
            {plan.session.bufferMin}-minute safety buffer, and {plan.slotStepMin}-minute start intervals.
            Counts show predicted crossings, not guaranteed image contamination.
          </p>
          <div className="grid gap-6 lg:grid-cols-2">
            <Panel title="Original schedule" description="Baseline: targets in entry order at their earliest eligible slot.">
              <ScheduleTable plan={plan} schedule={plan.original} peak={peak} />
            </Panel>
            <Panel title="OrbitGuard recommendation" description="Priority order, fewest predicted crossings per target." className="border-primary/50">
              <ScheduleTable plan={plan} schedule={plan.optimized} peak={peak} />
            </Panel>
          </div>
        </TabsContent>

        <TabsContent value="targets" className="mt-5 grid gap-4 lg:grid-cols-2">
          {plan.targets.map((t) => {
            const b = plan.optimized.blocks.find((x) => x.targetId === t.id);
            const factors = plan.decisionFactors?.[t.id];
            return (
              <Panel key={t.id} title={t.name} actions={<PriorityBadge priority={t.priority} />}>
                <dl className="grid grid-cols-2 gap-3 text-sm">
                  <div><dt className="text-muted-foreground">RA / Dec</dt><dd className="font-mono">{t.ra}°, {t.dec}°</dd></div>
                  <div><dt className="text-muted-foreground">Duration</dt><dd className="font-mono">{t.durationMin} min</dd></div>
                  <div><dt className="text-muted-foreground">Recommended window</dt><dd className="font-mono">{b ? `${formatTime(b.startMs, tz)}–${formatTime(b.endMs, tz)}` : "Not scheduled"}</dd></div>
                  <div><dt className="text-muted-foreground">Target altitude</dt><dd className="font-mono">{b ? `${b.minAlt.toFixed(1)}° to ${b.maxAlt.toFixed(1)}°` : "–"}</dd></div>
                  <div><dt className="text-muted-foreground">Predicted crossings</dt><dd className="font-mono">{b ? b.interference : "–"}</dd></div>
                  <div><dt className="text-muted-foreground">Relative crossing score</dt><dd className="font-mono">{b && b.relativeScore !== null ? b.relativeScore.toFixed(2) : "–"}</dd></div>
                </dl>
                {factors && (
                  <div className="mt-4 grid gap-2 sm:grid-cols-2">
                    {[
                      { label: "Predicted crossings", factor: factors.crossings },
                      { label: "Target altitude", factor: factors.altitude },
                      { label: "Observation duration", factor: factors.duration },
                      { label: "Scientific priority", factor: factors.priority },
                    ].map(({ label, factor }) => (
                      <div key={label} className="rounded-lg border border-border bg-surface/60 p-2.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-foreground">{label}</span>
                          <span
                            className={
                              factor.influenced
                                ? "rounded px-1.5 py-0.5 text-[10px] font-semibold bg-primary/15 text-primary"
                                : "rounded px-1.5 py-0.5 text-[10px] font-semibold bg-muted text-muted-foreground"
                            }
                          >
                            {factor.influenced ? "Influenced" : "No restriction"}
                          </span>
                        </div>
                        <p className="mt-1 leading-relaxed text-muted-foreground">{factor.summary}</p>
                      </div>
                    ))}
                  </div>
                )}
                <h3 className="mt-4 text-sm font-semibold text-foreground">Why was this observation scheduled here?</h3>
                <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{plan.explanations[t.id]}</p>
              </Panel>
            );
          })}
        </TabsContent>

        <TabsContent value="events" className="mt-5">
          <Panel
            title="Predicted satellite crossing events"
            description={(() => {
              const sampleNote =
                totalSamples > 0
                  ? ` (grouped from ${totalSamples} time sample${totalSamples === 1 ? "" : "s"})`
                  : "";
              if (plan.mode === "demo") {
                return `${events.length} predicted crossing event${events.length === 1 ? "" : "s"}${sampleNote}. Source: DEMO DATA (synthetic sample data).`;
              }
              const actualSources = [
                ...new Set(
                  events
                    .map(({ p }) => p.source)
                    .filter((s): s is string => s !== null && s.trim() !== "")
                    .map((s) => {
                      const lower = s.toLowerCase();
                      if (lower === "celestrak") return "CelesTrak";
                      if (lower === "spacetrack") return "Space-Track";
                      return s;
                    }),
                ),
              ];
              const sourceText =
                actualSources.length > 0
                  ? `IAU CPS SatChecker (${actualSources.join(", ")})`
                  : `IAU CPS SatChecker (requested: ${plan.session.dataSource})`;
              return `${events.length} predicted crossing event${events.length === 1 ? "" : "s"}${sampleNote}. Source: ${sourceText}. Retrieved ${formatDateTime(plan.retrievedAt, tz)}.`;
            })()}
          >
            <p className="mb-4 rounded-lg border border-border bg-surface/70 px-4 py-2.5 text-xs text-muted-foreground">
              Consecutive position samples of the same satellite are grouped into a single crossing event
              rather than counted separately. Predicted crossings indicate modeled passages through the
              field of view, not confirmed streaks or actual image contamination.
            </p>
            {events.length === 0 ? (
              <p className="text-sm text-muted-foreground">No illuminated satellites were predicted inside the field of view.</p>
            ) : (
              <>
                <div className="max-h-[32rem] overflow-auto rounded-lg border border-border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Satellite</TableHead>
                        <TableHead>NORAD ID</TableHead>
                        <TableHead>Affected target</TableHead>
                        <TableHead>Predicted interval (UTC)</TableHead>
                        <TableHead className="text-right">Samples</TableHead>
                        <TableHead>Illumination</TableHead>
                        <TableHead>Orbital source</TableHead>
                        <TableHead className="text-right">RA</TableHead>
                        <TableHead className="text-right">Dec</TableHead>
                        <TableHead className="text-right">Alt</TableHead>
                        <TableHead className="text-right">Az</TableHead>
                        <TableHead className="text-right">Range (km)</TableHead>
                        <TableHead>Element epoch</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {events.slice(0, 300).map(({ t, p }, i) => {
                        const lowerSource = p.source?.toLowerCase();
                        const sourceLabel =
                          lowerSource === "celestrak"
                            ? "CelesTrak"
                            : lowerSource === "spacetrack"
                              ? "Space-Track"
                              : (p.source ?? "–");
                        const startText = formatUtc(p.startMs, true);
                        const endClock = formatUtc(p.endMs, true).slice(11);
                        const intervalText =
                          p.endMs > p.startMs ? `${startText}–${endClock}` : startText;
                        const illuminationLabel =
                          p.illuminated === true
                            ? "Illuminated"
                            : p.illuminated === false
                              ? "Not illuminated"
                              : "–";
                        return (
                          <TableRow key={`${t.id}-${i}`} className="font-mono text-xs">
                            <TableCell className="font-sans text-sm text-foreground">{p.name}</TableCell>
                            <TableCell>{p.noradId ?? "–"}</TableCell>
                            <TableCell className="font-sans">{t.name}</TableCell>
                            <TableCell className="whitespace-nowrap">{intervalText}</TableCell>
                            <TableCell className="text-right">{p.sampleCount}</TableCell>
                            <TableCell className="font-sans whitespace-nowrap">{illuminationLabel}</TableCell>
                            <TableCell className="font-sans">{sourceLabel}</TableCell>
                            <TableCell className="text-right">{p.ra?.toFixed(3) ?? "–"}</TableCell>
                            <TableCell className="text-right">{p.dec?.toFixed(3) ?? "–"}</TableCell>
                            <TableCell className="text-right">{p.altitude?.toFixed(1) ?? "–"}</TableCell>
                            <TableCell className="text-right">{p.azimuth?.toFixed(1) ?? "–"}</TableCell>
                            <TableCell className="text-right">{p.rangeKm?.toFixed(0) ?? "–"}</TableCell>
                            <TableCell className="whitespace-nowrap">{p.epoch ?? "–"}</TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
                {events.length > 300 && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Showing the first 300 of {events.length} predicted crossing events.
                  </p>
                )}
              </>
            )}
          </Panel>
        </TabsContent>

        <TabsContent value="export" className="mt-5">
          <Panel title="Schedule export" description="CSV files contain the computed results shown on this page.">
            <div className="flex flex-wrap gap-3">
              <Button onClick={() => downloadCsv("orbitguard-recommended-schedule.csv", scheduleToCsv(plan, plan.optimized, "recommended"))}>
                <Download /> Download recommended schedule (CSV)
              </Button>
              <Button variant="outline" onClick={() => downloadCsv("orbitguard-original-schedule.csv", scheduleToCsv(plan, plan.original, "original"))}>
                <Download /> Download original schedule (CSV)
              </Button>
            </div>
          </Panel>
        </TabsContent>
      </Tabs>
    </>
  );
}
