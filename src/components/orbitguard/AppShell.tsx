import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import {
  BookOpen,
  CalendarClock,
  CheckCircle2,
  FlaskConical,
  LayoutDashboard,
  LineChart,
  Loader2,
  Orbit,
  Radio,
  XCircle,
} from "lucide-react";
import type { ReactNode } from "react";

import deepSpaceBg from "@/assets/images/deep_space_bg_1797621464864.svg";
import { formatTime } from "@/lib/orbitguard/time";
import { checkSatChecker } from "@/lib/satchecker.functions";
import { cn } from "@/lib/utils";

import { Logo } from "./Logo";
import { useOrbitGuard } from "./store";

const NAV = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard },
  { to: "/planner", label: "Observation Planner", icon: CalendarClock },
  { to: "/results", label: "Plan Results", icon: LineChart },
  { to: "/planets", label: "Planet Explorer", icon: Orbit },
  { to: "/methodology", label: "Data & Methodology", icon: BookOpen },
] as const;

const ROUTE_META: Record<string, { code: string; title: string }> = {
  "/": { code: "SYS / OVERVIEW", title: "Dashboard" },
  "/planner": { code: "SEQ / CONFIG", title: "Observation Planner" },
  "/results": { code: "ANA / OUTPUT", title: "Plan Results" },
  "/planets": { code: "NAV / PLANETS", title: "Planet Explorer" },
  "/methodology": { code: "DOC / PIPELINE", title: "Data & Methodology" },
};

function ModeSwitch({ className }: { className?: string }) {
  const { mode, setMode } = useOrbitGuard();
  const base =
    "inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap shrink-0 px-2.5 py-1.5 text-xs font-medium transition-colors border-b-2 focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring";
  return (
    <div role="group" aria-label="Prediction mode" className={cn("inline-flex items-center gap-1", className)}>
      <button
        type="button"
        aria-pressed={mode === "live"}
        onClick={() => setMode("live")}
        className={cn(
          base,
          mode === "live"
            ? "border-primary text-foreground"
            : "border-transparent text-muted-foreground hover:text-foreground",
        )}
      >
        <Radio className={cn("size-3.5", mode === "live" ? "text-primary" : "text-muted-foreground")} />
        Live
      </button>
      <button
        type="button"
        aria-pressed={mode === "demo"}
        onClick={() => setMode("demo")}
        className={cn(
          base,
          mode === "demo"
            ? "border-warning text-warning"
            : "border-transparent text-muted-foreground hover:text-foreground",
        )}
      >
        <FlaskConical className="size-3.5" />
        Demo
      </button>
    </div>
  );
}

export function DemoBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center whitespace-nowrap border border-warning/50 bg-warning/10 px-1.5 py-0.5 font-mono text-[10px] font-medium tracking-[0.08em] text-warning",
        className,
      )}
    >
      DEMO DATA
    </span>
  );
}

export function useSatCheckerConnection() {
  const { hydrated } = useOrbitGuard();
  const ping = useServerFn(checkSatChecker);
  return useQuery({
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
}

function ConnectionStatusChip() {
  const connection = useSatCheckerConnection();
  if (connection.isPending || connection.isFetching) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap font-mono text-[11px] text-muted-foreground">
        <Loader2 className="size-3 animate-spin" />
        API…
      </span>
    );
  }
  if (connection.data?.ok) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap font-mono text-[11px] text-muted-foreground">
        <CheckCircle2 className="size-3 text-success" />
        <span className="text-foreground/90">SatChecker</span>
        {connection.data.latencyMs !== null && (
          <span className="tabular-nums text-muted-foreground">{connection.data.latencyMs}ms</span>
        )}
      </span>
    );
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap font-mono text-[11px] text-destructive">
      <XCircle className="size-3" />
      Offline
    </span>
  );
}

function SidebarConnectionFooter() {
  const connection = useSatCheckerConnection();
  const { mode } = useOrbitGuard();
  return (
    <div className="border-t border-sidebar-border/80 px-5 py-4">
      <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
        <span className="tracking-[0.06em] uppercase text-muted-foreground">SatChecker</span>
        {connection.isPending || connection.isFetching ? (
          <span className="inline-flex items-center gap-1 text-muted-foreground">
            <Loader2 className="size-3 animate-spin" /> Check
          </span>
        ) : connection.data?.ok ? (
          <span className="inline-flex items-center gap-1 text-success">
            <CheckCircle2 className="size-3" /> Online
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-destructive">
            <XCircle className="size-3" /> Offline
          </span>
        )}
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-2 font-mono text-[10.5px] text-muted-foreground">
        <span>{mode === "demo" ? "DEMO DATA mode" : "IAU CPS proxy"}</span>
        <span className="tabular-nums">
          {connection.data?.latencyMs != null ? `${connection.data.latencyMs} ms` : "–"}
        </span>
      </div>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { mode, plan } = useOrbitGuard();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const meta = ROUTE_META[pathname] ?? ROUTE_META["/"]!;

  const sessionContext = plan
    ? `${plan.session.date} · ${formatTime(plan.session.sessionStartMs, plan.session.timezone)}–${formatTime(plan.session.sessionEndMs, plan.session.timezone)}`
    : null;

  return (
    <div className="relative min-h-screen overflow-x-clip bg-background text-foreground">
      {/* Layered deep-space astrophotography environment */}
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#05070d]">
        <img
          src={deepSpaceBg}
          alt=""
          width={1600}
          height={1000}
          fetchPriority="high"
          referrerPolicy="no-referrer"
          className="animate-sky-drift h-full w-full object-cover opacity-65 select-none"
        />
        <div className="absolute inset-0 bg-gradient-to-b from-[#05070d]/55 via-[#05070d]/42 to-[#05070d]/78" />
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_25%,rgba(5,7,13,0.72)_100%)]" />
        <div className="bg-sky-grid absolute inset-0" />
      </div>

      {/* Compact near-black observatory sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-sidebar-border/80 bg-[#070b12]/90 backdrop-blur-md lg:flex">
        <Link to="/" className="flex h-16 items-center border-b border-sidebar-border/80 px-5">
          <Logo />
        </Link>
        <div className="px-5 pt-6 pb-2">
          <p className="font-mono text-[10px] font-medium tracking-[0.16em] uppercase text-muted-foreground/75">
            Observatory
          </p>
        </div>
        <nav aria-label="Main" className="flex-1 space-y-0.5 py-1">
          {NAV.map((item) => {
            const active = pathname === item.to;
            return (
              <Link
                key={item.to}
                to={item.to}
                activeOptions={{ exact: true }}
                className={cn(
                  "group relative flex items-center gap-3 px-5 py-2.5 text-[13px] font-medium transition-colors",
                  active
                    ? "bg-[#151c27]/75 text-foreground"
                    : "text-muted-foreground hover:bg-[#151c27]/40 hover:text-foreground",
                )}
              >
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-y-1.5 left-0 w-[2px] bg-primary"
                  />
                )}
                <item.icon
                  className={cn(
                    "size-4 shrink-0 transition-colors",
                    active ? "text-primary" : "text-muted-foreground/75 group-hover:text-foreground",
                  )}
                />
                <span className="truncate">{item.label}</span>
              </Link>
            );
          })}
        </nav>
        <SidebarConnectionFooter />
      </aside>

      <div className="relative z-10 min-w-0 lg:pl-60">
        <header className="sticky top-0 z-20 border-b border-border/75 bg-[#05070d]/82 backdrop-blur-md">
          <div className="flex h-16 items-center justify-between gap-4 px-4 sm:px-7">
            <div className="flex min-w-0 items-center gap-3">
              <Link to="/" className="shrink-0 lg:hidden">
                <Logo />
              </Link>
              <div className="hidden min-w-0 items-center gap-3 lg:flex">
                <span className="font-mono text-[10.5px] tracking-[0.12em] uppercase text-muted-foreground/85">
                  {meta.code}
                </span>
                <span aria-hidden="true" className="text-border">
                  /
                </span>
                <span className="truncate text-[13px] font-medium text-foreground">{meta.title}</span>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-4">
              {sessionContext && (
                <span className="hidden whitespace-nowrap font-mono text-[11px] tabular-nums text-muted-foreground xl:inline">
                  {sessionContext}
                </span>
              )}
              <div className="hidden md:flex">
                <ConnectionStatusChip />
              </div>
              {mode === "demo" && <DemoBadge className="hidden sm:inline-flex" />}
              <ModeSwitch className="hidden sm:inline-flex" />
            </div>
          </div>

          <nav
            aria-label="Main"
            className="flex gap-1 overflow-x-auto border-t border-border/60 px-3 py-1 lg:hidden"
          >
            {NAV.map((item) => {
              const active = pathname === item.to;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  activeOptions={{ exact: true }}
                  className={cn(
                    "flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-3 py-1.5 text-xs font-medium transition-colors",
                    active
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  <item.icon className={cn("size-3.5", active && "text-primary")} />
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <div className="flex items-center justify-between gap-2 border-t border-border/60 px-4 py-1.5 sm:hidden">
            <ModeSwitch />
            <ConnectionStatusChip />
          </div>
        </header>

        {mode === "demo" && (
          <div
            role="status"
            className="border-b border-warning/35 bg-warning/8 px-4 py-1.5 text-center font-mono text-[11px] text-warning sm:px-7"
          >
            DEMO DATA active · synthetic sample passes, not live SatChecker or CelesTrak predictions.
          </div>
        )}

        <main className="mx-auto w-full max-w-[1440px] px-4 py-7 sm:px-7 sm:py-9">{children}</main>
      </div>
    </div>
  );
}
