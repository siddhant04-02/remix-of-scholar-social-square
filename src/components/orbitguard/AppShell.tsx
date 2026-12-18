import { Link } from "@tanstack/react-router";
import { BookOpen, CalendarClock, LayoutDashboard, LineChart, Radio, FlaskConical } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

import { Logo } from "./Logo";
import { useOrbitGuard } from "./store";

const NAV = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard },
  { to: "/planner", label: "Observation Planner", icon: CalendarClock },
  { to: "/results", label: "Plan Results", icon: LineChart },
  { to: "/methodology", label: "Data & Methodology", icon: BookOpen },
] as const;

function ModeSwitch({ className }: { className?: string }) {
  const { mode, setMode } = useOrbitGuard();
  const base =
    "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <div
      role="group"
      aria-label="Prediction mode"
      className={cn("inline-flex rounded-lg border border-border bg-surface p-1", className)}
    >
      <button
        type="button"
        aria-pressed={mode === "live"}
        onClick={() => setMode("live")}
        className={cn(
          base,
          mode === "live"
            ? "bg-primary text-primary-foreground"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        <Radio className="size-3.5" /> Live Prediction
      </button>
      <button
        type="button"
        aria-pressed={mode === "demo"}
        onClick={() => setMode("demo")}
        className={cn(
          base,
          mode === "demo"
            ? "bg-warning text-primary-foreground"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        <FlaskConical className="size-3.5" /> Demo Mode
      </button>
    </div>
  );
}

export function DemoBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md border border-warning/60 bg-warning/15 px-2 py-0.5 font-mono text-[11px] font-bold tracking-widest text-warning",
        className,
      )}
    >
      DEMO DATA
    </span>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { mode } = useOrbitGuard();
  return (
    <div className="min-h-screen bg-background bg-starfield text-foreground">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-sidebar-border bg-sidebar lg:flex">
        <Link to="/" className="flex h-16 items-center border-b border-sidebar-border px-5">
          <Logo />
        </Link>
        <nav aria-label="Main" className="flex-1 space-y-1 p-3">
          {NAV.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              activeOptions={{ exact: true }}
              className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
              activeProps={{
                className: "bg-sidebar-accent text-foreground shadow-[inset_3px_0_0_var(--primary)]",
              }}
            >
              <item.icon className="size-4.5 shrink-0" />
              {item.label}
            </Link>
          ))}
        </nav>
        <p className="border-t border-sidebar-border p-4 text-xs leading-relaxed text-muted-foreground">
          Satellite predictions from IAU CPS SatChecker. Results are predictions, not guarantees.
        </p>
      </aside>

      <div className="lg:pl-64">
        <header className="sticky top-0 z-20 border-b border-border bg-background/90 backdrop-blur-sm">
          <div className="flex h-16 items-center justify-between gap-3 px-4 sm:px-6">
            <Link to="/" className="lg:hidden">
              <Logo />
            </Link>
            <p className="hidden text-sm text-muted-foreground lg:block">
              Satellite-aware astronomical observation planning
            </p>
            <div className="flex items-center gap-3">
              {mode === "demo" && <DemoBadge />}
              <ModeSwitch className="hidden sm:inline-flex" />
            </div>
          </div>
          <nav
            aria-label="Main"
            className="flex gap-1 overflow-x-auto border-t border-border px-3 py-2 lg:hidden"
          >
            {NAV.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                activeOptions={{ exact: true }}
                className="flex shrink-0 items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
                activeProps={{ className: "bg-secondary text-foreground" }}
              >
                <item.icon className="size-4" />
                {item.label}
              </Link>
            ))}
          </nav>
          <div className="border-t border-border px-4 py-2 sm:hidden">
            <ModeSwitch />
          </div>
        </header>

        {mode === "demo" && (
          <div
            role="status"
            className="border-b border-warning/40 bg-warning/10 px-4 py-2 text-center text-xs font-medium text-warning sm:px-6"
          >
            Demo Mode is on: satellite passes are synthetic sample data, not real SatChecker or
            CelesTrak predictions.
          </div>
        )}

        <main className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-6">{children}</main>
      </div>
    </div>
  );
}
