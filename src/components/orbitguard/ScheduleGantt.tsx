import { useMemo, useState } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatTime, formatUtc } from "@/lib/orbitguard/time";
import type { Block, PlanResult, SatPass, Schedule, Target } from "@/lib/orbitguard/types";
import { cn } from "@/lib/utils";

type ViewMode = "compare" | "optimized" | "original";

function clampPct(value: number): number {
  return Math.max(0, Math.min(100, value));
}

function buildTicks(startMs: number, endMs: number, count = 6): number[] {
  const span = endMs - startMs;
  if (span <= 0) return [startMs];
  const out: number[] = [];
  for (let i = 0; i <= count; i++) {
    out.push(startMs + (span * i) / count);
  }
  return out;
}

function TimelineTrack({
  target,
  block,
  passes,
  startMs,
  endMs,
  bufferMs,
  tz,
  variant,
  compact = false,
}: {
  target: Target;
  block: Block | undefined;
  passes: SatPass[];
  startMs: number;
  endMs: number;
  bufferMs: number;
  tz: string;
  variant: "original" | "optimized";
  compact?: boolean;
}) {
  const span = Math.max(1, endMs - startMs);
  const toPct = (ms: number) => clampPct(((ms - startMs) / span) * 100);

  const blockLeft = block ? toPct(block.startMs) : 0;
  const blockWidth = block ? Math.max(1.2, toPct(block.endMs) - blockLeft) : 0;
  const bufLeft = block && bufferMs > 0 ? toPct(block.startMs - bufferMs) : blockLeft;
  const bufWidth =
    block && bufferMs > 0 ? Math.max(blockWidth, toPct(block.endMs + bufferMs) - bufLeft) : 0;

  return (
    <div
      className={cn(
        "relative w-full overflow-hidden rounded-[3px] border border-border/70 bg-[#05070d]/82",
        compact ? "h-6" : "h-9",
      )}
    >
      {/* Quarter-session hairline ticks */}
      {[25, 50, 75].map((pct) => (
        <span
          key={pct}
          aria-hidden="true"
          style={{ left: `${pct}%` }}
          className="pointer-events-none absolute inset-y-0 w-px bg-border/35"
        />
      ))}

      {/* Safety buffer region */}
      {block && bufferMs > 0 && (
        <div
          aria-hidden="true"
          style={{ left: `${bufLeft}%`, width: `${bufWidth}%` }}
          className="pointer-events-none absolute inset-y-1 border border-dashed border-accent/35 bg-accent/8"
        />
      )}

      {/* Scheduled exposure block */}
      {block ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              style={{ left: `${blockLeft}%`, width: `${blockWidth}%` }}
              className={cn(
                "absolute inset-y-1 flex min-w-[6px] cursor-pointer items-center overflow-hidden rounded-[2px] px-1.5 text-left font-mono text-[10px] font-medium transition-opacity hover:opacity-90 focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-primary",
                variant === "optimized"
                  ? "border border-primary/80 bg-primary/22 text-foreground"
                  : "border border-[#506075] bg-[#1c2635] text-muted-foreground",
              )}
              aria-label={`${variant === "optimized" ? "Optimised" : "Original"} slot for ${target.name}: ${formatTime(block.startMs, tz)} to ${formatTime(block.endMs, tz)}, ${block.interference} predicted crossings`}
            >
              {!compact && blockWidth > 10 && (
                <span className="truncate">
                  {target.durationMin}m · {block.interference}
                </span>
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-xs border border-border bg-popover text-popover-foreground">
            <p className="font-display text-xs font-medium text-foreground">
              {target.name} ({variant === "optimized" ? "Optimised" : "Original"})
            </p>
            <p className="mt-1 font-mono text-[11px] tabular-nums text-muted-foreground">
              {formatTime(block.startMs, tz)}–{formatTime(block.endMs, tz)} ({tz})
            </p>
            <p className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {formatUtc(block.startMs)} – {formatUtc(block.endMs).slice(11)}
            </p>
            <div className="mt-1.5 space-y-0.5 text-[11px]">
              <p>
                Exposure: {target.durationMin} min
                {bufferMs > 0 ? ` (±${Math.round(bufferMs / 60_000)} min buffer)` : ""}
              </p>
              <p>
                Altitude: {block.minAlt.toFixed(1)}° to {block.maxAlt.toFixed(1)}°
              </p>
              <p className={block.interference > 0 ? "text-warning" : "text-success"}>
                Predicted crossings: {block.interference}
              </p>
            </div>
          </TooltipContent>
        </Tooltip>
      ) : (
        <span className="absolute inset-y-0 left-2 flex items-center font-mono text-[10px] text-muted-foreground">
          Unscheduled
        </span>
      )}

      {/* Predicted satellite pass event markers (restrained warm amber) */}
      {passes.map((p, idx) => {
        const left = toPct(p.closestMs);
        return (
          <Tooltip key={`${target.id}-${p.noradId ?? p.name}-${idx}`}>
            <TooltipTrigger asChild>
              <span
                tabIndex={0}
                style={{ left: `${left}%` }}
                className="absolute top-0 bottom-0 z-10 w-[1.5px] -translate-x-1/2 cursor-pointer bg-warning/85 transition-transform hover:scale-x-150 focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-warning"
                aria-label={`Satellite pass ${p.name} at ${formatUtc(p.closestMs, true)}`}
              />
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-xs border border-border bg-popover text-popover-foreground">
              <p className="text-xs font-medium text-warning">{p.name}</p>
              <p className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {p.noradId !== null ? `NORAD ${p.noradId} · ` : ""}
                {formatUtc(p.startMs, true)}
              </p>
              <p className="font-mono text-[11px] tabular-nums text-muted-foreground">
                Samples: {p.sampleCount}
                {p.angle !== null ? ` · Min sep: ${p.angle.toFixed(3)}°` : ""}
              </p>
            </TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}

export function ScheduleGantt({ plan }: { plan: PlanResult }) {
  const [view, setView] = useState<ViewMode>("compare");
  const { sessionStartMs, sessionEndMs, timezone, bufferMin } = plan.session;
  const bufferMs = bufferMin * 60_000;
  const ticks = useMemo(() => buildTicks(sessionStartMs, sessionEndMs, 6), [sessionStartMs, sessionEndMs]);

  const blockMap = (schedule: Schedule) =>
    new Map(schedule.blocks.map((b) => [b.targetId, b]));
  const origMap = useMemo(() => blockMap(plan.original), [plan.original]);
  const optMap = useMemo(() => blockMap(plan.optimized), [plan.optimized]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/65 pb-3">
        <div role="group" aria-label="Timeline view" className="inline-flex items-center gap-4">
          {(
            [
              { id: "compare", label: "Side-by-side" },
              { id: "optimized", label: "Optimised" },
              { id: "original", label: "Original" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={view === opt.id}
              onClick={() => setView(opt.id)}
              className={cn(
                "-mb-[13px] cursor-pointer whitespace-nowrap border-b-2 px-0.5 pb-3 text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-primary",
                view === opt.id
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {/* Crisp flat legend */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[10.5px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-4 rounded-[1px] border border-primary/80 bg-primary/22" />
            Optimised
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-4 rounded-[1px] border border-[#506075] bg-[#1c2635]" />
            Original
          </span>
          {bufferMin > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-4 border border-dashed border-accent/45 bg-accent/10" />
              Buffer ±{bufferMin}m
            </span>
          )}
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-[1.5px] bg-warning" />
            Predicted pass
          </span>
        </div>
      </div>

      <div className="overflow-x-auto pb-1">
        <div className="min-w-[600px] space-y-3.5">
          {/* Time axis header */}
          <div className="grid grid-cols-[11rem_minmax(0,1fr)] items-end gap-3">
            <span className="font-mono text-[10.5px] tracking-[0.06em] uppercase text-muted-foreground">
              Target ({timezone})
            </span>
            <div className="relative h-5 border-b border-border/75">
              {ticks.map((t, i) => {
                const pct = (i / Math.max(1, ticks.length - 1)) * 100;
                return (
                  <span
                    key={t}
                    style={{ left: `${pct}%` }}
                    className={cn(
                      "absolute bottom-1 font-mono text-[10px] tabular-nums text-muted-foreground",
                      i === 0
                        ? "translate-x-0"
                        : i === ticks.length - 1
                          ? "-translate-x-full"
                          : "-translate-x-1/2",
                    )}
                  >
                    {formatTime(t, timezone)}
                  </span>
                );
              })}
            </div>
          </div>

          {/* Target rows */}
          <div className="space-y-3">
            {plan.targets.map((target) => {
              const passes = plan.passesByTarget[target.id] ?? [];
              const orig = origMap.get(target.id);
              const opt = optMap.get(target.id);
              const deltaMin =
                orig && opt ? Math.round((opt.startMs - orig.startMs) / 60_000) : null;

              return (
                <div
                  key={target.id}
                  className="grid grid-cols-[11rem_minmax(0,1fr)] items-center gap-3"
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium text-foreground">{target.name}</p>
                    <p className="font-mono text-[10px] tabular-nums text-muted-foreground">
                      {target.priority} · {target.durationMin}m
                      {view === "compare" && deltaMin !== null && deltaMin !== 0 && (
                        <span className="ml-1 text-accent">
                          ({deltaMin > 0 ? `+${deltaMin}` : deltaMin}m)
                        </span>
                      )}
                    </p>
                  </div>

                  {view === "compare" ? (
                    <div className="space-y-1">
                      <TimelineTrack
                        target={target}
                        block={orig}
                        passes={passes}
                        startMs={sessionStartMs}
                        endMs={sessionEndMs}
                        bufferMs={bufferMs}
                        tz={timezone}
                        variant="original"
                        compact
                      />
                      <TimelineTrack
                        target={target}
                        block={opt}
                        passes={passes}
                        startMs={sessionStartMs}
                        endMs={sessionEndMs}
                        bufferMs={bufferMs}
                        tz={timezone}
                        variant="optimized"
                        compact
                      />
                    </div>
                  ) : (
                    <TimelineTrack
                      target={target}
                      block={view === "optimized" ? opt : orig}
                      passes={passes}
                      startMs={sessionStartMs}
                      endMs={sessionEndMs}
                      bufferMs={bufferMs}
                      tz={timezone}
                      variant={view}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
