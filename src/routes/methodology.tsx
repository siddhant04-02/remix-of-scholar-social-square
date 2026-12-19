import { createFileRoute, Link } from "@tanstack/react-router";
import { AlertTriangle, ArrowRight, ExternalLink } from "lucide-react";

import { PageHeader, Panel } from "@/components/orbitguard/ui";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/methodology")({
  head: () => ({
    meta: [
      { title: "Data & Methodology — OrbitGuard" },
      {
        name: "description",
        content:
          "How OrbitGuard uses IAU CPS SatChecker predictions, target visibility and a greedy heuristic to schedule observations, and what its limits are.",
      },
      { property: "og:title", content: "Data & Methodology — OrbitGuard" },
      {
        property: "og:description",
        content: "Data sources, workflow, scheduling method and prediction limitations of OrbitGuard.",
      },
      { property: "og:type", content: "article" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Methodology,
});

const PIPELINE_STEPS = [
  { num: "01", title: "Site & session", text: "Coordinates, elevation, timezone, UTC & Julian Date window." },
  { num: "02", title: "SatChecker FOV", text: "Fair round-robin async tasks (max 4 in flight), illuminated_only=true, 60-min windows." },
  { num: "03", title: "Pass grouping", text: "1 Hz samples filtered to FOV radius and grouped (>30s gap splits)." },
  { num: "04", title: "Snapshot cache", text: "Exact-parameter IndexedDB snapshot with 30-min freshness window." },
  { num: "05", title: "Visibility check", text: "Memoised Astronomy Engine J2000 → EQD altitude across full block." },
  { num: "06", title: "Scheduling", text: "Baseline vs priority-ordered greedy heuristic with fair comparison." },
];

const LIMITATIONS = [
  {
    title: "Orbital-element freshness",
    text: "Predictions rely on the orbital elements available at or before the observing time. Older epochs accumulate larger along-track position errors.",
  },
  {
    title: "Illumination is not brightness",
    text: "OrbitGuard requests illuminated satellites only, but illumination does not establish apparent magnitude or whether a crossing leaves a visible streak.",
  },
  {
    title: "Crossings are not confirmed contamination",
    text: "Predicted FOV passages represent geometric modeling, not actual sensor saturation or ruined science frames.",
  },
  {
    title: "Priority-ordered greedy heuristic",
    text: "The scheduler orders targets Critical > High > Flexible and picks the lowest-crossing slot per target. It does not search every permutation for a global optimum.",
  },
  {
    title: "Circular FOV approximation",
    text: "This prototype models a circular radius around J2000 target coordinates rather than a rotated rectangular CCD footprint or slit spectrograph.",
  },
  {
    title: "Upstream availability & latency",
    text: "Live Prediction depends on IAU CPS SatChecker, CelesTrak and Space-Track availability. Multi-hour sessions may hit the 300-second (5-minute) shared deadline.",
  },
];

function ArchitectureDiagram() {
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-background/60 p-4">
      <svg
        viewBox="0 0 820 132"
        className="h-auto w-full min-w-[640px]"
        role="img"
        aria-label="OrbitGuard system architecture from browser planner through server proxy to SatChecker and local scheduling engine"
      >
        {/* Arrows */}
        {[
          [148, 66, 178, 66],
          [326, 66, 356, 66],
          [504, 66, 534, 66],
          [682, 66, 712, 66],
        ].map(([x1, y1, x2, y2], i) => (
          <g key={i}>
            <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--primary)" strokeWidth="1.4" />
            <polygon
              points={`${x2},${y2} ${Number(x2) - 6},${Number(y2) - 3.5} ${Number(x2) - 6},${Number(y2) + 3.5}`}
              fill="var(--primary)"
            />
          </g>
        ))}

        {/* Node 1 */}
        <rect x="8" y="28" width="140" height="76" rx="8" fill="var(--card)" stroke="var(--border)" strokeWidth="1.2" />
        <text x="20" y="50" className="fill-accent font-mono text-[9.5px]">BROWSER UI</text>
        <text x="20" y="69" className="fill-foreground font-sans text-[12px] font-semibold">Planner & Queue</text>
        <text x="20" y="86" className="fill-muted-foreground font-sans text-[10px]">Site · Session · Targets</text>

        {/* Node 2 */}
        <rect x="178" y="28" width="148" height="76" rx="8" fill="var(--card)" stroke="var(--primary)" strokeOpacity="0.6" strokeWidth="1.2" />
        <text x="190" y="50" className="fill-primary font-mono text-[9.5px]">SERVER PROXY</text>
        <text x="190" y="69" className="fill-foreground font-sans text-[12px] font-semibold">Validation & RPC</text>
        <text x="190" y="86" className="fill-muted-foreground font-sans text-[10px]">Schema · CSRF · Timeouts</text>

        {/* Node 3 */}
        <rect x="356" y="28" width="148" height="76" rx="8" fill="var(--card)" stroke="var(--border)" strokeWidth="1.2" />
        <text x="368" y="50" className="fill-warning font-mono text-[9.5px]">EXTERNAL API</text>
        <text x="368" y="69" className="fill-foreground font-sans text-[12px] font-semibold">IAU CPS SatChecker</text>
        <text x="368" y="86" className="fill-muted-foreground font-sans text-[10px]">CelesTrak · Space-Track</text>

        {/* Node 4 */}
        <rect x="534" y="28" width="148" height="76" rx="8" fill="var(--card)" stroke="var(--accent)" strokeOpacity="0.55" strokeWidth="1.2" />
        <text x="546" y="50" className="fill-accent font-mono text-[9.5px]">INDEXEDDB</text>
        <text x="546" y="69" className="fill-foreground font-sans text-[12px] font-semibold">Snapshot Cache</text>
        <text x="546" y="86" className="fill-muted-foreground font-sans text-[10px]">Exact-key · 30-min TTL</text>

        {/* Node 5 */}
        <rect x="712" y="28" width="100" height="76" rx="8" fill="var(--card)" stroke="var(--border)" strokeWidth="1.2" />
        <text x="724" y="50" className="fill-success font-mono text-[9.5px]">LOCAL ENGINE</text>
        <text x="724" y="69" className="fill-foreground font-sans text-[12px] font-semibold">Scheduler</text>
        <text x="724" y="86" className="fill-muted-foreground font-sans text-[10px]">Gantt · Charts</text>
      </svg>
    </div>
  );
}

function Methodology() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Data & Methodology"
        subtitle="Scientific documentation of OrbitGuard's satellite prediction pipeline, astronomical visibility model, scheduling algorithm and known limitations."
        actions={
          <Button asChild size="sm">
            <Link to="/planner">
              Open Observation Planner <ArrowRight />
            </Link>
          </Button>
        }
      />

      {/* 1. System workflow */}
      <Panel
        title="01. System workflow"
        description="End-to-end architecture separating upstream satellite retrieval from local astronomy and scheduling."
      >
        <ArchitectureDiagram />
        <ol className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {PIPELINE_STEPS.map((s) => (
            <li key={s.num} className="rounded-lg border border-border/80 bg-surface/60 p-3.5">
              <span className="font-mono text-[11px] font-semibold text-accent">{s.num}</span>
              <h3 className="mt-1 text-sm font-semibold text-foreground">{s.title}</h3>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{s.text}</p>
            </li>
          ))}
        </ol>
      </Panel>

      {/* 2 & 3. Satellite data sources + SatChecker integration */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel
          title="02. Satellite data sources"
          description="Orbital catalogues queried through IAU CPS SatChecker."
        >
          <ul className="space-y-3 text-xs leading-relaxed text-muted-foreground">
            <li className="rounded-lg border border-border/80 bg-surface/60 p-3">
              <p className="font-semibold text-foreground">CelesTrak (default)</p>
              <p className="mt-0.5">Public orbital element sets (OMM/TLE) queried directly by SatChecker by default.</p>
            </li>
            <li className="rounded-lg border border-border/80 bg-surface/60 p-3">
              <p className="font-semibold text-foreground">Any available source</p>
              <p className="mt-0.5">Allows SatChecker to select the best available catalogue provider for the requested epoch and target.</p>
            </li>
            <li className="rounded-lg border border-border/80 bg-surface/60 p-3">
              <p className="font-semibold text-foreground">Space-Track</p>
              <p className="mt-0.5">US Space Force orbital catalogue elements where supported by SatChecker for the request window.</p>
            </li>
            <li className="rounded-lg border border-warning/40 bg-warning/10 p-3">
              <p className="font-semibold text-warning">Demo Mode (DEMO DATA)</p>
              <p className="mt-0.5">Deterministic synthetic passes named DEMO-SAT-nnn with no NORAD ID or epoch. Never cached or mixed with live data.</p>
            </li>
          </ul>
        </Panel>

        <Panel
          title="03. SatChecker integration"
          description="Asynchronous field-of-view prediction queries executed server-side."
        >
          <div className="space-y-3 text-xs leading-relaxed text-muted-foreground">
            <p>
              OrbitGuard queries the IAU CPS SatChecker <span className="font-mono text-foreground">/fov/satellite-passes/</span>{" "}
              endpoint with <span className="font-mono text-foreground">illuminated_only=true</span>,{" "}
              <span className="font-mono text-foreground">include_orbital_data=true</span>,{" "}
              <span className="font-mono text-foreground">before_only=true</span>, and{" "}
              <span className="font-mono text-foreground">group_by=satellite</span>.
            </p>
            <p>
              Long sessions are split into 60-minute windows by default (with full backwards
              compatibility for existing 30-minute saved tasks, and automatic splitting into smaller
              contiguous intervals if SatChecker reports too many results). Up to 4 requests are
              submitted and polled fairly in round-robin order across targets with bounded adaptive
              backoff under a shared 300-second (5-minute) deadline. Every completed response is
              validated for structural integrity—malformed payloads are rejected rather than converted
              into zero crossings.
            </p>
            <p>
              Verified responses are stored in IndexedDB under an exact-parameter key for 30 minutes so
              plans can be regenerated instantaneously without repeating upstream calculations.
            </p>
            <a
              href="https://satchecker.readthedocs.io/en/latest/fov.html"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline"
            >
              Official SatChecker FOV documentation <ExternalLink className="size-3.5" />
            </a>
          </div>
        </Panel>
      </div>

      {/* 4–7. Expandable technical sections */}
      <Panel
        title="Calculations & scheduling methodology"
        description="Expand each section to inspect exact assumptions, coordinate frames and comparison rules."
      >
        <Accordion type="multiple" defaultValue={["visibility", "segmentation"]} className="w-full">
          <AccordionItem value="visibility">
            <AccordionTrigger className="text-sm font-semibold text-foreground">
              04. Astronomical visibility calculations
            </AccordionTrigger>
            <AccordionContent className="space-y-2 text-xs leading-relaxed text-muted-foreground">
              <p>
                Target Right Ascension and Declination are interpreted as ICRS / J2000 coordinates in
                degrees. For each minute of every candidate exposure block (plus its endpoint),
                Astronomy Engine rotates the J2000 unit vector to the equator of date (precession and
                nutation) and computes apparent altitude with standard atmospheric refraction.
              </p>
              <p>
                Identical <span className="font-mono text-foreground">(RA, Dec, site, timestamp)</span>{" "}
                lookups are memoised across overlapping 5-minute candidate windows without altering any
                calculated angle. Proper motion and parallax are ignored.
              </p>
            </AccordionContent>
          </AccordionItem>

          <AccordionItem value="segmentation">
            <AccordionTrigger className="text-sm font-semibold text-foreground">
              05. Satellite-pass segmentation
            </AccordionTrigger>
            <AccordionContent className="space-y-2 text-xs leading-relaxed text-muted-foreground">
              <p>
                SatChecker returns position samples spaced roughly every second and pads the search cone.
                OrbitGuard retains only samples strictly inside the requested FOV radius, groups
                consecutive samples of the same satellite into a single crossing event, and starts a new
                event whenever consecutive samples are separated by more than 30 seconds.
              </p>
              <p>
                Adjacent request windows (60-minute default, or smaller split/legacy 30-minute
                intervals) are merged using the same 30-second gap threshold so a pass straddling a
                window boundary is counted once rather than twice.
              </p>
            </AccordionContent>
          </AccordionItem>

          <AccordionItem value="scheduling">
            <AccordionTrigger className="text-sm font-semibold text-foreground">
              06. Observation scheduling algorithm
            </AccordionTrigger>
            <AccordionContent className="space-y-2 text-xs leading-relaxed text-muted-foreground">
              <p>
                Candidate start times are generated every 5 minutes throughout the session. A candidate
                is eligible only if the target remains at or above the minimum altitude for its entire
                exposure duration and does not overlap any already allocated block.
              </p>
              <p>
                Targets are ordered by scientific priority (Critical, then High, then Flexible; entry
                order breaks ties within the same priority). Each target selects the eligible interval
                with the fewest overlapping predicted crossing events (including the configured safety
                buffer on both sides), choosing the earliest start time on a tie.
              </p>
            </AccordionContent>
          </AccordionItem>

          <AccordionItem value="comparison">
            <AccordionTrigger className="text-sm font-semibold text-foreground">
              07. Original versus optimised methodology
            </AccordionTrigger>
            <AccordionContent className="space-y-2 text-xs leading-relaxed text-muted-foreground">
              <p>
                The baseline (original) schedule places targets in user entry order at each target&apos;s
                earliest visible non-overlapping slot. Both the original and optimised schedules evaluate
                the exact same satellite dataset, target durations, minimum altitude limit, safety buffer
                and 5-minute start step so comparisons are direct and fair.
              </p>
              <p>
                When the baseline schedule already has zero predicted crossings, OrbitGuard omits any
                percentage reduction rather than displaying a misleading or invented figure.
              </p>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      </Panel>

      {/* 8. Limitations and assumptions */}
      <Panel
        title="08. Limitations and assumptions"
        description="Important scientific and operational constraints to keep in mind when reviewing any schedule."
      >
        <div className="grid gap-3 md:grid-cols-2">
          {LIMITATIONS.map((item) => (
            <div
              key={item.title}
              className="flex gap-3 rounded-lg border border-border/80 bg-surface/60 p-4"
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
              <div>
                <h3 className="text-xs font-semibold text-foreground">{item.title}</h3>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{item.text}</p>
              </div>
            </div>
          ))}
        </div>
      </Panel>
    </div>
  );
}
