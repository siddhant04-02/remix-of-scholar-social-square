import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  FlaskConical,
  Loader2,
  MapPin,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { DemoBadge } from "@/components/orbitguard/AppShell";
import { useOrbitGuard } from "@/components/orbitguard/store";
import { EmptyState, PageHeader, Panel, PriorityBadge } from "@/components/orbitguard/ui";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { generateDemoPasses } from "@/lib/orbitguard/demo";
import { assemblePlan } from "@/lib/orbitguard/plan";
import { fetchLivePasses, PredictionError, type Progress as RunProgress } from "@/lib/orbitguard/predict";
import { formatUtc, utcMsToJulianDate } from "@/lib/orbitguard/time";
import { PRIORITIES, type DataSource, type Priority, type SatPass, type Target } from "@/lib/orbitguard/types";
import {
  resolveInputs,
  validateTargetDraft,
  type FieldErrors,
  type TargetDraft,
} from "@/lib/orbitguard/validation";
import { getSatelliteTask, submitSatelliteTask } from "@/lib/satchecker.functions";

export const Route = createFileRoute("/planner")({
  head: () => ({
    meta: [
      { title: "Observation Planner — OrbitGuard" },
      {
        name: "description",
        content:
          "Enter your observatory, observing session, telescope field of view and target queue, then generate a satellite-aware observation plan.",
      },
      { property: "og:title", content: "Observation Planner — OrbitGuard" },
      {
        property: "og:description",
        content: "Build a multi-target observation queue and generate a satellite-aware night plan.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Planner,
});

const STEPS = [
  { id: "observatory", label: "Observatory", fields: ["latitude", "longitude", "elevation", "timezone"] },
  { id: "session", label: "Session", fields: ["date", "startTime", "endTime", "minAltitude"] },
  { id: "telescope", label: "Telescope", fields: ["fovRadius", "bufferMin"] },
  { id: "targets", label: "Targets", fields: ["targets"] },
] as const;
type StepId = (typeof STEPS)[number]["id"];

const TIMEZONES = [
  "Asia/Kolkata",
  "UTC",
  "America/Santiago",
  "Pacific/Honolulu",
  "Atlantic/Canary",
  "Australia/Sydney",
  "Africa/Johannesburg",
  "America/Phoenix",
  "Europe/London",
  "Asia/Tokyo",
];

const EXAMPLE_TARGETS: Omit<Target, "id">[] = [
  { name: "Andromeda Galaxy", ra: 10.6847, dec: 41.2688, durationMin: 20, priority: "Critical" },
  { name: "Orion Nebula", ra: 83.8221, dec: -5.3911, durationMin: 30, priority: "High" },
  { name: "Pleiades", ra: 56.75, dec: 24.1167, durationMin: 20, priority: "Flexible" },
];

const EMPTY_DRAFT: TargetDraft = { name: "", ra: "", dec: "", durationMin: "20", priority: "High" };
const newId = () => `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

function Field({
  label,
  hint,
  error,
  optional,
  children,
}: {
  label: string;
  hint?: string;
  error?: string | undefined;
  optional?: boolean;
  children: (props: { id: string; "aria-invalid": boolean; "aria-describedby": string }) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-sm text-foreground">
        {label}
        {optional && <span className="ml-1.5 font-normal text-muted-foreground">(optional)</span>}
      </Label>
      {children({ id, "aria-invalid": Boolean(error), "aria-describedby": `${id}-msg` })}
      <p id={`${id}-msg`} className={error ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
        {error ?? hint ?? "\u00a0"}
      </p>
    </div>
  );
}

function Planner() {
  const { hydrated, inputs, setInputs, setPlan, mode, setMode } = useOrbitGuard();
  const navigate = useNavigate();
  const submit = useServerFn(submitSatelliteTask);
  const status = useServerFn(getSatelliteTask);

  const [step, setStep] = useState<StepId>("observatory");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<TargetDraft>(EMPTY_DRAFT);
  const [draftErrors, setDraftErrors] = useState<FieldErrors>({});
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<RunProgress | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const stepIndex = STEPS.findIndex((s) => s.id === step);
  const set = (patch: Parameters<typeof setInputs>[0]) => {
    setInputs(patch);
    const cleared = { ...errors };
    for (const k of Object.keys(patch)) delete cleared[k];
    setErrors(cleared);
  };
  const stepHasError = (s: (typeof STEPS)[number]) => s.fields.some((f) => errors[f]);

  const openAdd = () => {
    setEditingId(null);
    setDraft(EMPTY_DRAFT);
    setDraftErrors({});
    setDialogOpen(true);
  };
  const openEdit = (t: Target) => {
    setEditingId(t.id);
    setDraft({
      name: t.name,
      ra: String(t.ra),
      dec: String(t.dec),
      durationMin: String(t.durationMin),
      priority: t.priority,
    });
    setDraftErrors({});
    setDialogOpen(true);
  };
  const saveTarget = () => {
    const e = validateTargetDraft(draft);
    setDraftErrors(e);
    if (Object.keys(e).length > 0) return;
    const values = {
      name: draft.name.trim(),
      ra: Number(draft.ra),
      dec: Number(draft.dec),
      durationMin: Number(draft.durationMin),
      priority: draft.priority,
    };
    set({
      targets: editingId
        ? inputs.targets.map((t) => (t.id === editingId ? { ...t, ...values } : t))
        : [...inputs.targets, { id: newId(), ...values }],
    });
    setDialogOpen(false);
    toast.success(editingId ? "Target updated" : "Target added to the queue");
  };
  const loadExamples = () => {
    const existing = new Set(inputs.targets.map((t) => t.name));
    const fresh = EXAMPLE_TARGETS.filter((t) => !existing.has(t.name)).map((t) => ({ id: newId(), ...t }));
    if (fresh.length === 0) {
      toast.info("The example targets are already in the queue");
      return;
    }
    set({ targets: [...inputs.targets, ...fresh] });
    toast.success(`${fresh.length} example target${fresh.length === 1 ? "" : "s"} added`);
  };
  const useExampleObservatory = () => {
    set({
      observatoryName: "Indian Astronomical Observatory, Hanle (example)",
      latitude: "32.7794",
      longitude: "78.9642",
      elevation: "4500",
      timezone: "Asia/Kolkata",
    });
    toast.success("Example observatory filled in");
  };

  const generate = async () => {
    const { errors: found, session } = resolveInputs(inputs);
    setErrors(found);
    setRunError(null);
    if (!session) {
      const first = STEPS.find((s) => s.fields.some((f) => found[f]));
      if (first) setStep(first.id);
      toast.error("Please fix the highlighted fields before generating a plan");
      return;
    }
    const targets = inputs.targets;
    setRunning(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      let passes: Record<string, SatPass[]>;
      if (mode === "demo") {
        setProgress({ done: 0, total: targets.length, label: "Generating synthetic demo passes" });
        passes = {};
        for (const t of targets) passes[t.id] = generateDemoPasses(t, session);
      } else {
        passes = await fetchLivePasses(session, targets, { submit, status }, setProgress, controller.signal);
      }
      setProgress((p) => (p ? { ...p, done: p.total, label: "Building schedules" } : p));
      const plan = assemblePlan(session, targets, passes, mode, Date.now());
      setPlan(plan);
      toast.success(mode === "demo" ? "Demo plan ready" : "Observation plan ready");
      await navigate({ to: "/results" });
    } catch (err) {
      if (controller.signal.aborted) {
        toast.info("Plan generation cancelled");
      } else {
        setRunError(
          err instanceof PredictionError
            ? err.message
            : "Something went wrong while building the plan. Please try again.",
        );
      }
    } finally {
      setRunning(false);
      setProgress(null);
      abortRef.current = null;
    }
  };

  const preview = resolveInputs({ ...inputs, targets: inputs.targets.length ? inputs.targets : [] }).session;
  const pct = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <>
      <PageHeader
        title="Observation Planner"
        subtitle="Four short steps: where you observe, when, with what, and which targets. Then generate your plan."
        actions={
          <Button variant="outline" asChild>
            <Link to="/">
              <ArrowLeft /> Dashboard
            </Link>
          </Button>
        }
      />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0">
          <Tabs value={step} onValueChange={(v) => setStep(v as StepId)}>
            <TabsList className="grid h-auto w-full grid-cols-2 gap-1 bg-surface p-1 sm:grid-cols-4">
              {STEPS.map((s, i) => (
                <TabsTrigger key={s.id} value={s.id} className="gap-2 py-2">
                  <span
                    className={
                      stepHasError(s)
                        ? "flex size-5 items-center justify-center rounded-full bg-destructive text-[11px] font-bold text-destructive-foreground"
                        : "flex size-5 items-center justify-center rounded-full bg-secondary text-[11px] font-bold text-foreground"
                    }
                  >
                    {stepHasError(s) ? "!" : i + 1}
                  </span>
                  {s.label}
                </TabsTrigger>
              ))}
            </TabsList>

            <TabsContent value="observatory" className="mt-5">
              <Panel
                title="Observatory details"
                description="The location you will observe from."
                actions={
                  <Button variant="outline" size="sm" onClick={useExampleObservatory}>
                    <MapPin /> Use example observatory
                  </Button>
                }
              >
                <div className="grid gap-x-5 gap-y-3 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <Field label="Observatory name" optional>
                      {(p) => (
                        <Input
                          {...p}
                          value={inputs.observatoryName}
                          maxLength={100}
                          placeholder="e.g. Campus observatory"
                          onChange={(e) => set({ observatoryName: e.target.value })}
                        />
                      )}
                    </Field>
                  </div>
                  <Field label="Latitude (degrees)" hint="North is positive, from -90 to +90" error={errors["latitude"]}>
                    {(p) => (
                      <Input {...p} inputMode="decimal" value={inputs.latitude} placeholder="e.g. 32.7794" onChange={(e) => set({ latitude: e.target.value })} />
                    )}
                  </Field>
                  <Field label="Longitude (degrees)" hint="East is positive, from -180 to +180" error={errors["longitude"]}>
                    {(p) => (
                      <Input {...p} inputMode="decimal" value={inputs.longitude} placeholder="e.g. 78.9642" onChange={(e) => set({ longitude: e.target.value })} />
                    )}
                  </Field>
                  <Field label="Elevation above sea level (metres)" error={errors["elevation"]}>
                    {(p) => (
                      <Input {...p} inputMode="decimal" value={inputs.elevation} placeholder="e.g. 4500" onChange={(e) => set({ elevation: e.target.value })} />
                    )}
                  </Field>
                  <Field label="Time zone" hint="IANA name, such as Asia/Kolkata" error={errors["timezone"]}>
                    {(p) => (
                      <>
                        <Input {...p} list="og-timezones" value={inputs.timezone} onChange={(e) => set({ timezone: e.target.value })} />
                        <datalist id="og-timezones">
                          {TIMEZONES.map((tz) => (
                            <option key={tz} value={tz} />
                          ))}
                        </datalist>
                      </>
                    )}
                  </Field>
                </div>
              </Panel>
            </TabsContent>

            <TabsContent value="session" className="mt-5">
              <Panel title="Observation session" description="Times are in the observatory time zone and are converted to UTC for you.">
                <div className="grid gap-x-5 gap-y-3 sm:grid-cols-2">
                  <Field label="Observation date" error={errors["date"]}>
                    {(p) => <Input {...p} type="date" value={inputs.date} onChange={(e) => set({ date: e.target.value })} />}
                  </Field>
                  <Field label="Minimum target altitude (degrees)" hint="Targets lower than this are not observed" error={errors["minAltitude"]}>
                    {(p) => (
                      <Input {...p} inputMode="decimal" value={inputs.minAltitude} onChange={(e) => set({ minAltitude: e.target.value })} />
                    )}
                  </Field>
                  <Field label="Session start time" error={errors["startTime"]}>
                    {(p) => <Input {...p} type="time" value={inputs.startTime} onChange={(e) => set({ startTime: e.target.value })} />}
                  </Field>
                  <Field label="Session end time" error={errors["endTime"]}>
                    {(p) => <Input {...p} type="time" value={inputs.endTime} onChange={(e) => set({ endTime: e.target.value })} />}
                  </Field>
                  <label className="flex items-center gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-sm sm:col-span-2">
                    <Switch
                      checked={inputs.endsNextDay}
                      onCheckedChange={(v) => set({ endsNextDay: v, endTime: inputs.endTime })}
                    />
                    <span>
                      <span className="font-medium text-foreground">Ends the next day</span>
                      <span className="block text-xs text-muted-foreground">Switch on when the session runs past midnight.</span>
                    </span>
                  </label>
                  <div className="sm:col-span-2">
                    <Field label="Satellite data source" hint="“Any available source” is the most reliable choice">
                      {(p) => (
                        <Select value={inputs.dataSource} onValueChange={(v) => set({ dataSource: v as DataSource })}>
                          <SelectTrigger id={p.id}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="any">Any available source</SelectItem>
                            <SelectItem value="celestrak">CelesTrak</SelectItem>
                            <SelectItem value="spacetrack">Space-Track (where supported)</SelectItem>
                          </SelectContent>
                        </Select>
                      )}
                    </Field>
                  </div>
                </div>
                {preview && (
                  <div className="mt-2 rounded-lg border border-border bg-surface p-4 font-mono text-xs text-muted-foreground">
                    <p>
                      UTC window: <span className="text-foreground">{formatUtc(preview.sessionStartMs)}</span> to{" "}
                      <span className="text-foreground">{formatUtc(preview.sessionEndMs)}</span>
                    </p>
                    <p className="mt-1">
                      Julian Date at start: <span className="text-foreground">{utcMsToJulianDate(preview.sessionStartMs).toFixed(5)}</span>
                    </p>
                  </div>
                )}
              </Panel>
            </TabsContent>

            <TabsContent value="telescope" className="mt-5">
              <Panel title="Telescope configuration" description="OrbitGuard evaluates a circular field of view.">
                <div className="grid gap-x-5 gap-y-3 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <Field label="Telescope name" optional>
                      {(p) => (
                        <Input {...p} value={inputs.telescopeName} maxLength={100} placeholder="e.g. 0.5 m reflector" onChange={(e) => set({ telescopeName: e.target.value })} />
                      )}
                    </Field>
                  </div>
                  <Field label="Field-of-view radius (degrees)" hint="This is the radius, not the diameter" error={errors["fovRadius"]}>
                    {(p) => (
                      <Input {...p} inputMode="decimal" value={inputs.fovRadius} onChange={(e) => set({ fovRadius: e.target.value })} />
                    )}
                  </Field>
                  <Field label="Observation safety buffer (minutes)" optional hint="Extra margin before and after each block when counting passes" error={errors["bufferMin"]}>
                    {(p) => (
                      <Input {...p} inputMode="decimal" value={inputs.bufferMin} onChange={(e) => set({ bufferMin: e.target.value })} />
                    )}
                  </Field>
                </div>
                <div className="mt-2 flex items-center gap-4 rounded-lg border border-border bg-surface p-4">
                  <svg viewBox="0 0 80 80" className="size-16 shrink-0" aria-hidden="true">
                    <circle cx="40" cy="40" r="32" fill="none" className="stroke-primary" strokeWidth="1.5" strokeDasharray="4 3" />
                    <circle cx="40" cy="40" r="2.5" className="fill-foreground" />
                    <line x1="40" y1="40" x2="72" y2="40" className="stroke-accent" strokeWidth="1.5" />
                    <text x="56" y="35" textAnchor="middle" className="fill-accent font-mono text-[9px]">r</text>
                  </svg>
                  <p className="text-sm text-muted-foreground">
                    The field-of-view radius determines the angular region around the target in which
                    satellite crossings are evaluated.
                  </p>
                </div>
              </Panel>
            </TabsContent>

            <TabsContent value="targets" className="mt-5">
              <Panel
                title="Observation queue"
                description="Add every target you want to observe in this session."
                actions={
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" onClick={loadExamples}>
                      <Sparkles /> Load Example Targets
                    </Button>
                    <Button size="sm" onClick={openAdd}>
                      <Plus /> Add Target
                    </Button>
                  </div>
                }
              >
                {errors["targets"] && (
                  <Alert variant="destructive" className="mb-4">
                    <AlertCircle className="size-4" />
                    <AlertDescription>{errors["targets"]}</AlertDescription>
                  </Alert>
                )}
                {inputs.targets.length === 0 ? (
                  <EmptyState
                    title="No targets in the queue"
                    text="Add your own target, or load three sample targets to try OrbitGuard."
                    action={
                      <Button onClick={openAdd}>
                        <Plus /> Add Target
                      </Button>
                    }
                  />
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>#</TableHead>
                          <TableHead>Target</TableHead>
                          <TableHead className="text-right">RA (°)</TableHead>
                          <TableHead className="text-right">Dec (°)</TableHead>
                          <TableHead className="text-right">Duration</TableHead>
                          <TableHead>Priority</TableHead>
                          <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {inputs.targets.map((t, i) => (
                          <TableRow key={t.id}>
                            <TableCell className="font-mono text-muted-foreground">{i + 1}</TableCell>
                            <TableCell className="font-medium text-foreground">{t.name}</TableCell>
                            <TableCell className="text-right font-mono">{t.ra}</TableCell>
                            <TableCell className="text-right font-mono">{t.dec}</TableCell>
                            <TableCell className="text-right font-mono">{t.durationMin} min</TableCell>
                            <TableCell>
                              <PriorityBadge priority={t.priority} />
                            </TableCell>
                            <TableCell>
                              <div className="flex justify-end gap-1">
                                <Button variant="ghost" size="icon" aria-label={`Edit ${t.name}`} onClick={() => openEdit(t)}>
                                  <Pencil />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  aria-label={`Remove ${t.name}`}
                                  className="text-destructive hover:text-destructive"
                                  onClick={() => set({ targets: inputs.targets.filter((x) => x.id !== t.id) })}
                                >
                                  <Trash2 />
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </Panel>
            </TabsContent>
          </Tabs>

          <div className="mt-5 flex justify-between gap-3">
            <Button
              variant="outline"
              disabled={stepIndex === 0}
              onClick={() => setStep(STEPS[stepIndex - 1]?.id ?? "observatory")}
            >
              <ArrowLeft /> Back
            </Button>
            {stepIndex < STEPS.length - 1 && (
              <Button onClick={() => setStep(STEPS[stepIndex + 1]?.id ?? "targets")}>
                Next: {STEPS[stepIndex + 1]?.label} <ArrowRight />
              </Button>
            )}
          </div>
        </div>

        <aside className="xl:sticky xl:top-36 xl:self-start">
          <Panel title="Plan summary">
            <dl className="space-y-2.5 text-sm">
              {[
                ["Observatory", inputs.observatoryName || (inputs.latitude && inputs.longitude ? `${inputs.latitude}°, ${inputs.longitude}°` : "Not set")],
                ["Session", hydrated && inputs.date ? `${inputs.date}, ${inputs.startTime}–${inputs.endTime}` : "Not set"],
                ["Field-of-view radius", inputs.fovRadius ? `${inputs.fovRadius}°` : "Not set"],
                ["Minimum altitude", inputs.minAltitude ? `${inputs.minAltitude}°` : "Not set"],
                ["Targets in queue", String(inputs.targets.length)],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">{k}</dt>
                  <dd className="min-w-0 truncate text-right font-medium text-foreground">{v}</dd>
                </div>
              ))}
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">Mode</dt>
                <dd className="flex items-center gap-2 font-medium text-foreground">
                  {mode === "demo" ? <DemoBadge /> : "Live Prediction"}
                </dd>
              </div>
            </dl>

            <Button
              size="lg"
              className="mt-5 w-full bg-gradient-primary text-primary-foreground shadow-glow hover:opacity-90"
              onClick={generate}
              disabled={running || !hydrated}
            >
              {running ? <Loader2 className="animate-spin" /> : <Sparkles />}
              Generate Observation Plan
            </Button>

            {running && progress && (
              <div className="mt-4 space-y-2" role="status">
                <Progress value={pct} />
                <p className="text-xs text-muted-foreground">
                  {progress.label} ({progress.done} of {progress.total})
                </p>
                {mode === "live" && (
                  <>
                    <p className="text-xs text-muted-foreground">
                      Live predictions are calculated by SatChecker and can take a few minutes.
                    </p>
                    <Button variant="outline" size="sm" className="w-full" onClick={() => abortRef.current?.abort()}>
                      Cancel
                    </Button>
                  </>
                )}
              </div>
            )}

            {runError && (
              <Alert variant="destructive" className="mt-4">
                <AlertCircle className="size-4" />
                <AlertTitle>Live predictions could not be retrieved</AlertTitle>
                <AlertDescription>
                  <p className="break-words">{runError}</p>
                  <p className="mt-2">No plan was created. You can try again, or continue with clearly labelled sample data.</p>
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-3 border-warning/60 text-warning hover:bg-warning/10 hover:text-warning"
                    onClick={() => {
                      setMode("demo");
                      setRunError(null);
                    }}
                  >
                    <FlaskConical /> Switch to Demo Mode
                  </Button>
                </AlertDescription>
              </Alert>
            )}
          </Panel>
        </aside>
      </div>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingId ? "Edit target" : "Add target"}</DialogTitle>
            <DialogDescription>Coordinates are in degrees (ICRS / J2000).</DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-x-4 gap-y-2 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              saveTarget();
            }}
          >
            <div className="sm:col-span-2">
              <Field label="Target name" error={draftErrors["name"]}>
                {(p) => <Input {...p} autoFocus value={draft.name} maxLength={80} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />}
              </Field>
            </div>
            <Field label="Right Ascension (degrees)" hint="0 to 360" error={draftErrors["ra"]}>
              {(p) => <Input {...p} inputMode="decimal" value={draft.ra} onChange={(e) => setDraft({ ...draft, ra: e.target.value })} />}
            </Field>
            <Field label="Declination (degrees)" hint="-90 to +90" error={draftErrors["dec"]}>
              {(p) => <Input {...p} inputMode="decimal" value={draft.dec} onChange={(e) => setDraft({ ...draft, dec: e.target.value })} />}
            </Field>
            <Field label="Observation duration (minutes)" error={draftErrors["durationMin"]}>
              {(p) => <Input {...p} inputMode="decimal" value={draft.durationMin} onChange={(e) => setDraft({ ...draft, durationMin: e.target.value })} />}
            </Field>
            <Field label="Scientific priority">
              {(p) => (
                <Select value={draft.priority} onValueChange={(v) => setDraft({ ...draft, priority: v as Priority })}>
                  <SelectTrigger id={p.id}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PRIORITIES.map((pr) => (
                      <SelectItem key={pr} value={pr}>
                        {pr}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </Field>
            <DialogFooter className="sm:col-span-2">
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>
                Cancel
              </Button>
              <Button type="submit">{editingId ? "Save changes" : "Add to queue"}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
