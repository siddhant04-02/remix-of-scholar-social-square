import { cn } from "@/lib/utils";

/** Orbital ring around a telescope aperture, with one satellite on the ring. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={cn("size-9", className)} aria-hidden="true">
      <defs>
        <linearGradient id="og-ring" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--primary)" />
          <stop offset="1" stopColor="var(--primary-glow)" />
        </linearGradient>
      </defs>
      <ellipse
        cx="32"
        cy="32"
        rx="26"
        ry="11"
        transform="rotate(-28 32 32)"
        fill="none"
        stroke="url(#og-ring)"
        strokeWidth="3"
      />
      <circle cx="32" cy="32" r="9.5" fill="none" stroke="var(--foreground)" strokeWidth="3" />
      <circle cx="32" cy="32" r="3" fill="var(--foreground)" />
      <circle cx="54.5" cy="19.5" r="4" fill="var(--primary-glow)" />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("flex items-center gap-2.5", className)}>
      <LogoMark />
      <span className="font-display text-lg font-semibold tracking-tight text-foreground">
        Orbit<span className="text-gradient-primary">Guard</span>
      </span>
    </span>
  );
}
