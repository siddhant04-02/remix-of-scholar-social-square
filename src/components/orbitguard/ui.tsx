import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import type { Priority } from "@/lib/orbitguard/types";

export function PageHeader({
  eyebrow,
  title,
  subtitle,
  actions,
  className,
}: {
  eyebrow?: string;
  title: string;
  subtitle: string;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn(
        "mb-7 flex flex-wrap items-end justify-between gap-4 border-b border-border/75 pb-5",
        className,
      )}
    >
      <div className="min-w-0">
        {eyebrow && (
          <p className="mb-1.5 font-mono text-[11px] font-medium tracking-[0.14em] uppercase text-primary/90">
            {eyebrow}
          </p>
        )}
        <h1 className="font-display text-[1.75rem] leading-tight font-medium tracking-[-0.025em] text-foreground sm:text-[2.05rem]">
          {title}
        </h1>
        <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-muted-foreground">{subtitle}</p>
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Panel({
  title,
  description,
  actions,
  children,
  variant = "surface",
  className,
}: {
  title?: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  variant?: "surface" | "open" | "midnight";
  className?: string;
}) {
  const variantStyles = {
    surface: "rounded-md border border-border/80 bg-[#111824]/78 p-5 backdrop-blur-sm sm:p-6",
    midnight: "rounded-md border border-border/75 bg-[#0b101a]/86 p-5 backdrop-blur-md sm:p-6",
    open: "border-t border-border/75 pt-5",
  };
  return (
    <section className={cn(variantStyles[variant], className)}>
      {(title || actions) && (
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            {title && (
              <h2 className="font-display text-[15px] font-medium tracking-[-0.01em] text-foreground">
                {title}
              </h2>
            )}
            {description && (
              <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted-foreground">
                {description}
              </p>
            )}
          </div>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Metric({
  label,
  value,
  unit,
  hint,
  tone = "default",
  variant = "open",
  className,
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  hint?: string;
  tone?: "default" | "primary" | "accent" | "success" | "warning" | "destructive";
  variant?: "open" | "panel";
  className?: string;
}) {
  const tones = {
    default: "text-foreground",
    primary: "text-primary",
    accent: "text-accent",
    success: "text-success",
    warning: "text-warning",
    destructive: "text-destructive",
  };
  return (
    <div
      className={cn(
        variant === "panel"
          ? "rounded-md border border-border/75 bg-[#0b101a]/78 p-4 backdrop-blur-sm sm:p-5"
          : "border-t border-border/80 pt-3.5 pb-1",
        className,
      )}
    >
      <p className="font-mono text-[10.5px] font-medium tracking-[0.08em] uppercase text-muted-foreground">
        {label}
      </p>
      <div className="mt-2 flex items-baseline gap-1.5">
        <p
          className={cn(
            "font-mono text-[1.75rem] leading-none font-medium tabular-nums sm:text-[2rem]",
            tones[tone],
          )}
        >
          {value}
        </p>
        {unit && <span className="font-mono text-xs text-muted-foreground">{unit}</span>}
      </div>
      {hint && <p className="mt-2 text-xs leading-snug text-muted-foreground">{hint}</p>}
    </div>
  );
}

const PRIORITY_DOT: Record<Priority, string> = {
  Critical: "bg-destructive",
  High: "bg-warning",
  Flexible: "bg-success",
};

const PRIORITY_TEXT: Record<Priority, string> = {
  Critical: "text-destructive",
  High: "text-warning",
  Flexible: "text-success",
};

/** Zero-pill priority readout using a crisp square marker and tabular label. */
export function PriorityBadge({ priority }: { priority: Priority }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap font-mono text-[11px] font-medium",
        PRIORITY_TEXT[priority],
      )}
    >
      <span aria-hidden="true" className={cn("size-1.5 shrink-0", PRIORITY_DOT[priority])} />
      {priority}
    </span>
  );
}

/** Colour for a predicted pass-event count relative to the highest count in view. */
export function riskTone(count: number, peak: number): "success" | "warning" | "destructive" {
  if (count === 0 || peak === 0) return "success";
  const r = count / peak;
  if (r <= 0.34) return "success";
  if (r <= 0.67) return "warning";
  return "destructive";
}

export function EventCount({ count, peak }: { count: number; peak: number }) {
  const tone = riskTone(count, peak);
  const styles = {
    success: "text-success",
    warning: "text-warning",
    destructive: "text-destructive",
  };
  return (
    <span className={cn("font-mono text-xs font-medium tabular-nums", styles[tone])}>{count}</span>
  );
}

export function EmptyState({
  icon,
  title,
  text,
  action,
  className,
}: {
  icon?: ReactNode;
  title: string;
  text: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-start border-t border-b border-dashed border-border/80 py-9 text-left sm:items-center sm:text-center",
        className,
      )}
    >
      {icon && <div className="mb-3 text-muted-foreground/75">{icon}</div>}
      <h3 className="font-display text-sm font-medium text-foreground">{title}</h3>
      <p className="mt-1.5 max-w-md text-xs leading-relaxed text-muted-foreground">{text}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
