import { createFileRoute, Link } from "@tanstack/react-router";
import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  RefreshCw,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";

import { DemoBadge, useSatCheckerConnection } from "@/components/orbitguard/AppShell";
import { ObservatoryHeroVisual } from "@/components/orbitguard/ObservatoryVisual";
import { useOrbitGuard } from "@/components/orbitguard/store";
import { EmptyState, Metric, Panel } from "@/components/orbitguard/ui";
import { Button } from "@/components/ui/button";
import { formatDateTime, formatTime, parseUtcString } from "@/lib/orbitguard/time";
import type { PlanResult } from "@/lib/orbitguard/types";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Dashboard — OrbitGuard" },
      {
        name: "description",
        content:
          "OrbitGuard dashboard: your observation queue, current night plan and satellite data connection status.",
      },
      { property: "og:title", content: "Dashboard — OrbitGuard" },
      {
        property: "og:description",
        content: "Anticipate satellite interference and build clearer astronomical observation schedules.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Dashboard,
});

const SOURCE_LABEL: Record<string, string> = {
  any: "Any available source",
  celestrak: "CelesTrak",
  spacetrack: "Space-Track",
};

function epochRange(plan: PlanResult): string | null {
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
  return lo === hi ? `${fmt(lo)} UTC` : `${fmt(lo)} to ${fmt(hi)} UTC`;
}

function TelemetryRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-border/65 py-2.5 last:border-b-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-right text-xs font-medium text-foreground">{children}</dd>
    </div>
  );
}

function Dashboard() {
  const { hydrated, inputs, plan, mode } = useOrbitGuard();
  const connection = useSatCheckerConnection();
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => setNow(Date.now()), []);

  const upcoming = plan && now !== null && plan.session.sessionEndMs > now ? 1 : 0;
  const livePlan = plan && plan.mode === "live" ? plan : null;
  const epochs = livePlan ? epochRange(livePlan) : null;
  const orbitalSources = livePlan
    ? [
        ...new Set(
          Object.values(livePlan.passesByTarget).flatMap((passes) =>
            passes.map((p) => p.source).filter((source): source is string => source !== null),
          ),
        ),
      ]
    : [];

  return (
    <div className="space-y-9">
      {/* Full-bleed photographic observatory hero with technical reticle over the Milky Way */}
      <ObservatoryHeroVisual>
        <p className="font-mono text-[11px] font-medium tracking-[0.16em] uppercase text-primary">
          Observatory control · Satellite-aware scheduling
        </p>
        <h1 className="mt-3.5 font-display text-[2.25rem] leading-[1.08] font-medium tracking-[-0.03em] text-foreground sm:text-[3rem]">
          Every observation deserves a clearer sky.
        </h1>
        <p className="mt-4 max-w-lg text-[15px] leading-relaxed text-[#c6d1df]">
          Anticipate satellite interference. Find better observation windows. Make every exposure
          count.
        </p>
        <div className="mt-7 flex flex-wrap items-center gap-3">
          <Button asChild size="lg" className="h-11 px-6 font-mono text-xs font-medium tracking-[0.08em] uppercase">
            <Link to="/planner">
              Create Night Plan <ArrowRight className="size-4" />
            </Link>
          </Button>
          <Button
            asChild
            size="lg"
            variant="ghost"
            className="h-11 px-4 text-xs font-medium text-muted-foreground hover:bg-white/5 hover:text-foreground"
          >
            <Link to="/methodology">Data & Methodology</Link>
          </Button>
        </div>
        {hydrated && inputs.targets.length > 0 && (
          <p className="mt-6 font-mono text-[11px] tabular-nums text-muted-foreground">
            {inputs.targets.length} target{inputs.targets.length === 1 ? "" : "s"} queued
            {inputs.observatoryName ? ` · ${inputs.observatoryName}` : ""}
            {plan ? ` · Last plan ${plan.session.date}` : ""}
          </p>
        )}
      </ObservatoryHeroVisual>

      {/* Open hairline-divided metrics strip — sits directly over the deep-space backdrop */}
      <section aria-label="Current observation metrics">
        <div className="grid gap-x-8 gap-y-6 sm:grid-cols-2 xl:grid-cols-4">
          <Metric
            label="Observation targets"
            value={hydrated ? inputs.targets.length : "–"}
            hint={
              !hydrated
                ? "Loading queue"
                : inputs.targets.length === 0
                  ? "Add targets in the planner"
                  : "Queued in the planner"
            }
            tone="primary"
          />
          <Metric
            label="Scheduled blocks"
            value={plan ? plan.metrics.scheduledOptimized : "–"}
            hint={
              plan
                ? `Of ${plan.metrics.requested} target${plan.metrics.requested === 1 ? "" : "s"} evaluated`
                : "Awaiting observation plan"
            }
            tone={plan ? "success" : "default"}
          />
          <Metric
            label="Predicted pass events"
            value={plan ? plan.metrics.optimizedEvents : "–"}
            hint={
              plan
                ? plan.mode === "demo"
                  ? "DEMO DATA synthetic crossings"
                  : "Grouped crossings in recommended plan"
                : "Awaiting observation plan"
            }
            tone={plan ? "warning" : "default"}
          />
          <Metric
            label="Unscheduled targets"
            value={plan ? plan.metrics.unscheduledOptimized : "–"}
            hint={
              plan
                ? plan.metrics.unscheduledOptimized === 0
                  ? "All evaluated targets placed"
                  : "Check altitude or slot conflicts"
                : "Awaiting observation plan"
            }
            tone={plan && plan.metrics.unscheduledOptimized > 0 ? "destructive" : "default"}
          />
        </div>
      </section>

      {/* Asymmetric split: open recent-plan editorial summary alongside compact SatChecker telemetry */}
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,0.75fr)]">
        <Panel
          variant="open"
          title="Latest observation plan"
          description="Most recent schedule stored locally in this browser."
        >
          {plan ? (
            <>
              <dl>
                <TelemetryRow label="Observing session">
                  <span className="font-mono tabular-nums">
                    {plan.session.date} ·{" "}
                    {formatTime(plan.session.sessionStartMs, plan.session.timezone)}–
                    {formatTime(plan.session.sessionEndMs, plan.session.timezone)}
                  </span>
                </TelemetryRow>
                <TelemetryRow label="Observatory">
                  {plan.session.observatoryName ||
                    `${plan.session.latitude.toFixed(3)}°, ${plan.session.longitude.toFixed(3)}°`}
                </TelemetryRow>
                <TelemetryRow label="Targets processed">
                  <span className="font-mono tabular-nums">{plan.targets.length}</span>
                </TelemetryRow>
                <TelemetryRow label="Retrieval time">
                  <span className="font-mono tabular-nums">
                    {formatDateTime(plan.retrievedAt, plan.session.timezone)}
                  </span>
                </TelemetryRow>
                <TelemetryRow label="Session status">
                  <span className="inline-flex flex-wrap items-center justify-end gap-2">
                    {plan.mode === "demo" && <DemoBadge />}
                    {plan.isPartial && (
                      <span className="font-mono text-[10px] font-medium tracking-[0.06em] text-warning">
                        PARTIAL
                      </span>
                    )}
                    {plan.dataOrigin === "snapshot" && plan.mode === "live" && (
                      <span className="font-mono text-[10px] font-medium tracking-[0.06em] text-primary">
                        SNAPSHOT
                      </span>
                    )}
                    <span>
                      {upcoming ? "Upcoming/active" : "Ended"} ·{" "}
                      {plan.metrics.unscheduledOptimized === 0
                        ? "All scheduled"
                        : `${plan.metrics.scheduledOptimized} scheduled, ${plan.metrics.unscheduledOptimized} unscheduled`}
                    </span>
                  </span>
                </TelemetryRow>
              </dl>
              <div className="mt-5 flex flex-wrap gap-2.5">
                <Button asChild size="sm">
                  <Link to="/results">
                    Open plan results <ArrowRight />
                  </Link>
                </Button>
                <Button asChild size="sm" variant="outline">
                  <Link to="/planner">Edit in planner</Link>
                </Button>
              </div>
            </>
          ) : (
            <EmptyState
              className="sm:items-start sm:text-left"
              icon={<CalendarClock className="size-6" />}
              title="Awaiting observation plan"
              text="Configure your observatory, session window and target queue to generate a satellite-aware observation schedule."
              action={
                <Button asChild size="sm">
                  <Link to="/planner">Create Night Plan</Link>
                </Button>
              }
            />
          )}
        </Panel>

        <Panel
          variant="midnight"
          title="SatChecker telemetry"
          description="Live status from the IAU CPS SatChecker proxy."
          actions={
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 font-mono text-[11px] text-muted-foreground hover:text-foreground"
              onClick={() => connection.refetch()}
              disabled={connection.isFetching}
            >
              <RefreshCw className={connection.isFetching ? "size-3 animate-spin" : "size-3"} /> Check
            </Button>
          }
        >
          <dl>
            <TelemetryRow label="Connection">
              {connection.isPending || connection.isFetching ? (
                <span className="font-mono text-muted-foreground">Checking…</span>
              ) : connection.data?.ok ? (
                <span className="inline-flex items-center gap-1.5 text-success">
                  <CheckCircle2 className="size-3.5" /> Reachable
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-destructive">
                  <XCircle className="size-3.5" /> Unreachable
                </span>
              )}
            </TelemetryRow>
            <TelemetryRow label="Latency">
              <span className="font-mono tabular-nums">
                {connection.data?.latencyMs != null ? `${connection.data.latencyMs} ms` : "–"}
              </span>
            </TelemetryRow>
            <TelemetryRow label="Last retrieval">
              {livePlan ? (
                <span className="font-mono tabular-nums">
                  {formatDateTime(livePlan.retrievedAt, livePlan.session.timezone)}
                  {livePlan.dataOrigin === "snapshot" && (
                    <span className="ml-1.5 text-primary">(snapshot)</span>
                  )}
                  {livePlan.apiVersion && (
                    <span className="ml-1.5 text-muted-foreground">v{livePlan.apiVersion}</span>
                  )}
                </span>
              ) : (
                <span className="text-muted-foreground">None yet</span>
              )}
            </TelemetryRow>
            <TelemetryRow label="Orbital source">
              {livePlan ? (
                orbitalSources.length > 0 ? (
                  orbitalSources.map((s) => SOURCE_LABEL[s] ?? s).join(", ")
                ) : (
                  <span className="text-muted-foreground">Not supplied</span>
                )
              ) : (
                <span className="text-muted-foreground">After live plan</span>
              )}
            </TelemetryRow>
            <TelemetryRow label="Element epoch">
              <span className="font-mono tabular-nums">
                {epochs ?? (
                  <span className="font-sans text-muted-foreground">
                    {livePlan ? "No satellites returned" : "After live plan"}
                  </span>
                )}
              </span>
            </TelemetryRow>
            <TelemetryRow label="Operating mode">
              {mode === "demo" ? (
                <span className="inline-flex items-center gap-2">
                  <DemoBadge />
                </span>
              ) : (
                <span className="font-mono text-primary">Live Prediction</span>
              )}
            </TelemetryRow>
          </dl>
        </Panel>
      </div>

      {/* Editorial 3-column numbered workflow index — open on backdrop, no repeated boxes */}
      <section aria-label="Observing workflow" className="grid gap-8 pt-1 md:grid-cols-3">
        {[
          {
            n: "01",
            title: "Configure site & night",
            text: "Set observatory coordinates, UTC observing window, minimum altitude and circular FOV radius.",
            to: "/planner" as const,
            cta: "Open planner",
          },
          {
            n: "02",
            title: "Retrieve satellite passes",
            text: "Fetch illuminated SatChecker crossings concurrently and cache exact-parameter snapshots locally.",
            to: "/planner" as const,
            cta: "Manage target queue",
          },
          {
            n: "03",
            title: "Inspect schedules",
            text: "Compare baseline versus optimised timelines, altitude visibility curves and grouped pass events.",
            to: "/results" as const,
            cta: "View results",
          },
        ].map((s) => (
          <Link
            key={s.n}
            to={s.to}
            className="group block border-t border-border/75 pt-4 transition-colors hover:border-primary/70"
          >
            <span className="font-mono text-[11px] font-medium tracking-[0.12em] text-muted-foreground transition-colors group-hover:text-primary">
              {s.n}
            </span>
            <h3 className="mt-2 font-display text-[15px] font-medium text-foreground">{s.title}</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{s.text}</p>
            <span className="mt-3.5 inline-flex items-center gap-1.5 font-mono text-[11px] text-primary/90 transition-colors group-hover:text-accent">
              {s.cta} <ArrowRight className="size-3 transition-transform group-hover:translate-x-0.5" />
            </span>
          </Link>
        ))}
      </section>
    </div>
  );
}
