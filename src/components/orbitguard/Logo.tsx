import { cn } from "@/lib/utils";

/** Minimal aperture reticle with tilted orbital track and single passing body. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={cn("size-7", className)} aria-hidden="true">
      <ellipse
        cx="32"
        cy="32"
        rx="26"
        ry="10.5"
        transform="rotate(-26 32 32)"
        fill="none"
        stroke="var(--primary)"
        strokeOpacity="0.9"
        strokeWidth="2.4"
      />
      <circle cx="32" cy="32" r="10" fill="none" stroke="var(--foreground)" strokeWidth="2.2" />
      <line x1="32" y1="18" x2="32" y2="24" stroke="var(--muted-foreground)" strokeWidth="1.6" />
      <line x1="32" y1="40" x2="32" y2="46" stroke="var(--muted-foreground)" strokeWidth="1.6" />
      <line x1="18" y1="32" x2="24" y2="32" stroke="var(--muted-foreground)" strokeWidth="1.6" />
      <line x1="40" y1="32" x2="46" y2="32" stroke="var(--muted-foreground)" strokeWidth="1.6" />
      <circle cx="32" cy="32" r="2.2" fill="var(--foreground)" />
      <circle cx="53.5" cy="20.5" r="3.4" fill="var(--warning)" />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("flex items-center gap-2.5", className)}>
      <LogoMark />
      <span className="font-display text-[17px] font-medium tracking-[-0.02em] text-foreground">
        Orbit<span className="text-primary">Guard</span>
      </span>
    </span>
  );
}
