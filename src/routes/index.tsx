import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  ListChecks,
  RefreshCw,
  Satellite,
  Telescope,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";

import { DemoBadge } from "@/components/orbitguard/AppShell";
import { useOrbitGuard } from "@/components/orbitguard/store";
import { EmptyState, Metric, PageHeader, Panel } from "@/components/orbitguard/ui";
import { Button } from "@/components/ui/button";
import { formatDateTime, formatTime, parseUtcString } from "@/lib/orbitguard/time";
import type { PlanResult } from "@/lib/orbitguard/types";
import { checkSatChecker } from "@/lib/satchecker.functions";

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
        content: "Plan smarter astronomical observations around predicted satellite interference.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Dashboard,
});

const SOURCE_LABEL = { any: "Any available source", celestrak: "CelesTrak", spacetrack: "Space-Track" };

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

function StatusRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border py-3 text-sm last:border-b-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium text-foreground">{children}</dd>
    </div>
  );
}

function Dashboard() {
  const { hydrated, inputs, plan, mode } = useOrbitGuard();
  const ping = useServerFn(checkSatChecker);
  const connection = useQuery({
    queryKey: ["satchecker-status"],
    queryFn: async () => {
      try {
        return await ping();
      } catch {
        return { ok: false, checkedAt: Date.now(), latencyMs: null };
      }
    },
    enabled: hydrated,
    staleTime: 60_000,
    retry: false,
  });
  // "Now" is read after mount so the first render matches the server.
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
    <>
      <div className="relative mb-8 overflow-hidden rounded-2xl border border-border bg-surface p-6 sm:p-8">
        <svg
          aria-hidden="true"
          viewBox="0 0 400 300"
          className="pointer-events-none absolute -right-10 -top-10 hidden h-72 w-96 text-primary/25 md:block"
        >
          <ellipse cx="200" cy="150" rx="180" ry="62" transform="rotate(-20 200 150)" fill="none" stroke="currentColor" />
          <ellipse cx="200" cy="150" rx="130" ry="44" transform="rotate(-20 200 150)" fill="none" stroke="currentColor" />
          <ellipse cx="200" cy="150" rx="80" ry="27" transform="rotate(-20 200 150)" fill="none" stroke="currentColor" />
          <circle cx="200" cy="150" r="10" fill="currentColor" />
          <circle cx="366" cy="96" r="5" className="fill-accent" />
          <circle cx="92" cy="170" r="4" className="fill-primary" />
        </svg>
        <div className="relative max-w-2xl">
          <h1 className="text-3xl font-semibold text-foreground sm:text-4xl">Welcome to OrbitGuard</h1>
          <p className="mt-3 text-base text-muted-foreground sm:text-lg">
            Plan smarter astronomical observations around predicted satellite interference.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Button asChild size="lg" className="bg-gradient-primary text-primary-foreground shadow-glow hover:opacity-90">
              <Link to="/planner">
                Create Night Plan <ArrowRight />
              </Link>
            </Button>
            <Button asChild size="lg" variant="outline">
              <Link to="/methodology">How it works</Link>
            </Button>
          </div>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Metric
          label="Upcoming observation sessions"
          value={hydrated ? upcoming : "–"}
          hint={plan ? (upcoming ? "Your current plan has not ended yet" : "Your last planned session has ended") : "No session planned yet"}
          icon={<CalendarClock className="size-4" />}
        />
        <Metric
          label="Targets in observation queue"
          value={hydrated ? inputs.targets.length : "–"}
          hint={inputs.targets.length === 0 ? "Add targets in the planner" : "Waiting in the planner queue"}
          tone="primary"
          icon={<Telescope className="size-4" />}
        />
        <Metric
          label="Predicted satellite pass events"
          value={plan ? plan.metrics.optimizedEvents : "–"}
          hint={plan ? "Across the recommended schedule" : "Shown after you generate a plan"}
          tone={plan ? "warning" : "default"}
          icon={<Satellite className="size-4" />}
        />
        <Metric
          label="Scheduled observation blocks"
          value={plan ? plan.metrics.scheduledOptimized : "–"}
          hint={plan ? `Out of ${plan.metrics.requested} requested` : "Shown after you generate a plan"}
          tone={plan ? "success" : "default"}
          icon={<ListChecks className="size-4" />}
        />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Panel
          title="Data connection status"
          description="Where OrbitGuard gets its satellite predictions."
          actions={
            <Button
              variant="outline"
              size="sm"
              onClick={() => connection.refetch()}
              disabled={connection.isFetching}
            >
              <RefreshCw className={connection.isFetching ? "animate-spin" : ""} /> Check again
            </Button>
          }
        >
          <dl>
            <StatusRow label="SatChecker API">
              {connection.isPending || connection.isFetching ? (
                <span className="text-muted-foreground">Checking…</span>
              ) : connection.data?.ok ? (
                <span className="inline-flex items-center gap-1.5 text-success">
                  <CheckCircle2 className="size-4" /> Reachable
                  {connection.data.latencyMs !== null && (
                    <span className="font-mono text-xs text-muted-foreground">
                      {connection.data.latencyMs} ms
                    </span>
                  )}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-destructive">
                  <XCircle className="size-4" /> Not reachable right now
                </span>
              )}
            </StatusRow>
            <StatusRow label="Last successful prediction retrieval">
              {livePlan ? (
                formatDateTime(livePlan.retrievedAt, livePlan.session.timezone)
              ) : (
                <span className="text-muted-foreground">No live predictions retrieved yet</span>
              )}
            </StatusRow>
            <StatusRow label="Orbital data source">
              {livePlan ? (
                orbitalSources.length > 0 ? (
                  orbitalSources
                    .map((source) => SOURCE_LABEL[source as keyof typeof SOURCE_LABEL] ?? source)
                    .join(", ")
                ) : (
                  <span className="text-muted-foreground">Not supplied in the response</span>
                )
              ) : (
                <span className="text-muted-foreground">Available after a live plan</span>
              )}
            </StatusRow>
            <StatusRow label="Orbital-element epochs">
              {epochs ?? (
                <span className="text-muted-foreground">
                  {livePlan ? "No satellites were returned" : "Available after a live plan"}
                </span>
              )}
            </StatusRow>
            <StatusRow label="Current mode">
              {mode === "demo" ? (
                <span className="inline-flex items-center gap-2">
                  <DemoBadge /> Synthetic sample data
                </span>
              ) : (
                "Live Prediction"
              )}
            </StatusRow>
          </dl>
        </Panel>

        <Panel title="Current observation plan" description="The most recent plan saved in this browser.">
          {plan ? (
            <>
              <dl>
                <StatusRow label="Session date">{plan.session.date}</StatusRow>
                <StatusRow label="Session window">
                  {formatTime(plan.session.sessionStartMs, plan.session.timezone)} –{" "}
                  {formatTime(plan.session.sessionEndMs, plan.session.timezone)} ({plan.session.timezone})
                </StatusRow>
                <StatusRow label="Observatory">
                  {plan.session.observatoryName ||
                    `${plan.session.latitude.toFixed(3)}°, ${plan.session.longitude.toFixed(3)}°`}
                </StatusRow>
                <StatusRow label="Number of targets">{plan.targets.length}</StatusRow>
                <StatusRow label="Plan status">
                  <span className="inline-flex items-center gap-2">
                    {plan.mode === "demo" && <DemoBadge />}
                    {plan.metrics.unscheduledOptimized === 0
                      ? "All targets scheduled"
                      : `${plan.metrics.scheduledOptimized} scheduled, ${plan.metrics.unscheduledOptimized} unscheduled`}
                  </span>
                </StatusRow>
              </dl>
              <Button asChild className="mt-5 w-full sm:w-auto">
                <Link to="/results">
                  Open plan results <ArrowRight />
                </Link>
              </Button>
            </>
          ) : (
            <EmptyState
              icon={<Telescope className="size-8" />}
              title="No observation plan yet"
              text="Enter your observatory, session and targets, and OrbitGuard will recommend when to observe each one."
              action={
                <Button asChild>
                  <Link to="/planner">Create Night Plan</Link>
                </Button>
              }
            />
          )}
        </Panel>
      </div>

      <div className="mt-6 grid gap-4 md:grid-cols-3">
        {[
          { n: "1", title: "Describe your night", text: "Observatory location, session times and telescope field of view.", to: "/planner" as const, cta: "Open planner" },
          { n: "2", title: "Queue your targets", text: "Add each target with its coordinates, duration and scientific priority.", to: "/planner" as const, cta: "Add targets" },
          { n: "3", title: "Compare the schedules", text: "See the original order next to the OrbitGuard recommendation.", to: "/results" as const, cta: "View results" },
        ].map((s) => (
          <Link
            key={s.n}
            to={s.to}
            className="group rounded-xl border border-border bg-card p-5 transition-colors hover:border-primary/60"
          >
            <span className="font-mono text-sm font-semibold text-primary">Step {s.n}</span>
            <h3 className="mt-2 text-base font-semibold text-foreground">{s.title}</h3>
            <p className="mt-1 text-sm text-muted-foreground">{s.text}</p>
            <span className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-primary">
              {s.cta} <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
            </span>
          </Link>
        ))}
      </div>
    </>
  );
}
