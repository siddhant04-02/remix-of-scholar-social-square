import type { ReactNode } from "react";

import heroObservatorySky from "@/assets/images/hero_observatory_sky_1797621466024.svg";
import nebulaPlateSubtle from "@/assets/images/nebula_plate_subtle_1797621466166.svg";

/**
 * Full-bleed photographic hero composition overlaying a restrained technical
 * observatory reticle directly onto the real generated Milky Way sky photograph.
 * Pure geometric instrument overlay — zero invented numbers or fake telemetry.
 */
export function ObservatoryHeroVisual({ children }: { children: ReactNode }) {
  return (
    <section className="relative overflow-hidden rounded-md border border-border/80 bg-[#05070d]">
      {/* Real wide-field astrophotography background */}
      <img
        src={heroObservatorySky}
        alt="Deep-space Milky Way rising above a high-altitude silhouetted observatory mountain ridge"
        width={1600}
        height={900}
        fetchPriority="high"
        referrerPolicy="no-referrer"
        className="absolute inset-0 h-full w-full object-cover object-bottom select-none"
      />
      {/* Multi-stop dark scrim so left editorial typography stays razor-sharp while Milky Way shines on the right */}
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-gradient-to-r from-[#05070d]/92 via-[#05070d]/62 to-[#05070d]/22"
      />
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-gradient-to-t from-[#05070d]/85 via-transparent to-[#05070d]/35"
      />

      {/* Technical SVG viewing cone / FOV / crossing trajectory anchored over the right sky */}
      <svg
        viewBox="0 0 960 440"
        preserveAspectRatio="xMaxYMax slice"
        className="pointer-events-none absolute inset-0 hidden h-full w-full md:block"
        aria-hidden="true"
      >
        {/* Subtle altitude dome arcs rising from the mountain ridge site */}
        <path
          d="M 455 392 A 255 255 0 0 1 935 392"
          fill="none"
          stroke="#a6ddf7"
          strokeOpacity="0.16"
          strokeWidth="1"
          strokeDasharray="3 6"
        />
        <path
          d="M 535 392 A 175 175 0 0 1 885 392"
          fill="none"
          stroke="#a6ddf7"
          strokeOpacity="0.12"
          strokeWidth="0.9"
          strokeDasharray="2 7"
        />
        {/* Horizon reference baseline */}
        <line
          x1="440"
          y1="392"
          x2="940"
          y2="392"
          stroke="#e8edf4"
          strokeOpacity="0.2"
          strokeWidth="0.9"
        />
        {/* Zenith tick */}
        <line
          x1="712"
          y1="392"
          x2="712"
          y2="68"
          stroke="#a6ddf7"
          strokeOpacity="0.18"
          strokeWidth="0.8"
          strokeDasharray="2 6"
        />

        {/* Telescope viewing cone */}
        <polygon
          points="712,390 644,166 782,190"
          fill="#70d5e8"
          fillOpacity="0.06"
          stroke="#70d5e8"
          strokeOpacity="0.45"
          strokeWidth="1"
        />

        {/* Circular FOV aperture reticle */}
        <circle
          cx="713"
          cy="178"
          r="56"
          fill="#70d5e8"
          fillOpacity="0.05"
          stroke="#70d5e8"
          strokeOpacity="0.72"
          strokeWidth="1.2"
          strokeDasharray="5 4"
        />
        <circle cx="713" cy="178" r="34" fill="none" stroke="#a6ddf7" strokeOpacity="0.24" strokeWidth="0.8" />
        {/* Precision boresight ticks */}
        <line x1="713" y1="112" x2="713" y2="128" stroke="#70d5e8" strokeOpacity="0.75" strokeWidth="1" />
        <line x1="713" y1="228" x2="713" y2="244" stroke="#70d5e8" strokeOpacity="0.75" strokeWidth="1" />
        <line x1="647" y1="178" x2="663" y2="178" stroke="#70d5e8" strokeOpacity="0.75" strokeWidth="1" />
        <line x1="763" y1="178" x2="779" y2="178" stroke="#70d5e8" strokeOpacity="0.75" strokeWidth="1" />
        {/* Target center star */}
        <circle cx="713" cy="178" r="3.2" fill="#ffffff" />

        {/* Satellite crossing trajectory (warm amber) */}
        <path
          d="M 526 118 Q 710 162 918 238"
          fill="none"
          stroke="#d8a65b"
          strokeOpacity="0.8"
          strokeWidth="1.3"
          strokeDasharray="6 4"
        />
        {/* Predicted crossing intersection points inside FOV */}
        <circle cx="678" cy="158" r="4" fill="#05070d" stroke="#d8a65b" strokeWidth="1.5" />
        <circle cx="752" cy="179" r="3" fill="#d8a65b" />

        {/* Clear outer orbit path (ice blue) */}
        <path
          d="M 548 68 Q 736 48 920 112"
          fill="none"
          stroke="#a6ddf7"
          strokeOpacity="0.38"
          strokeWidth="0.95"
          strokeDasharray="3 5"
        />
        <circle cx="812" cy="76" r="2.2" fill="#a6ddf7" fillOpacity="0.8" />

        {/* Site marker anchored on ridge */}
        <circle cx="712" cy="392" r="4.5" fill="#05070d" stroke="#70d5e8" strokeWidth="1.3" />
        <circle cx="712" cy="392" r="1.6" fill="#e8edf4" />

        {/* Subtle technical identifiers */}
        <text
          x="778"
          y="134"
          className="fill-[#a6ddf7] font-mono text-[10px] tracking-[0.1em]"
          fillOpacity="0.85"
        >
          FOV APERTURE
        </text>
        <text
          x="782"
          y="214"
          className="fill-[#d8a65b] font-mono text-[10px] tracking-[0.1em]"
          fillOpacity="0.9"
        >
          PASS CROSSING
        </text>
        <text
          x="726"
          y="386"
          className="fill-[#aeb9c8] font-mono text-[9.5px] tracking-[0.1em]"
          fillOpacity="0.8"
        >
          SITE DATUM
        </text>
        <text
          x="832"
          y="72"
          className="fill-[#aeb9c8] font-mono text-[9.5px] tracking-[0.1em]"
          fillOpacity="0.65"
        >
          CLEAR ORBIT
        </text>
      </svg>

      {/* Foreground editorial content */}
      <div className="relative z-10 flex min-h-[340px] flex-col justify-center px-6 py-10 sm:min-h-[390px] sm:px-10 sm:py-14 lg:max-w-[58%]">
        {children}
      </div>
    </section>
  );
}

/** Subtle survey-plate image band used behind section headers on secondary routes. */
export function SurveyPlateBackdrop({ className = "" }: { className?: string }) {
  return (
    <div aria-hidden="true" className={`pointer-events-none absolute inset-0 overflow-hidden ${className}`}>
      <img
        src={nebulaPlateSubtle}
        alt=""
        width={1200}
        height={300}
        fetchPriority="high"
        referrerPolicy="no-referrer"
        className="h-full w-full object-cover object-right-top opacity-45 select-none"
      />
      <div className="absolute inset-0 bg-gradient-to-r from-[#05070d]/92 via-[#05070d]/75 to-[#05070d]/45" />
      <div className="absolute inset-0 bg-gradient-to-b from-transparent to-[#05070d]/92" />
    </div>
  );
}

export function CoordinateReticle({
  latitude,
  longitude,
  elevation,
}: {
  latitude: string;
  longitude: string;
  elevation: string;
}) {
  const lat = Number(latitude);
  const lon = Number(longitude);
  const valid =
    latitude.trim() !== "" &&
    longitude.trim() !== "" &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180;

  const px = valid ? 16 + ((lon + 180) / 360) * 268 : null;
  const py = valid ? 14 + ((90 - lat) / 180) * 112 : null;

  return (
    <div className="rounded-md border border-border/80 bg-[#05070d]/70 p-3.5">
      <div className="mb-2 flex items-center justify-between gap-2 font-mono text-[10.5px]">
        <span className="tracking-[0.08em] uppercase text-muted-foreground">Site reticle</span>
        <span className="tabular-nums text-foreground">
          {valid
            ? `${lat.toFixed(2)}°, ${lon.toFixed(2)}°${elevation.trim() && Number.isFinite(Number(elevation)) ? ` · ${elevation}m` : ""}`
            : "Awaiting coords"}
        </span>
      </div>
      <svg
        viewBox="0 0 300 140"
        className="h-auto w-full"
        role="img"
        aria-label="Equirectangular latitude and longitude coordinate reticle"
      >
        <rect x="16" y="14" width="268" height="112" fill="#05070d" stroke="var(--border)" strokeWidth="0.9" />
        {[-120, -60, 0, 60, 120].map((l) => {
          const x = 16 + ((l + 180) / 360) * 268;
          return (
            <line
              key={l}
              x1={x}
              y1="14"
              x2={x}
              y2="126"
              stroke="var(--border)"
              strokeWidth={l === 0 ? "0.9" : "0.6"}
              strokeOpacity={l === 0 ? "0.9" : "0.45"}
              strokeDasharray={l === 0 ? undefined : "2 3"}
            />
          );
        })}
        {[-60, -30, 0, 30, 60].map((l) => {
          const y = 14 + ((90 - l) / 180) * 112;
          return (
            <line
              key={l}
              x1="16"
              y1={y}
              x2="284"
              y2={y}
              stroke="var(--border)"
              strokeWidth={l === 0 ? "0.9" : "0.6"}
              strokeOpacity={l === 0 ? "0.9" : "0.45"}
              strokeDasharray={l === 0 ? undefined : "2 3"}
            />
          );
        })}
        <text x="20" y="25" className="fill-muted-foreground font-mono text-[7.5px]">+90°</text>
        <text x="20" y="122" className="fill-muted-foreground font-mono text-[7.5px]">-90°</text>
        <text x="150" y="136" textAnchor="middle" className="fill-muted-foreground font-mono text-[7.5px]">0°</text>
        <text x="16" y="136" className="fill-muted-foreground font-mono text-[7.5px]">-180°</text>
        <text x="284" y="136" textAnchor="end" className="fill-muted-foreground font-mono text-[7.5px]">+180°</text>
        {px !== null && py !== null && (
          <g>
            <line x1={px} y1="14" x2={px} y2="126" stroke="var(--primary)" strokeOpacity="0.45" strokeWidth="0.85" />
            <line x1="16" y1={py} x2="284" y2={py} stroke="var(--primary)" strokeOpacity="0.45" strokeWidth="0.85" />
            <circle cx={px} cy={py} r="6.5" fill="var(--primary)" fillOpacity="0.14" stroke="var(--primary)" strokeWidth="1.2" />
            <circle cx={px} cy={py} r="2.2" fill="#ffffff" />
          </g>
        )}
      </svg>
    </div>
  );
}

export function FovSchematic({
  fovRadius,
  minAltitude,
  bufferMin,
}: {
  fovRadius: string;
  minAltitude: string;
  bufferMin: string;
}) {
  const rText = fovRadius.trim() && Number.isFinite(Number(fovRadius)) ? `${fovRadius}°` : "r";
  const altText = minAltitude.trim() && Number.isFinite(Number(minAltitude)) ? `${minAltitude}°` : "–";
  const bufText = bufferMin.trim() && Number.isFinite(Number(bufferMin)) ? `${bufferMin} min` : "0 min";
  return (
    <div className="flex flex-col items-start gap-5 border-t border-border/75 pt-5 sm:flex-row sm:items-center">
      <svg
        viewBox="0 0 112 112"
        className="size-24 shrink-0"
        role="img"
        aria-label="Circular telescope field-of-view schematic"
      >
        <circle cx="56" cy="56" r="46" fill="#05070d" stroke="var(--border)" strokeWidth="0.9" />
        <line x1="10" y1="56" x2="102" y2="56" stroke="var(--border)" strokeWidth="0.7" strokeDasharray="2 3" />
        <line x1="56" y1="10" x2="56" y2="102" stroke="var(--border)" strokeWidth="0.7" strokeDasharray="2 3" />
        <circle
          cx="56"
          cy="56"
          r="34"
          fill="var(--primary)"
          fillOpacity="0.06"
          stroke="var(--primary)"
          strokeWidth="1.3"
          strokeDasharray="4 3"
        />
        <path d="M 16 32 L 96 72" stroke="var(--warning)" strokeWidth="1.2" strokeDasharray="4 3" />
        <circle cx="56" cy="56" r="2.6" fill="#ffffff" />
        <line x1="56" y1="56" x2="90" y2="56" stroke="var(--accent)" strokeWidth="1.3" />
        <text x="73" y="51" textAnchor="middle" className="fill-accent font-mono text-[8.5px]">
          {rText}
        </text>
      </svg>
      <div className="space-y-1.5 text-xs text-muted-foreground">
        <p className="font-display text-[13px] font-medium text-foreground">Circular FOV prototype model</p>
        <p className="max-w-xl leading-relaxed">
          SatChecker evaluates illuminated satellites crossing within a circular radius around the target
          coordinates (J2000). Positions outside the requested radius are filtered out locally.
        </p>
        <p className="font-mono text-[11px] tabular-nums text-foreground">
          Radius {rText} · Min altitude {altText} · Safety buffer ±{bufText}
        </p>
      </div>
    </div>
  );
}
