import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AlertCircle, ArrowRight, Check, Orbit } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { DemoBadge } from "@/components/orbitguard/AppShell";
import { PlanetArt } from "@/components/orbitguard/PlanetArt";
import { useOrbitGuard } from "@/components/orbitguard/store";
import { PageHeader } from "@/components/orbitguard/ui";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { generateDemoPasses } from "@/lib/orbitguard/demo";
import { assemblePlan } from "@/lib/orbitguard/plan";
import {
  PLANET_NAMES,
  planetTargetForSession,
  type PlanetName,
} from "@/lib/orbitguard/planets";
import { todayInZone } from "@/lib/orbitguard/time";
import type { PlannerInputs, SatPass, Target } from "@/lib/orbitguard/types";
import { resolveInputs } from "@/lib/orbitguard/validation";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/planets")({
  head: () => ({
    meta: [
      { title: "Planet Explorer — OrbitGuard" },
      {
        name: "description",
        content: "Choose any of the eight planets visually and open its satellite-aware Demo Mode observation plan.",
      },
      { property: "og:title", content: "Planet Explorer — OrbitGuard" },
      {
        property: "og:description",
        content: "Select a planet and reuse OrbitGuard's existing Demo Mode schedules, visibility charts and FOV calculations.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: PlanetExplorer,
});

const PLANET_DETAILS: Record<PlanetName, { symbol: string; caption: string }> = {
  Mercury: { symbol: "☿", caption: "Swift inner world" },
  Venus: { symbol: "♀", caption: "Cloud-covered terrestrial" },
  Earth: { symbol: "♁", caption: "Our home planet" },
  Mars: { symbol: "♂", caption: "The red planet" },
  Jupiter: { symbol: "♃", caption: "Largest gas giant" },
  Saturn: { symbol: "♄", caption: "Ringed gas giant" },
  Uranus: { symbol: "♅", caption: "Sideways ice giant" },
  Neptune: { symbol: "♆", caption: "Distant blue giant" },
};

const withDemoObservatoryFallback = (inputs: PlannerInputs): PlannerInputs => ({
  ...inputs,
  observatoryName: inputs.observatoryName || "Indian Astronomical Observatory, Hanle (example)",
  latitude: inputs.latitude || "32.7794",
  longitude: inputs.longitude || "78.9642",
  elevation: inputs.elevation || "4500",
  date: inputs.date || todayInZone(inputs.timezone),
});

function PlanetExplorer() {
  const { hydrated, inputs, setInputs, setPlan, setMode } = useOrbitGuard();
  const navigate = useNavigate();
  const [selected, setSelected] = useState<PlanetName | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectPlanet = async (name: PlanetName) => {
    if (running) return;
    setSelected(name);
    setError(null);
    setRunning(true);
    setMode("demo");
    try {
      const effectiveInputs = withDemoObservatoryFallback(inputs);
      const provisionalTarget: Target = {
        id: "planet-session-check",
        name,
        ra: 0,
        dec: 0,
        durationMin: 1,
        priority: "High",
      };
      const provisional = resolveInputs({ ...effectiveInputs, targets: [provisionalTarget] });
      if (!provisional.session) {
        throw new Error("Please correct the observation session in the planner before selecting a planet.");
      }
      const planetTarget = planetTargetForSession(name, provisional.session);
      const otherTargets = effectiveInputs.targets.filter((target) => target.id !== planetTarget.id);
      const targets = [...otherTargets, planetTarget];
      const resolved = resolveInputs({ ...effectiveInputs, targets });
      if (!resolved.session) {
        throw new Error("The selected planet or existing target queue does not fit this session. Adjust the planner and try again.");
      }
      const passes: Record<string, SatPass[]> = {};
      for (const target of targets) passes[target.id] = generateDemoPasses(target, resolved.session);
      const plan = assemblePlan(resolved.session, targets, passes, "demo", Date.now(), {
        dataOrigin: "demo",
        isPartial: false,
      });
      setInputs({
        observatoryName: effectiveInputs.observatoryName,
        latitude: effectiveInputs.latitude,
        longitude: effectiveInputs.longitude,
        elevation: effectiveInputs.elevation,
        date: effectiveInputs.date,
        targets,
      });
      setPlan(plan);
      toast.success(`${name} selected · Demo plan ready`);
      await navigate({ to: "/results" });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The planet demo plan could not be created. Please try again.");
    } finally {
      setRunning(false);
    }
  };

  return (
    <>
      <PageHeader
        eyebrow="Visual target selection"
        title="Planet Explorer"
        subtitle="Choose any of the eight planets. OrbitGuard calculates its session-start position, selects it as a target and opens the existing Demo Mode results."
        actions={<DemoBadge />}
      />

      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-y border-border/75 py-3 text-xs text-muted-foreground">
        <p>
          Session: <span className="font-mono text-foreground">{inputs.date || "Today"} · {inputs.startTime}–{inputs.endTime}</span>
        </p>
        <p className="max-w-xl leading-relaxed">
          Missing observatory details use the existing Hanle example. Planet positions use Astronomy Engine; satellite passes remain synthetic DEMO DATA.
        </p>
      </div>

      {error && (
        <Alert variant="destructive" className="mb-5">
          <AlertCircle className="size-4" />
          <AlertTitle>Planet selection needs attention</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {PLANET_NAMES.map((name) => {
          const details = PLANET_DETAILS[name];
          const isSelected = selected === name;
          return (
            <button
              key={name}
              type="button"
              aria-label={`Select ${name}`}
              aria-pressed={isSelected}
              disabled={!hydrated || running}
              onClick={() => void selectPlanet(name)}
              className={cn(
                "group relative overflow-hidden rounded-md border bg-[#111824]/78 text-left backdrop-blur-sm transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait disabled:opacity-70",
                isSelected ? "border-primary shadow-[0_0_0_1px_var(--primary)]" : "border-border/80 hover:border-primary/60",
              )}
            >
              <div className="relative h-36 border-b border-border/60 bg-[#080d16]/70 px-4 py-2">
                <PlanetArt name={name} />
                <span className="absolute top-3 left-3 font-mono text-2xl text-primary/90" aria-hidden="true">
                  {details.symbol}
                </span>
                {isSelected && (
                  <span className="absolute top-3 right-3 inline-flex items-center gap-1 font-mono text-[10px] font-medium uppercase text-primary">
                    <Check className="size-3.5" /> Selected
                  </span>
                )}
              </div>
              <div className="flex items-end justify-between gap-3 p-4">
                <div className="min-w-0">
                  <h2 className="font-display text-lg font-medium text-foreground">{name}</h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">{details.caption}</p>
                </div>
                <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-primary">
                  {running && isSelected ? "Opening" : "Explore"}
                  <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" />
                </span>
              </div>
            </button>
          );
        })}
      </div>

      <p className="mt-5 flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
        <Orbit className="mt-0.5 size-4 shrink-0 text-primary" />
        Earth is represented at the observer’s nadir, because it has no ordinary sky direction from Earth. Existing targets stay in the queue when a planet is added.
      </p>
    </>
  );
}
