import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, Download, Search, Telescope } from "lucide-react";
import { useMemo, useState } from "react";

import { DemoBadge } from "@/components/orbitguard/AppShell";
import { ScheduleGantt } from "@/components/orbitguard/ScheduleGantt";
import { useOrbitGuard } from "@/components/orbitguard/store";
import {
  EmptyState,
  EventCount,
  Metric,
  PageHeader,
  Panel,
  PriorityBadge,
} from "@/components/orbitguard/ui";
import { VisibilityChart } from "@/components/orbitguard/VisibilityChart";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { downloadCsv, scheduleToCsv } from "@/lib/orbitguard/csv";
import { isPlanetName } from "@/lib/orbitguard/planets";
import { formatDateTime, formatTime, formatUtc, parseUtcString } from "@/lib/orbitguard/time";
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

function formatDurationMin(totalMin: number): string {
  const h = Math.floor(totalMin / 60);
  const m = Math.round(totalMin % 60);
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} hr`;
  return `${h}h ${m}m`;
}

function epochSummary(plan: PlanResult): string | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const passes of Object.values(plan.passesByTarget)) {
    for (const p of passes) {
      const ms = p.epoch ? parseUtcString(p.epoch) : null;
      if (ms === null) continue;
      lo = Math.min(lo, ms);
      hi = Math.max(hi, ms);
    }
  }
  if (!Number.isFinite(lo)) return null;
  const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
  return lo === hi ? `${fmt(lo)} UTC` : `${fmt(lo)} – ${fmt(hi)} UTC`;
}

function ScheduleTable({
  plan,
  schedule,
  peak,
  baseline,
}: {
  plan: PlanResult;
  schedule: Schedule;
  peak: number;
  baseline?: Schedule;
}) {
  const tz = plan.session.timezone;
  const baseMap = useMemo(
    () => new Map((baseline?.blocks ?? []).map((b) => [b.targetId, b])),
    [baseline],
  );

  return (
    <>
      <div className="overflow-x-auto rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow className="bg-surface/60">
              <TableHead>Target</TableHead>
              <TableHead>Priority</TableHead>
              <TableHead>Start</TableHead>
              <TableHead>End</TableHead>
              {baseline && <TableHead>Shift</TableHead>}
              <TableHead className="text-right">Predicted passes</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {schedule.blocks.map((b) => {
              const t = plan.targets.find((x) => x.id === b.targetId);
              if (!t) return null;
              const orig = baseMap.get(b.targetId);
              const shiftMin = orig ? Math.round((b.startMs - orig.startMs) / 60_000) : null;
              const passDelta = orig ? b.interference - orig.interference : null;

              return (
                <TableRow key={b.targetId}>
                  <TableCell className="font-medium text-foreground">{t.name}</TableCell>
                  <TableCell>
                    <PriorityBadge priority={t.priority} />
                  </TableCell>
                  <TableCell className="font-mono text-xs tabular-nums">
                    {formatTime(b.startMs, tz)}
                  </TableCell>
                  <TableCell className="font-mono text-xs tabular-nums">
                    {formatTime(b.endMs, tz)}
                  </TableCell>
                  {baseline && (
                    <TableCell className="whitespace-nowrap font-mono text-xs tabular-nums">
                      {shiftMin === null ? (
                        <span className="text-muted-foreground">–</span>
                      ) : shiftMin === 0 ? (
                        <span className="text-muted-foreground">Unchanged</span>
                      ) : (
                        <span className="text-accent">
                          {shiftMin > 0 ? `+${shiftMin}` : shiftMin}m
                          {passDelta !== null && passDelta !== 0 && (
                            <span
                              className={
                                passDelta < 0 ? "ml-1.5 text-success" : "ml-1.5 text-warning"
                              }
                            >
                              ({passDelta > 0 ? `+${passDelta}` : passDelta})
                            </span>
                          )}
                        </span>
                      )}
                    </TableCell>
                  )}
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
        <p
          key={u.targetId}
          className="mt-3 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs text-warning"
        >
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
  const [eventQuery, setEventQuery] = useState("");
  const [targetFilter, setTargetFilter] = useState("all");

  if (!hydrated) return <p className="text-sm text-muted-foreground">Loading your plan…</p>;
  if (!plan) {
    return (
      <>
        <PageHeader
          title="Plan Results"
          subtitle="Your schedules, visibility curves and predicted satellite passes appear here after generating a plan."
        />
        <EmptyState
          icon={<Telescope className="size-8" />}
          title="No plan generated yet"
          text="Configure your observatory, session and targets in the planner, then generate an observation plan."
          action={
            <Button asChild>
              <Link to="/planner">
                Open Observation Planner <ArrowRight />
              </Link>
            </Button>
          }
        />
      </>
    );
  }

  const m = plan.metrics;
  const tz = plan.session.timezone;
  const sessionDurationMin = Math.round(
    (plan.session.sessionEndMs - plan.session.sessionStartMs) / 60_000,
  );
  const peak = Math.max(
    0,
    ...plan.original.blocks.map((b) => b.interference),
    ...plan.optimized.blocks.map((b) => b.interference),
  );
  const allEvents = plan.targets.flatMap((t) =>
    (plan.passesByTarget[t.id] ?? []).map((p) => ({ t, p })),
  );
  const totalSamples = allEvents.reduce((sum, { p }) => sum + p.sampleCount, 0);
  const epochs = plan.mode === "live" ? epochSummary(plan) : null;

  const q = eventQuery.trim().toLowerCase();
  const filteredEvents = allEvents.filter(({ t, p }) => {
    if (targetFilter !== "all" && t.id !== targetFilter) return false;
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      (p.noradId !== null && String(p.noradId).includes(q)) ||
      t.name.toLowerCase().includes(q)
    );
  });

  const isPlanetPlan = plan.targets.some((target) => isPlanetName(target.name));
  const originLabel =
    plan.mode === "demo"
      ? "DEMO DATA (synthetic sample passes)"
      : plan.dataOrigin === "snapshot"
        ? `SatChecker snapshot (retrieved ${formatDateTime(plan.retrievedAt, tz)})`
        : `Live SatChecker (retrieved ${formatDateTime(plan.retrievedAt, tz)})`;

  const missingNames = (plan.missingTargetIds ?? [])
    .map((id) => plan.targets.find((t) => t.id === id)?.name ?? id)
    .filter(Boolean);

  return (
    <div className="space-y-6">
      <PageHeader
        title={plan.isPartial ? "Plan Results (Partial Plan)" : "Plan Results"}
        subtitle={`${plan.session.date}, ${formatTime(plan.session.sessionStartMs, tz)}–${formatTime(plan.session.sessionEndMs, tz)} (${tz}) · ${formatDurationMin(sessionDurationMin)} · ${originLabel}${plan.apiVersion ? ` · SatChecker v${plan.apiVersion}` : ""}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {isPlanetPlan && (
              <Button variant="outline" size="sm" asChild>
                <Link to="/planets">
                  <ArrowLeft /> Change planet
                </Link>
              </Button>
            )}
            {plan.isPartial && (
              <span className="inline-flex items-center rounded-md border border-warning/60 bg-warning/15 px-2.5 py-1 font-mono text-[11px] font-semibold text-warning">
                PARTIAL PLAN
              </span>
            )}
            {plan.dataOrigin === "snapshot" && plan.mode === "live" && (
              <span className="inline-flex items-center rounded-md border border-primary/50 bg-primary/10 px-2.5 py-1 font-mono text-[11px] font-semibold text-primary">
                CACHED LIVE SNAPSHOT
              </span>
            )}
            {plan.mode === "demo" ? <DemoBadge /> : undefined}
          </div>
        }
      />

      {plan.isPartial && (
        <div className="rounded-lg border border-warning/50 bg-warning/10 px-4 py-3 text-sm text-warning">
          <p className="font-semibold">Partial plan — not a complete night plan.</p>
          <p className="mt-1 text-xs">
            Only targets with completed SatChecker datasets are included. Missing or incomplete targets:{" "}
            {missingNames.length > 0
              ? missingNames.join(", ")
              : `${plan.missingTargetIds?.length ?? 0} target(s)`}
            . Return to the planner to retry missing targets for a complete plan.
          </p>
        </div>
      )}

      {/* Summary metrics */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <Metric label="Targets requested" value={m.requested} />
        <Metric label="Scheduled" value={m.scheduledOptimized} tone="success" />
        <Metric
          label="Unscheduled"
          value={m.unscheduledOptimized}
          tone={m.unscheduledOptimized > 0 ? "destructive" : "default"}
        />
        <Metric
          label="Crossings (original)"
          value={m.originalEvents}
          hint="Grouped events"
          tone="warning"
        />
        <Metric
          label="Crossings (optimised)"
          value={m.optimizedEvents}
          hint="Grouped events"
          tone="primary"
        />
        <Metric
          label="Relative reduction"
          value={m.reductionPct === null ? "–" : `${m.reductionPct.toFixed(0)}%`}
          hint={
            m.reductionPct === null
              ? "Baseline has 0 crossings"
              : "In predicted events"
          }
        />
      </div>

      {/* Compact provenance bar */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5 rounded-lg border border-border bg-surface/60 px-4 py-2.5 text-xs text-muted-foreground">
        <span>
          Duration:{" "}
          <span className="font-mono text-foreground">{formatDurationMin(sessionDurationMin)}</span>
        </span>
        <span>
          Min altitude:{" "}
          <span className="font-mono text-foreground">{plan.session.minAltitude}°</span>
        </span>
        <span>
          FOV radius:{" "}
          <span className="font-mono text-foreground">{plan.session.fovRadius}°</span>
        </span>
        <span>
          Safety buffer:{" "}
          <span className="font-mono text-foreground">±{plan.session.bufferMin} min</span>
        </span>
        {epochs && (
          <span>
            Orbital epoch: <span className="font-mono text-foreground">{epochs}</span>
          </span>
        )}
      </div>

      <Tabs defaultValue="compare" className="space-y-5">
        <TabsList className="h-auto flex-wrap justify-start gap-1 rounded-lg border border-border bg-surface p-1">
          <TabsTrigger value="compare">Timeline & schedules</TabsTrigger>
          <TabsTrigger value="visibility">Target visibility</TabsTrigger>
          <TabsTrigger value="targets">Scheduling explanations</TabsTrigger>
          <TabsTrigger value="events">Satellite events ({allEvents.length})</TabsTrigger>
          <TabsTrigger value="export">Export CSV</TabsTrigger>
        </TabsList>

        <TabsContent value="compare" className="space-y-6">
          <Panel
            title="Interactive observation timeline"
            description="Horizontal schedule with exposure blocks, safety buffers and predicted satellite pass markers. Hover or focus blocks and markers for exact details."
          >
            <ScheduleGantt plan={plan} />
          </Panel>

          <p className="rounded-lg border border-border bg-surface/60 px-4 py-2.5 text-xs text-muted-foreground">
            Fair comparison: both schedules use the exact same{" "}
            {plan.mode === "demo"
              ? "DEMO DATA synthetic crossings"
              : plan.dataOrigin === "snapshot"
                ? "SatChecker prediction snapshot"
                : "SatChecker crossing predictions"}
            , target durations, {plan.session.minAltitude}° minimum altitude check,{" "}
            {plan.session.bufferMin}-minute safety buffer, and {plan.slotStepMin}-minute start intervals.
            Counts show predicted crossings, not guaranteed image contamination.
          </p>

          <div className="grid gap-6 lg:grid-cols-2">
            <Panel
              title="Original schedule"
              description="Baseline: targets in entry order at their earliest eligible slot."
            >
              <ScheduleTable plan={plan} schedule={plan.original} peak={peak} />
            </Panel>
            <Panel
              title="OrbitGuard recommendation"
              description="Priority order (Critical > High > Flexible), fewest predicted crossings per target."
              className="border-primary/45"
            >
              <ScheduleTable
                plan={plan}
                schedule={plan.optimized}
                peak={peak}
                baseline={plan.original}
              />
            </Panel>
          </div>
        </TabsContent>

        <TabsContent value="visibility">
          <Panel
            title="Target altitude vs time"
            description={`Apparent altitude computed with Astronomy Engine (ICRS/J2000 precessed to equator of date with standard refraction) against the ${plan.session.minAltitude}° minimum altitude limit.`}
          >
            <VisibilityChart plan={plan} />
          </Panel>
        </TabsContent>

        <TabsContent value="targets" className="grid gap-4 lg:grid-cols-2">
          {plan.targets.map((t) => {
            const b = plan.optimized.blocks.find((x) => x.targetId === t.id);
            const factors = plan.decisionFactors?.[t.id];
            return (
              <Panel key={t.id} title={t.name} actions={<PriorityBadge priority={t.priority} />}>
                <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
                  <div>
                    <dt className="text-muted-foreground">RA / Dec</dt>
                    <dd className="font-mono tabular-nums text-foreground">
                      {t.ra}°, {t.dec}°
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Duration</dt>
                    <dd className="font-mono tabular-nums text-foreground">{t.durationMin} min</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Recommended</dt>
                    <dd className="font-mono tabular-nums text-foreground">
                      {b ? `${formatTime(b.startMs, tz)}–${formatTime(b.endMs, tz)}` : "Unscheduled"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Altitude range</dt>
                    <dd className="font-mono tabular-nums text-foreground">
                      {b ? `${b.minAlt.toFixed(1)}°–${b.maxAlt.toFixed(1)}°` : "–"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Predicted crossings</dt>
                    <dd className="font-mono tabular-nums text-foreground">
                      {b ? b.interference : "–"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Relative score</dt>
                    <dd className="font-mono tabular-nums text-foreground">
                      {b && b.relativeScore !== null ? b.relativeScore.toFixed(2) : "–"}
                    </dd>
                  </div>
                </dl>

                {factors && (
                  <div className="mt-4 grid gap-2 sm:grid-cols-2">
                    {[
                      { label: "Predicted crossings", factor: factors.crossings },
                      { label: "Target altitude", factor: factors.altitude },
                      { label: "Exposure duration", factor: factors.duration },
                      { label: "Scientific priority", factor: factors.priority },
                    ].map(({ label, factor }) => (
                      <div
                        key={label}
                        className="rounded-lg border border-border/80 bg-surface/60 p-2.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-foreground">{label}</span>
                          <span
                            className={
                              factor.influenced
                                ? "font-mono text-[10px] font-semibold text-primary"
                                : "font-mono text-[10px] text-muted-foreground"
                            }
                          >
                            {factor.influenced ? "Influenced" : "No restriction"}
                          </span>
                        </div>
                        <p className="mt-1 leading-relaxed text-muted-foreground">
                          {factor.summary}
                        </p>
                      </div>
                    ))}
                  </div>
                )}

                <h3 className="mt-4 text-xs font-semibold text-foreground">
                  Why was this window selected?
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  {plan.explanations[t.id]}
                </p>
              </Panel>
            );
          })}
        </TabsContent>

        <TabsContent value="events">
          <Panel
            title="Predicted satellite crossing events"
            description={(() => {
              const sampleNote =
                totalSamples > 0
                  ? ` (grouped from ${totalSamples} time sample${totalSamples === 1 ? "" : "s"})`
                  : "";
              if (plan.mode === "demo") {
                return `${allEvents.length} predicted crossing event${allEvents.length === 1 ? "" : "s"}${sampleNote}. Source: DEMO DATA (synthetic sample data).`;
              }
              const actualSources = [
                ...new Set(
                  allEvents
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
              const originTag =
                plan.dataOrigin === "snapshot"
                  ? "SatChecker prediction snapshot"
                  : "IAU CPS SatChecker";
              const sourceText =
                actualSources.length > 0
                  ? `${originTag} (${actualSources.join(", ")})`
                  : `${originTag} (requested: ${plan.session.dataSource})`;
              const versionNote = plan.apiVersion ? ` v${plan.apiVersion}` : "";
              return `${allEvents.length} predicted crossing event${allEvents.length === 1 ? "" : "s"}${sampleNote}. Source: ${sourceText}${versionNote}. Retrieved ${formatDateTime(plan.retrievedAt, tz)}.`;
            })()}
          >
            <p className="mb-4 rounded-lg border border-border bg-surface/60 px-4 py-2.5 text-xs text-muted-foreground">
              Consecutive position samples of the same satellite are grouped into a single crossing
              event rather than counted separately. Predicted crossings indicate modeled passages
              through the field of view, not confirmed streaks or actual image contamination.
            </p>

            {/* Search and target filter */}
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={eventQuery}
                  onChange={(e) => setEventQuery(e.target.value)}
                  placeholder="Filter by satellite name, NORAD ID or target…"
                  className="pl-9 text-xs"
                  aria-label="Filter satellite events"
                />
              </div>
              <Select value={targetFilter} onValueChange={setTargetFilter}>
                <SelectTrigger className="w-full text-xs sm:w-52" aria-label="Filter by target">
                  <SelectValue placeholder="All targets" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All targets ({allEvents.length})</SelectItem>
                  {plan.targets.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name} ({(plan.passesByTarget[t.id] ?? []).length})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {filteredEvents.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {allEvents.length === 0
                  ? "No illuminated satellites were predicted inside the field of view."
                  : "No crossing events match the current filter."}
              </p>
            ) : (
              <>
                <div className="max-h-[32rem] overflow-auto rounded-lg border border-border">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-surface/60">
                        <TableHead>Satellite</TableHead>
                        <TableHead>NORAD ID</TableHead>
                        <TableHead>Affected target</TableHead>
                        <TableHead>Predicted interval (UTC)</TableHead>
                        <TableHead className="text-right">Samples</TableHead>
                        <TableHead className="text-right">Min sep (°)</TableHead>
                        <TableHead>Illumination</TableHead>
                        <TableHead>Orbital source</TableHead>
                        <TableHead>Element epoch</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredEvents.slice(0, 300).map(({ t, p }, i) => {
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
                          <TableRow key={`${t.id}-${p.noradId ?? p.name}-${i}`} className="font-mono text-xs">
                            <TableCell className="font-sans text-xs font-medium text-foreground">
                              {p.name}
                            </TableCell>
                            <TableCell className="tabular-nums">{p.noradId ?? "–"}</TableCell>
                            <TableCell className="font-sans">{t.name}</TableCell>
                            <TableCell className="whitespace-nowrap tabular-nums">{intervalText}</TableCell>
                            <TableCell className="text-right tabular-nums">{p.sampleCount}</TableCell>
                            <TableCell className="text-right tabular-nums">
                              {p.angle !== null ? p.angle.toFixed(3) : "–"}
                            </TableCell>
                            <TableCell className="whitespace-nowrap font-sans">
                              {illuminationLabel}
                            </TableCell>
                            <TableCell className="font-sans">{sourceLabel}</TableCell>
                            <TableCell className="whitespace-nowrap tabular-nums">
                              {p.epoch ?? "–"}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
                {filteredEvents.length > 300 && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Showing the first 300 of {filteredEvents.length} matching crossing events.
                  </p>
                )}
              </>
            )}
          </Panel>
        </TabsContent>

        <TabsContent value="export">
          <Panel
            title="Schedule export"
            description="Download CSV tables containing timestamps (UTC and local), target coordinates, crossing counts, altitude bounds, explanations and honest provenance labels."
          >
            <div className="flex flex-wrap gap-3">
              <Button
                onClick={() =>
                  downloadCsv(
                    "orbitguard-recommended-schedule.csv",
                    scheduleToCsv(plan, plan.optimized, "recommended"),
                  )
                }
              >
                <Download /> Download recommended schedule (CSV)
              </Button>
              <Button
                variant="outline"
                onClick={() =>
                  downloadCsv(
                    "orbitguard-original-schedule.csv",
                    scheduleToCsv(plan, plan.original, "original"),
                  )
                }
              >
                <Download /> Download original schedule (CSV)
              </Button>
            </div>
            <p className="mt-4 text-xs text-muted-foreground">
              Export includes {plan.targets.length} target
              {plan.targets.length === 1 ? "" : "s"} · Source label:{" "}
              <span className="font-mono text-foreground">{originLabel}</span>
              {plan.isPartial ? " · PARTIAL PLAN" : ""}
            </p>
          </Panel>
        </TabsContent>
      </Tabs>
    </div>
  );
}
