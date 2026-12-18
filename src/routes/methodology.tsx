import { createFileRoute, Link } from "@tanstack/react-router";
import { AlertTriangle, ArrowRight, ChevronRight } from "lucide-react";

import { PageHeader, Panel } from "@/components/orbitguard/ui";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export const Route = createFileRoute("/methodology")({
  head: () => ({
    meta: [
      { title: "Satellite Data & Methodology — OrbitGuard" },
      {
        name: "description",
        content:
          "How OrbitGuard uses IAU CPS SatChecker predictions, target visibility and a greedy heuristic to schedule observations, and what its limits are.",
      },
      { property: "og:title", content: "Satellite Data & Methodology — OrbitGuard" },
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

const WORKFLOW = [
  { title: "Observatory information", text: "Latitude, longitude, elevation and timezone of the observing site." },
  { title: "Target coordinates", text: "Right Ascension and Declination of every target in the queue." },
  { title: "Satellite predictions", text: "Illuminated satellites predicted inside the field of view, from SatChecker." },
  { title: "Target visibility", text: "Altitude of each target above the horizon through the session." },
  { title: "Candidate slots", text: "Possible start times every 5 minutes, each scored for passes and altitude." },
  { title: "Schedule optimization", text: "A priority-ordered greedy heuristic picks one slot per target." },
];

const LIMITS = [
  "Orbital predictions are based on the orbital elements available for each satellite.",
  "The age of the orbital data affects how reliable a prediction is. Older elements mean larger position errors.",
  "Satellite brightness is not established by the basic field-of-view result, so a predicted pass may or may not leave a visible streak.",
  "OrbitGuard does not guarantee that an observation will be free of contamination.",
  "Results depend on the quality and availability of the upstream data from SatChecker, CelesTrak and Space-Track.",
  "This version evaluates a circular field of view only.",
  "The scheduling algorithm is a heuristic. It does not search every possible schedule and is not guaranteed to find the best one.",
  "The relative interference score compares candidate slots with each other. It is not a probability of image contamination.",
];

function Methodology() {
  return (
    <>
      <PageHeader
        title="Satellite Data and Methodology"
        subtitle="How OrbitGuard turns satellite orbital predictions into an observation schedule, and what the results can and cannot tell you."
      />
      <Tabs defaultValue="workflow">
        <TabsList className="h-auto flex-wrap justify-start gap-1 bg-surface p-1">
          <TabsTrigger value="workflow">Workflow</TabsTrigger>
          <TabsTrigger value="data">Data sources</TabsTrigger>
          <TabsTrigger value="method">Calculations</TabsTrigger>
          <TabsTrigger value="limits">Limitations</TabsTrigger>
        </TabsList>

        <TabsContent value="workflow" className="mt-6">
          <Panel title="From inputs to schedule" description="Each step feeds the next.">
            <ol className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {WORKFLOW.map((s, i) => (
                <li key={s.title} className="relative rounded-lg border border-border bg-surface p-4">
                  <span className="font-mono text-xs font-semibold text-primary">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <h3 className="mt-1 flex items-center gap-1 text-base font-semibold text-foreground">
                    {s.title}
                    {i < WORKFLOW.length - 1 && <ChevronRight className="size-4 text-muted-foreground" />}
                  </h3>
                  <p className="mt-1 text-sm text-muted-foreground">{s.text}</p>
                </li>
              ))}
            </ol>
            <Button asChild className="mt-6">
              <Link to="/planner">
                Try it in the planner <ArrowRight />
              </Link>
            </Button>
          </Panel>
        </TabsContent>

        <TabsContent value="data" className="mt-6 grid gap-6 lg:grid-cols-2">
          <Panel title="Prediction service: IAU CPS SatChecker">
            <div className="space-y-3 text-sm leading-relaxed text-muted-foreground">
              <p>
                Satellite predictions come from the SatChecker service of the IAU Centre for the
                Protection of the Dark and Quiet Sky from Satellite Constellation Interference.
              </p>
              <p>
                For every target OrbitGuard asks which illuminated satellites are predicted inside
                the circular field of view during the session. Requests run in the background on
                SatChecker; OrbitGuard waits for each to finish before building a plan. Long
                sessions are requested in 30-minute windows and joined afterwards.
              </p>
              <p>
                Requests use only orbital data dated at or before the observing time. If no such
                data exists for a request, OrbitGuard reports the error instead of filling in values.
              </p>
              <a
                href="https://satchecker.readthedocs.io/en/latest/fov.html"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                SatChecker field-of-view documentation <ArrowRight className="size-4" />
              </a>
            </div>
          </Panel>
          <Panel title="Orbital data providers">
            <ul className="space-y-4 text-sm text-muted-foreground">
              <li>
                <h3 className="font-semibold text-foreground">CelesTrak</h3>
                <p className="mt-1">Public orbital elements for tracked objects, used when you choose CelesTrak or any available source.</p>
              </li>
              <li>
                <h3 className="font-semibold text-foreground">Space-Track</h3>
                <p className="mt-1">Orbital elements from the US Space Force catalogue, used where SatChecker supports it for the request.</p>
              </li>
              <li>
                <h3 className="font-semibold text-foreground">Any available source</h3>
                <p className="mt-1">The default. SatChecker picks whichever provider has data, which is the most reliable choice.</p>
              </li>
              <li>
                <h3 className="font-semibold text-warning">Demo Mode</h3>
                <p className="mt-1">Uses generated sample passes named DEMO-SAT-nnn. They are not from any provider and are always labelled DEMO DATA.</p>
              </li>
            </ul>
          </Panel>
        </TabsContent>

        <TabsContent value="method" className="mt-6 grid gap-6 lg:grid-cols-2">
          <Panel title="Time and coordinates">
            <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted-foreground">
              <li>Session times are entered in the observatory timezone, converted to UTC, then to Julian Dates for SatChecker.</li>
              <li>Target Right Ascension and Declination are treated as ICRS / J2000 coordinates in degrees.</li>
              <li>Altitude is computed with Astronomy Engine after moving the coordinates to the equator of date, with standard atmospheric refraction. Proper motion and parallax are ignored.</li>
              <li>A candidate slot counts as visible only if the target stays at or above the minimum altitude for the whole block, checked every minute.</li>
            </ul>
          </Panel>
          <Panel title="Pass events and scheduling">
            <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted-foreground">
              <li>SatChecker returns one position per second. Consecutive positions of one satellite are grouped into a single pass event; a gap longer than 30 seconds starts a new one.</li>
              <li>Only positions inside the field-of-view radius you entered are kept.</li>
              <li>A slot's interference count is the number of pass events that overlap it, including the safety buffer.</li>
              <li>The original schedule places targets in the order entered, each at its earliest visible free slot.</li>
              <li>The recommendation sorts targets Critical, High, Flexible, then gives each the free visible slot with the fewest pass events, preferring the earlier slot on a tie.</li>
              <li>Both schedules use the same predictions, durations and visibility rules, so they can be compared directly.</li>
            </ul>
          </Panel>
        </TabsContent>

        <TabsContent value="limits" className="mt-6">
          <Panel title="Prediction limitations" description="Please read these before relying on a plan.">
            <ul className="grid gap-3 md:grid-cols-2">
              {LIMITS.map((l) => (
                <li key={l} className="flex gap-3 rounded-lg border border-border bg-surface p-4 text-sm text-muted-foreground">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
                  {l}
                </li>
              ))}
            </ul>
          </Panel>
        </TabsContent>
      </Tabs>
    </>
  );
}
