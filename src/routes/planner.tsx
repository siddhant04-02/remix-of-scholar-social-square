import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  Database,
  FlaskConical,
  Loader2,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { DemoBadge } from "@/components/orbitguard/AppShell";
import { CoordinateReticle, FovSchematic, SurveyPlateBackdrop } from "@/components/orbitguard/ObservatoryVisual";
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
import {
  buildSessionCacheKey,
  reconcileSessionSnapshots,
  saveTargetSnapshotWithResult,
  saveWindowTaskStateWithResult,
  type CacheHealthState,
  type SessionSnapshotSummary,
  type SessionTaskSummary,
  type StorageWriteResult,
} from "@/lib/orbitguard/cache";
import { generateDemoPasses } from "@/lib/orbitguard/demo";
import { assemblePlan } from "@/lib/orbitguard/plan";
import {
  fetchLivePredictions,
  GLOBAL_DEADLINE_MS,
  type LiveFetchOutcome,
  type Progress as RunProgress,
  type TargetRunState,
} from "@/lib/orbitguard/predict";
import {
  classifyRefreshOutcome,
  formatTargetWindowCount,
  getGenerateButtonState,
  selectTargetsForRefresh,
} from "@/lib/orbitguard/snapshot-status";
import { formatDateTime, formatUtc, utcMsToJulianDate } from "@/lib/orbitguard/time";
import { PRIORITIES, type DataSource, type Priority, type SatPass, type Target } from "@/lib/orbitguard/types";
import {
  resolveInputs,
  validateTargetDraft,
  type FieldErrors,
  type TargetDraft,
} from "@/lib/orbitguard/validation";
import { getSatelliteTask, submitSatelliteTask } from "@/lib/satchecker.functions";
import { cn } from "@/lib/utils";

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
  { id: "observatory", num: "01", label: "Observatory", fields: ["latitude", "longitude", "elevation", "timezone"] },
  { id: "session", num: "02", label: "Session", fields: ["date", "startTime", "endTime"] },
  { id: "telescope", num: "03", label: "Telescope", fields: ["fovRadius", "minAltitude", "bufferMin"] },
  { id: "targets", num: "04", label: "Targets", fields: ["targets"] },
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

function formatDurationMin(totalMin: number): string {
  const h = Math.floor(totalMin / 60);
  const m = Math.round(totalMin % 60);
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} hr`;
  return `${h} hr ${m} min`;
}

function targetStateStyle(state: TargetRunState): { text: string; tone: string } {
  switch (state) {
    case "completed":
      return { text: "Completed", tone: "text-success" };
    case "failed":
      return { text: "Failed", tone: "text-destructive" };
    case "timed_out":
      return { text: "Timed out", tone: "text-destructive" };
    case "cancelled":
      return { text: "Cancelled", tone: "text-muted-foreground" };
    case "polling":
      return { text: "Processing", tone: "text-primary" };
    case "submitting":
      return { text: "Submitting", tone: "text-primary" };
    default:
      return { text: "Waiting", tone: "text-warning" };
  }
}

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
      <Label htmlFor={id} className="text-xs font-medium text-foreground">
        {label}
        {optional && <span className="ml-1.5 font-normal text-muted-foreground">(optional)</span>}
      </Label>
      {children({ id, "aria-invalid": Boolean(error), "aria-describedby": `${id}-msg` })}
      <p id={`${id}-msg`} className={error ? "text-[11px] text-destructive" : "text-[11px] text-muted-foreground"}>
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
  const [partialOutcome, setPartialOutcome] = useState<LiveFetchOutcome | null>(null);
  const [snapshotSummary, setSnapshotSummary] = useState<SessionSnapshotSummary | null>(null);
  const [taskSummary, setTaskSummary] = useState<SessionTaskSummary | null>(null);
  const [storageIssue, setStorageIssue] = useState<CacheHealthState | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const runIdRef = useRef(0);
  const snapshotCheckIdRef = useRef(0);

  useEffect(() => () => abortRef.current?.abort(), []);

  const resolvedPreview = useMemo(() => resolveInputs(inputs), [inputs]);
  const currentConfigKey = useMemo(
    () =>
      resolvedPreview.session
        ? `${buildSessionCacheKey(resolvedPreview.session)}|${inputs.targets
            .map((t) => `${t.id}:${t.ra}:${t.dec}`)
            .join(",")}`
        : "",
    [resolvedPreview.session, inputs.targets],
  );
  const currentConfigKeyRef = useRef(currentConfigKey);
  currentConfigKeyRef.current = currentConfigKey;

  const checkSnapshot = useCallback(async () => {
    const checkId = ++snapshotCheckIdRef.current;
    if (!hydrated || mode !== "live" || !resolvedPreview.session) {
      setSnapshotSummary(null);
      setTaskSummary(null);
      setStorageIssue(null);
      return;
    }
    const reconciled = await reconcileSessionSnapshots(resolvedPreview.session, inputs.targets);
    // Ignore stale reads superseded by a newer input change or completed refresh.
    if (snapshotCheckIdRef.current !== checkId) return;
    setSnapshotSummary(reconciled.snapshotSummary);
    setTaskSummary(reconciled.taskSummary);
    if (reconciled.writeFailures.length > 0) {
      const first = reconciled.writeFailures[0]!;
      setStorageIssue({
        errorCode: first.errorCode ?? "transaction",
        error: first.error,
        upgradeBlocked: first.errorCode === "blocked",
      });
    } else if (reconciled.storageHealth.errorCode !== null) {
      setStorageIssue(reconciled.storageHealth);
    } else {
      setStorageIssue(null);
    }
  }, [hydrated, mode, resolvedPreview.session, inputs.targets]);

  useEffect(() => {
    void checkSnapshot();
  }, [checkSnapshot]);

  const stepIndex = STEPS.findIndex((s) => s.id === step);
  const set = (patch: Parameters<typeof setInputs>[0]) => {
    setInputs(patch);
    const cleared = { ...errors };
    for (const k of Object.keys(patch)) delete cleared[k];
    setErrors(cleared);
    setPartialOutcome(null);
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

  const validateSession = () => {
    const { errors: found, session } = resolveInputs(inputs);
    setErrors(found);
    setRunError(null);
    if (!session) {
      const first = STEPS.find((s) => s.fields.some((f) => found[f]));
      if (first) setStep(first.id);
      toast.error("Please fix the highlighted fields first");
      return null;
    }
    return session;
  };

  /** Refreshes real satellite predictions from IAU CPS SatChecker, skipping fresh complete snapshots unless force=true, resuming saved pending tasks, and validating persistent writes. */
  const refreshSatelliteData = async (onlyTargetIds?: string[], options?: { force?: boolean }): Promise<boolean> => {
    const session = validateSession();
    if (!session) return false;
    const force = Boolean(options?.force);
    const requestedTargets = onlyTargetIds
      ? inputs.targets.filter((t) => onlyTargetIds.includes(t.id))
      : inputs.targets;
    if (requestedTargets.length === 0) return false;

    const runId = ++runIdRef.current;
    const isCurrentRun = () => runIdRef.current === runId;
    const startedConfigKey = `${buildSessionCacheKey(session)}|${inputs.targets
      .map((t) => `${t.id}:${t.ra}:${t.dec}`)
      .join(",")}`;
    const configStillMatches = () => currentConfigKeyRef.current === startedConfigKey;
    const taskWriteErrors: StorageWriteResult[] = [];

    setRunning(true);
    setPartialOutcome(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const preReconciled = await reconcileSessionSnapshots(session, inputs.targets);
      if (!isCurrentRun() || controller.signal.aborted) {
        return false;
      }

      const { targetsToFetch } = selectTargetsForRefresh(
        requestedTargets,
        preReconciled.snapshotSummary,
        force,
      );

      if (!force && targetsToFetch.length === 0) {
        snapshotCheckIdRef.current++;
        setSnapshotSummary(preReconciled.snapshotSummary);
        setTaskSummary(preReconciled.taskSummary);
        setRunError(null);
        toast.info(
          "All targets already have fresh cached snapshots. Use Force Refresh to re-fetch.",
        );
        return true;
      }

      const snapshotWriteFailures: Array<{ targetName: string; result: StorageWriteResult }> = [];
      const attemptedSnapshotTargetIds = new Set<string>();
      let hadNonPersistentWrite = false;
      const persistCompletedTarget = async (
        targetId: string,
        passes: SatPass[],
        meta: NonNullable<LiveFetchOutcome["metaByTarget"][string]>,
      ) => {
        if (attemptedSnapshotTargetIds.has(targetId)) return;
        const t = inputs.targets.find((x) => x.id === targetId);
        if (!t) return;
        attemptedSnapshotTargetIds.add(targetId);
        const writeRes = await saveTargetSnapshotWithResult({
          mode: "live",
          session,
          target: t,
          passes,
          totalSatellites: meta.totalSatellites,
          sampleCount: meta.sampleCount,
          retrievedAt: meta.retrievedAt,
          ...(meta.expiresAt !== undefined ? { expiresAt: meta.expiresAt } : {}),
          windowSec: meta.windowSec,
          apiVersion: meta.apiVersion,
          providerSource: meta.providerSource,
        });
        if (!writeRes.ok) {
          snapshotWriteFailures.push({ targetName: t.name, result: writeRes });
        } else if (!writeRes.persisted) {
          hadNonPersistentWrite = true;
        }
        return writeRes;
      };

      const outcome = await fetchLivePredictions(
        session,
        targetsToFetch,
        { submit, status },
        (p) => {
          if (isCurrentRun() && !controller.signal.aborted) {
            setProgress(p);
          }
        },
        controller.signal,
        {
          deadlineMs: GLOBAL_DEADLINE_MS,
          savedTasks: force ? [] : preReconciled.taskSummary.records,
          ...(force ? {} : { windowSecByTarget: preReconciled.taskSummary.windowSecByTarget }),
          onTaskUpdate: async (update) => {
            const res = await saveWindowTaskStateWithResult({ mode: "live", session, ...update });
            if (!res.ok) {
              taskWriteErrors.push(res);
            }
            return res;
          },
          onTargetComplete: (targetId, passes, meta) =>
            persistCompletedTarget(targetId, passes, meta),
        },
      );

      for (const targetId of outcome.completedTargetIds) {
        const passes = outcome.passesByTarget[targetId];
        const meta = outcome.metaByTarget[targetId];
        if (!passes || !meta) continue;
        await persistCompletedTarget(targetId, passes, meta);
      }

      const reconciled = await reconcileSessionSnapshots(session, inputs.targets);
      if (!isCurrentRun()) return false;

      // Never apply an old configuration's summary if the user edited inputs mid-refresh.
      if (!configStillMatches()) {
        void checkSnapshot();
        toast.info(
          "Settings changed during retrieval — finished windows were saved for the previous configuration.",
        );
        return false;
      }

      // Advance snapshotCheckIdRef so any older in-flight checkSnapshot() cannot overwrite this result.
      snapshotCheckIdRef.current++;
      setSnapshotSummary(reconciled.snapshotSummary);
      setTaskSummary(reconciled.taskSummary);

      const notification = classifyRefreshOutcome({
        targetCount: inputs.targets.length,
        outcome,
        reconciled,
        snapshotWriteFailures,
        taskWriteErrors,
        hadNonPersistentWrite,
        deadlineMs: GLOBAL_DEADLINE_MS,
      });

      if (notification.kind === "write_error") {
        setStorageIssue({
          errorCode: notification.blockedError ? "blocked" : "transaction",
          error: notification.message,
          upgradeBlocked: Boolean(notification.blockedError),
        });
        setRunError(notification.message);
        toast.error(notification.message);
        return false;
      }

      if (reconciled.storageHealth.errorCode !== null) {
        setStorageIssue(reconciled.storageHealth);
      } else if (hadNonPersistentWrite) {
        setStorageIssue({
          errorCode: "unavailable",
          error:
            "Browser IndexedDB is unavailable — snapshots are held in memory for this tab only.",
          upgradeBlocked: false,
        });
      } else {
        setStorageIssue(null);
      }

      if (notification.kind === "cancelled_complete" || notification.kind === "cancelled") {
        toast.info(notification.message);
        return notification.kind === "cancelled_complete";
      }

      if (notification.kind === "partial_failure") {
        setPartialOutcome(outcome);
        setRunError(notification.message);
        if (notification.toastMessage) {
          toast.warning(notification.toastMessage);
        }
        return false;
      }

      if (notification.kind === "incomplete" || notification.kind === "memory_only") {
        if (notification.kind === "incomplete") setRunError(notification.message);
        toast.warning(notification.message);
        return notification.kind === "memory_only";
      }

      toast.success(notification.message);
      return true;
    } catch {
      if (!isCurrentRun()) return false;
      if (controller.signal.aborted) {
        toast.info("Satellite data refresh cancelled");
      } else {
        setRunError("Something went wrong while retrieving satellite predictions. Please try again.");
      }
      return false;
    } finally {
      if (isCurrentRun()) {
        setRunning(false);
        setProgress(null);
        abortRef.current = null;
      }
    }
  };

  /** Retrieves missing genuine predictions, then runs the unchanged astronomy and scheduler. */
  const generateNightPlan = async (allowPartial = false) => {
    if (running || !hydrated) return;
    const session = validateSession();
    if (!session) {
      setRunError("Please complete the highlighted observatory, session and target fields before generating a plan.");
      return;
    }
    const targets = inputs.targets;
    const startedConfigKey = currentConfigKeyRef.current;
    setRunning(true);
    setProgress(null);
    try {
      if (mode === "demo") {
        const passes: Record<string, SatPass[]> = {};
        for (const t of targets) passes[t.id] = generateDemoPasses(t, session);
        const plan = assemblePlan(session, targets, passes, "demo", Date.now(), {
          dataOrigin: "demo",
          isPartial: false,
        });
        setPlan(plan);
        toast.success("Demo plan ready");
        await navigate({ to: "/results" });
        return;
      }

      let reconciled = await reconcileSessionSnapshots(session, targets);
      if (!allowPartial && !reconciled.snapshotSummary.complete) {
        const refreshed = await refreshSatelliteData();
        if (!refreshed) return;
        setRunning(true);
        if (currentConfigKeyRef.current !== startedConfigKey) {
          setRunError("Settings changed during retrieval. Generate again to use the current settings.");
          return;
        }
        reconciled = await reconcileSessionSnapshots(session, targets);
      }
      snapshotCheckIdRef.current++;
      setSnapshotSummary(reconciled.snapshotSummary);
      setTaskSummary(reconciled.taskSummary);
      if (reconciled.writeFailures.length > 0) {
        const first = reconciled.writeFailures[0]!;
        const msg = first.errorCode === "blocked"
          ? "Browser storage upgrade is blocked by another open OrbitGuard tab. Close other OrbitGuard tabs and retry."
          : first.error;
        setStorageIssue({
          errorCode: first.errorCode ?? "transaction",
          error: msg,
          upgradeBlocked: first.errorCode === "blocked",
        });
        setRunError(msg);
        toast.error(msg);
        return;
      }
      const summary = reconciled.snapshotSummary;
      if (summary.matchedTargets === 0 || (!summary.complete && !allowPartial)) {
        const msg = `Only ${summary.matchedTargets} of ${targets.length} targets have a fresh SatChecker snapshot. Refresh the missing targets, or explicitly generate a partial plan below.`;
        setRunError(msg);
        toast.error(msg);
        return;
      }
      const includedTargets = allowPartial
        ? targets.filter((t) => summary.passesByTarget[t.id] !== undefined)
        : targets;
      const plan = assemblePlan(
        session,
        includedTargets,
        summary.passesByTarget,
        "live",
        summary.newestRetrievedAt ?? Date.now(),
        {
          dataOrigin: "snapshot",
          isPartial: !summary.complete,
          missingTargetIds: summary.missingTargetIds,
          apiVersion: summary.apiVersion,
          providerSource: summary.providerSource,
        },
      );
      setPlan(plan);
      toast.success(plan.isPartial
        ? "Partial observation plan ready (not complete)"
        : "Observation plan generated from SatChecker snapshot");
      await navigate({ to: "/results" });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unexpected calculation or storage error.";
      const msg = `Could not generate the night plan: ${detail} No replacement schedule was created. Please retry.`;
      setRunError(msg);
      toast.error(msg);
    } finally {
      setRunning(false);
    }
  };

  const preview = resolvedPreview.session;
  const sessionDurationMin = preview
    ? Math.round((preview.sessionEndMs - preview.sessionStartMs) / 60_000)
    : null;
  const pct = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
  const hasCompleteSnapshot = Boolean(snapshotSummary?.complete);
  const hasPartialSnapshot = Boolean(
    snapshotSummary && snapshotSummary.matchedTargets > 0 && !snapshotSummary.complete,
  );
  const generateBtnState = useMemo(
    () =>
      getGenerateButtonState({
        mode,
        hydrated,
        running,
        hasValidSession: Boolean(preview),
        targetCount: inputs.targets.length,
        snapshotSummary,
        taskSummary,
        storageIssue,
      }),
    [mode, hydrated, running, preview, inputs.targets.length, snapshotSummary, taskSummary, storageIssue],
  );

  return (
    <>
      <div className="relative mb-7 overflow-hidden rounded-md border border-border/75 bg-[#05070d]">
        <SurveyPlateBackdrop />
        <div className="relative z-10 px-6 py-6 sm:px-7">
          <PageHeader
            className="mb-0 border-b-0 pb-0"
            eyebrow="Sequence configuration"
            title="Observation Planner"
            subtitle="Configure site, session window, telescope model and target queue. Then refresh live SatChecker predictions and generate your plan."
            actions={
              <Button variant="outline" size="sm" asChild className="bg-[#0b101a]/75">
                <Link to="/">
                  <ArrowLeft /> Dashboard
                </Link>
              </Button>
            }
          />
        </div>
      </div>

      <div className="grid gap-7 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0">
          <Tabs value={step} onValueChange={(v) => setStep(v as StepId)}>
            {/* Four-step horizontal underline navigation (no nested pill boxes) */}
            <TabsList className="grid h-auto w-full grid-cols-2 justify-start gap-0 rounded-none border-b border-border/75 bg-transparent p-0 md:grid-cols-4">
              {STEPS.map((s, i) => {
                const isActive = s.id === step;
                const hasErr = stepHasError(s);
                const isDone = i < stepIndex && !hasErr;
                return (
                  <TabsTrigger
                    key={s.id}
                    value={s.id}
                    className={cn(
                      "-mb-px flex h-auto items-center justify-start gap-2.5 rounded-none border-b-2 border-transparent bg-transparent px-3 py-3 text-left text-muted-foreground shadow-none transition-colors hover:text-foreground",
                      "data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none",
                    )}
                  >
                    <span
                      className={cn(
                        "font-mono text-[11px] font-medium tabular-nums",
                        hasErr
                          ? "text-destructive"
                          : isActive
                            ? "text-primary"
                            : isDone
                              ? "text-success"
                              : "text-muted-foreground/75",
                      )}
                    >
                      {hasErr ? "!" : isDone ? <Check className="size-3.5" /> : s.num}
                    </span>
                    <span className="truncate font-display text-[13px] font-medium">{s.label}</span>
                  </TabsTrigger>
                );
              })}
            </TabsList>

            {/* Step 01 — Observatory */}
            <TabsContent value="observatory" className="mt-5">
              <Panel
                title="01. Observatory"
                description="Geographic coordinates and time zone of your observing site."
                actions={
                  <Button variant="outline" size="sm" onClick={useExampleObservatory}>
                    <MapPin /> Use example observatory
                  </Button>
                }
              >
                <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_18rem]">
                  <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
                    <div className="sm:col-span-2">
                      <Field label="Observatory name" optional>
                        {(p) => (
                          <Input
                            {...p}
                            value={inputs.observatoryName}
                            maxLength={100}
                            placeholder="e.g. Indian Astronomical Observatory"
                            onChange={(e) => set({ observatoryName: e.target.value })}
                          />
                        )}
                      </Field>
                    </div>
                    <Field label="Latitude (degrees)" hint="North is positive (-90 to +90)" error={errors["latitude"]}>
                      {(p) => (
                        <Input
                          {...p}
                          className="font-mono"
                          inputMode="decimal"
                          value={inputs.latitude}
                          placeholder="e.g. 32.7794"
                          onChange={(e) => set({ latitude: e.target.value })}
                        />
                      )}
                    </Field>
                    <Field label="Longitude (degrees)" hint="East is positive (-180 to +180)" error={errors["longitude"]}>
                      {(p) => (
                        <Input
                          {...p}
                          className="font-mono"
                          inputMode="decimal"
                          value={inputs.longitude}
                          placeholder="e.g. 78.9642"
                          onChange={(e) => set({ longitude: e.target.value })}
                        />
                      )}
                    </Field>
                    <Field label="Elevation (metres)" hint="Above sea level" error={errors["elevation"]}>
                      {(p) => (
                        <Input
                          {...p}
                          className="font-mono"
                          inputMode="decimal"
                          value={inputs.elevation}
                          placeholder="e.g. 4500"
                          onChange={(e) => set({ elevation: e.target.value })}
                        />
                      )}
                    </Field>
                    <Field label="Time zone" hint="IANA name (e.g. Asia/Kolkata)" error={errors["timezone"]}>
                      {(p) => (
                        <>
                          <Input
                            {...p}
                            className="font-mono"
                            list="og-timezones"
                            value={inputs.timezone}
                            onChange={(e) => set({ timezone: e.target.value })}
                          />
                          <datalist id="og-timezones">
                            {TIMEZONES.map((tz) => (
                              <option key={tz} value={tz} />
                            ))}
                          </datalist>
                        </>
                      )}
                    </Field>
                  </div>
                  <div className="flex flex-col justify-start">
                    <CoordinateReticle
                      latitude={inputs.latitude}
                      longitude={inputs.longitude}
                      elevation={inputs.elevation}
                    />
                  </div>
                </div>
              </Panel>
            </TabsContent>

            {/* Step 02 — Session */}
            <TabsContent value="session" className="mt-5">
              <Panel
                title="02. Observation session"
                description="Times are entered in the observatory time zone and converted to UTC and Julian Date."
              >
                <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
                  <Field label="Observation date" error={errors["date"]}>
                    {(p) => (
                      <Input
                        {...p}
                        type="date"
                        className="font-mono"
                        value={inputs.date}
                        onChange={(e) => set({ date: e.target.value })}
                      />
                    )}
                  </Field>
                  <Field label="Satellite data source" hint="CelesTrak is default; “Any available source” checks all catalogues">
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
                  <Field label="Starting time (local)" error={errors["startTime"]}>
                    {(p) => (
                      <Input
                        {...p}
                        type="time"
                        className="font-mono"
                        value={inputs.startTime}
                        onChange={(e) => set({ startTime: e.target.value })}
                      />
                    )}
                  </Field>
                  <Field label="Ending time (local)" error={errors["endTime"]}>
                    {(p) => (
                      <Input
                        {...p}
                        type="time"
                        className="font-mono"
                        value={inputs.endTime}
                        onChange={(e) => set({ endTime: e.target.value })}
                      />
                    )}
                  </Field>
                  <label className="flex cursor-pointer items-center gap-3 border-t border-border/75 pt-4 text-sm sm:col-span-2">
                    <Switch
                      checked={inputs.endsNextDay}
                      onCheckedChange={(v) => set({ endsNextDay: v, endTime: inputs.endTime })}
                    />
                    <span>
                      <span className="font-medium text-foreground">Overnight session (ends next day)</span>
                      <span className="block text-xs text-muted-foreground">
                        Enable when the observing window continues past local midnight.
                      </span>
                    </span>
                  </label>
                </div>

                {preview && sessionDurationMin !== null && (
                  <div className="mt-5 grid gap-4 border-t border-border/75 pt-4 font-mono text-xs sm:grid-cols-3">
                    <div>
                      <p className="text-[10.5px] tracking-[0.08em] uppercase text-muted-foreground">
                        Session duration
                      </p>
                      <p className="mt-1 tabular-nums text-foreground">{formatDurationMin(sessionDurationMin)}</p>
                    </div>
                    <div>
                      <p className="text-[10.5px] tracking-[0.08em] uppercase text-muted-foreground">
                        UTC window
                      </p>
                      <p className="mt-1 tabular-nums text-foreground">
                        {formatUtc(preview.sessionStartMs).slice(5)} – {formatUtc(preview.sessionEndMs).slice(11)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10.5px] tracking-[0.08em] uppercase text-muted-foreground">
                        Start Julian Date
                      </p>
                      <p className="mt-1 tabular-nums text-foreground">
                        {utcMsToJulianDate(preview.sessionStartMs).toFixed(5)}
                      </p>
                    </div>
                  </div>
                )}
              </Panel>
            </TabsContent>

            {/* Step 03 — Telescope */}
            <TabsContent value="telescope" className="mt-5">
              <Panel
                title="03. Telescope configuration"
                description="Optical geometry and safety constraints evaluated for every candidate exposure window."
              >
                <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <Field label="Telescope name" optional>
                      {(p) => (
                        <Input
                          {...p}
                          value={inputs.telescopeName}
                          maxLength={100}
                          placeholder="e.g. 0.5 m reflector"
                          onChange={(e) => set({ telescopeName: e.target.value })}
                        />
                      )}
                    </Field>
                  </div>
                  <Field
                    label="Field-of-view radius (degrees)"
                    hint="Radius from boresight, not full diameter"
                    error={errors["fovRadius"]}
                  >
                    {(p) => (
                      <Input
                        {...p}
                        className="font-mono"
                        inputMode="decimal"
                        value={inputs.fovRadius}
                        onChange={(e) => set({ fovRadius: e.target.value })}
                      />
                    )}
                  </Field>
                  <Field
                    label="Minimum target altitude (degrees)"
                    hint="Targets below this elevation are excluded"
                    error={errors["minAltitude"]}
                  >
                    {(p) => (
                      <Input
                        {...p}
                        className="font-mono"
                        inputMode="decimal"
                        value={inputs.minAltitude}
                        onChange={(e) => set({ minAltitude: e.target.value })}
                      />
                    )}
                  </Field>
                  <div className="sm:col-span-2 sm:max-w-xs">
                    <Field
                      label="Safety buffer (minutes)"
                      optional
                      hint="Margin added before and after each block when counting crossings"
                      error={errors["bufferMin"]}
                    >
                      {(p) => (
                        <Input
                          {...p}
                          className="font-mono"
                          inputMode="decimal"
                          value={inputs.bufferMin}
                          onChange={(e) => set({ bufferMin: e.target.value })}
                        />
                      )}
                    </Field>
                  </div>
                </div>
                <div className="mt-4">
                  <FovSchematic
                    fovRadius={inputs.fovRadius}
                    minAltitude={inputs.minAltitude}
                    bufferMin={inputs.bufferMin}
                  />
                </div>
              </Panel>
            </TabsContent>

            {/* Step 04 — Targets */}
            <TabsContent value="targets" className="mt-5">
              <Panel
                title="04. Target queue"
                description="Add astronomical targets with J2000 coordinates, exposure duration and scientific priority."
                actions={
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" onClick={loadExamples}>
                      <Sparkles /> Load examples
                    </Button>
                    <Button size="sm" onClick={openAdd}>
                      <Plus /> Add target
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
                    text="Add your own targets with RA/Dec coordinates, or load three sample deep-sky targets."
                    action={
                      <div className="flex flex-wrap justify-center gap-2">
                        <Button onClick={openAdd}>
                          <Plus /> Add target
                        </Button>
                        <Button variant="outline" onClick={loadExamples}>
                          Load examples
                        </Button>
                      </div>
                    }
                  />
                ) : (
                  <div className="overflow-x-auto border-t border-border/75">
                    <Table>
                      <TableHeader>
                        <TableRow className="border-border/75 hover:bg-transparent">
                          <TableHead className="w-10 font-mono text-[10.5px] uppercase tracking-[0.06em]">#</TableHead>
                          <TableHead className="font-mono text-[10.5px] uppercase tracking-[0.06em]">Target</TableHead>
                          <TableHead className="text-right font-mono text-[10.5px] uppercase tracking-[0.06em]">RA (°)</TableHead>
                          <TableHead className="text-right font-mono text-[10.5px] uppercase tracking-[0.06em]">Dec (°)</TableHead>
                          <TableHead className="text-right font-mono text-[10.5px] uppercase tracking-[0.06em]">Exposure</TableHead>
                          <TableHead className="font-mono text-[10.5px] uppercase tracking-[0.06em]">Priority</TableHead>
                          <TableHead className="text-right font-mono text-[10.5px] uppercase tracking-[0.06em]">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {inputs.targets.map((t, i) => (
                          <TableRow key={t.id}>
                            <TableCell className="font-mono text-xs tabular-nums text-muted-foreground">
                              {String(i + 1).padStart(2, "0")}
                            </TableCell>
                            <TableCell className="font-medium text-foreground">{t.name}</TableCell>
                            <TableCell className="text-right font-mono text-xs tabular-nums">
                              {t.ra.toFixed(4)}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs tabular-nums">
                              {t.dec.toFixed(4)}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs tabular-nums">
                              {t.durationMin} min
                            </TableCell>
                            <TableCell>
                              <PriorityBadge priority={t.priority} />
                            </TableCell>
                            <TableCell>
                              <div className="flex justify-end gap-1">
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="size-8"
                                  aria-label={`Edit ${t.name}`}
                                  onClick={() => openEdit(t)}
                                >
                                  <Pencil className="size-3.5" />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="size-8 text-destructive hover:text-destructive"
                                  aria-label={`Remove ${t.name}`}
                                  onClick={() =>
                                    set({ targets: inputs.targets.filter((x) => x.id !== t.id) })
                                  }
                                >
                                  <Trash2 className="size-3.5" />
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

          <div className="mt-5 flex items-center justify-between gap-3">
            <Button
              variant="outline"
              size="sm"
              disabled={stepIndex === 0}
              onClick={() => setStep(STEPS[stepIndex - 1]?.id ?? "observatory")}
            >
              <ArrowLeft /> Previous step
            </Button>
            {stepIndex < STEPS.length - 1 && (
              <Button size="sm" onClick={() => setStep(STEPS[stepIndex + 1]?.id ?? "targets")}>
                Next: {STEPS[stepIndex + 1]?.label} <ArrowRight />
              </Button>
            )}
          </div>
        </div>

        {/* Sticky Plan Control & Transparent Generation Monitor */}
        <aside className="xl:sticky xl:top-24 xl:self-start">
          <Panel variant="midnight" title="Plan control">
            <dl className="space-y-2 text-xs">
              {[
                [
                  "Observatory",
                  inputs.observatoryName ||
                    (inputs.latitude && inputs.longitude
                      ? `${inputs.latitude}°, ${inputs.longitude}°`
                      : "Not set"),
                ],
                [
                  "Session",
                  hydrated && inputs.date
                    ? `${inputs.date} · ${inputs.startTime}–${inputs.endTime}`
                    : "Not set",
                ],
                ["FOV radius", inputs.fovRadius ? `${inputs.fovRadius}°` : "Not set"],
                ["Min altitude", inputs.minAltitude ? `${inputs.minAltitude}°` : "Not set"],
                ["Targets queued", String(inputs.targets.length)],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">{k}</dt>
                  <dd className="min-w-0 truncate text-right font-mono tabular-nums text-foreground">
                    {v}
                  </dd>
                </div>
              ))}
              <div className="flex justify-between gap-3 pt-1">
                <dt className="text-muted-foreground">Mode</dt>
                <dd className="flex items-center gap-2 font-medium text-foreground">
                  {mode === "demo" ? (
                    <DemoBadge />
                  ) : (
                    <span className="text-primary">Live Prediction</span>
                  )}
                </dd>
              </div>
            </dl>

            {mode === "live" && (
              <div className="mt-4 border-t border-border/75 pt-3.5 text-xs">
                <div className="flex items-center gap-2 font-mono text-[10.5px] font-medium tracking-[0.08em] uppercase text-foreground">
                  <Database className="size-3.5 text-primary" />
                  <span>Prediction snapshot</span>
                </div>
                {snapshotSummary && snapshotSummary.totalTargets > 0 ? (
                  hasCompleteSnapshot ? (
                    <p className="mt-1.5 leading-relaxed text-muted-foreground">
                      Cached exact match ({snapshotSummary.matchedTargets}/{snapshotSummary.totalTargets} targets).
                      Retrieved{" "}
                      <span className="font-mono text-foreground">
                        {formatDateTime(snapshotSummary.oldestRetrievedAt!, inputs.timezone)}
                      </span>
                      . Valid until{" "}
                      <span className="font-mono text-foreground">
                        {formatDateTime(snapshotSummary.expiresAt!, inputs.timezone)}
                      </span>
                      .
                    </p>
                  ) : hasPartialSnapshot ? (
                    <p className="mt-1.5 leading-relaxed text-warning">
                      Partial snapshot: {snapshotSummary.matchedTargets} of {snapshotSummary.totalTargets} targets cached.
                      Refresh the remaining targets for a complete plan.
                    </p>
                  ) : (
                    <p className="mt-1.5 leading-relaxed text-muted-foreground">
                      No exact-match snapshot cached yet. Refresh Satellite Data to retrieve genuine SatChecker passes.
                    </p>
                  )
                ) : (
                  <p className="mt-1.5 leading-relaxed text-muted-foreground">
                    Complete observatory, session and target inputs to check for a cached snapshot.
                  </p>
                )}
                {taskSummary &&
                  !hasCompleteSnapshot &&
                  (taskSummary.pendingTasks.length > 0 || taskSummary.completedWindows > 0) && (
                    <p className="mt-1.5 font-mono text-[10.5px] leading-relaxed text-muted-foreground">
                      Saved windows: {taskSummary.completedWindows}/{taskSummary.totalExpectedWindows}
                      {taskSummary.pendingTasks.length > 0
                        ? ` · ${taskSummary.pendingTasks.length} pending task${taskSummary.pendingTasks.length === 1 ? "" : "s"} ready to resume`
                        : ""}
                    </p>
                  )}
              </div>
            )}

            <p className="mt-4 text-[11px] leading-relaxed text-muted-foreground">
              {mode === "demo"
                ? "Generates synthetic sample passes locally for interface testing."
                : "Retrieves or uses verified SatChecker snapshots, computes Astronomy Engine visibility and assigns conflict-reduced slots."}
            </p>

            <div className="mt-3 flex flex-col gap-2">
              {mode === "live" && (
                <>
                  <Button
                    size="lg"
                    variant={hasCompleteSnapshot ? "outline" : "default"}
                    className="w-full"
                    onClick={() => void refreshSatelliteData()}
                    disabled={running || !hydrated}
                  >
                    {running && progress ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                    Refresh Satellite Data
                  </Button>
                  {(hasCompleteSnapshot || hasPartialSnapshot) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="w-full text-xs text-muted-foreground hover:text-foreground"
                      onClick={() => void refreshSatelliteData(undefined, { force: true })}
                      disabled={running || !hydrated}
                    >
                      <RefreshCw className="size-3.5" />
                      Force Refresh
                    </Button>
                  )}
                </>
              )}

              <Button
                size="lg"
                className="w-full"
                variant={mode === "demo" || hasCompleteSnapshot ? "default" : "outline"}
                onClick={() => void generateNightPlan(false)}
                disabled={generateBtnState.disabled}
                aria-describedby="generate-plan-hint"
                aria-busy={running}
              >
                {running && !progress ? <Loader2 className="animate-spin" /> : <Sparkles />}
                {running && !progress ? "Generating plan…" : mode === "demo" ? "Generate Demo Plan" : "Generate Night Plan"}
              </Button>
              {generateBtnState.reason && (
                <p
                  id="generate-plan-hint"
                  className={cn(
                    "text-[11px] leading-relaxed",
                    generateBtnState.isError ? "text-destructive" : "text-muted-foreground",
                  )}
                >
                  {generateBtnState.reason}
                </p>
              )}
            </div>

            {running && !progress && (
              <p role="status" aria-live="polite" className="mt-3 text-xs text-muted-foreground">
                Checking predictions and preparing your night plan…
              </p>
            )}

            {/* Transparent Plan Generation Progress Monitor */}
            {running && progress && (
              <div
                className="mt-4 space-y-3 border-t border-primary/40 pt-4"
                role="status"
                aria-live="polite"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-mono text-[10.5px] font-medium tracking-[0.08em] uppercase text-foreground">
                    Live retrieval monitor
                  </span>
                  <span className="font-mono tabular-nums text-muted-foreground">
                    {Math.floor(progress.elapsedMs / 1000)}s / {Math.round(progress.deadlineMs / 1000)}s
                  </span>
                </div>
                <Progress value={pct} className="h-1.5" />
                <p className="text-[11px] text-muted-foreground">{progress.label}</p>

                <dl className="grid grid-cols-3 gap-2 border-y border-border/80 py-2 text-[11px]">
                  <div>
                    <dt className="text-muted-foreground">Requested</dt>
                    <dd className="font-mono tabular-nums text-foreground">{progress.requestedTargets}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Submitted</dt>
                    <dd className="font-mono tabular-nums text-foreground">
                      {progress.submitted}/{progress.total}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Done</dt>
                    <dd className="font-mono tabular-nums text-success">{progress.completed}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Processing</dt>
                    <dd className="font-mono tabular-nums text-primary">{progress.processing}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Failed</dt>
                    <dd className="font-mono tabular-nums text-destructive">{progress.failed}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Windows</dt>
                    <dd className="font-mono tabular-nums text-foreground">{progress.total}</dd>
                  </div>
                </dl>

                {progress.targets.length > 0 && (
                  <ul className="max-h-52 space-y-2 overflow-auto">
                    {progress.targets.map((tp) => {
                      const st = targetStateStyle(tp.state);
                      return (
                        <li
                          key={tp.targetId}
                          className="border-b border-border/60 py-2 text-[11px] last:border-b-0"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-medium text-foreground">{tp.targetName}</span>
                            <span className={cn("shrink-0 font-mono text-[10px] font-semibold", st.tone)}>
                              {st.text}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 font-mono text-[10px] text-muted-foreground">
                            <span>
                              Sub {tp.jobsSubmitted}/{tp.jobsTotal}
                              {tp.resumedJobs > 0 ? ` (${tp.resumedJobs} resumed)` : ""}
                              {tp.upstreamStatus
                                ? ` · ${tp.upstreamStatus}${tp.progressPct !== null ? ` ${tp.progressPct}%` : ""}`
                                : ""}
                            </span>
                            {tp.sampleCount !== null && tp.passCount !== null ? (
                              <span className="text-foreground">
                                {tp.sampleCount} samples · {tp.passCount} passes
                              </span>
                            ) : (
                              <span>Win {tp.jobsDone}/{tp.jobsTotal}</span>
                            )}
                          </div>
                          {tp.error && (
                            <p className="mt-1 text-[10px] text-destructive">{tp.error}</p>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}

                <Button
                  variant="outline"
                  size="sm"
                  className="w-full"
                  onClick={() => abortRef.current?.abort()}
                >
                  Cancel retrieval
                </Button>
              </div>
            )}

            {runError && (
              <Alert variant="destructive" className="mt-4">
                <AlertCircle className="size-4" />
                <AlertTitle>Unable to complete night plan</AlertTitle>
                <AlertDescription>
                  <p className="break-words text-xs">{runError}</p>
                  {partialOutcome && partialOutcome.failedTargets.length > 0 && (
                    <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs">
                      {partialOutcome.failedTargets.map((ft) => {
                        const counts = formatTargetWindowCount(
                          taskSummary,
                          ft.targetId,
                          ft.completedWindows,
                          ft.totalWindows,
                        );
                        return (
                          <li key={ft.targetId}>
                            <span className="font-medium">{ft.targetName}:</span>{" "}
                            {ft.timedOut ? "timed out" : ft.error}
                            {counts.total > 1
                              ? ` (${counts.completed}/${counts.total} windows saved)`
                              : ""}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  <div className="mt-3 flex flex-col gap-2">
                    {snapshotSummary && snapshotSummary.missingTargetIds.length > 0 && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="w-full"
                        onClick={() => void refreshSatelliteData(snapshotSummary.missingTargetIds)}
                        disabled={running}
                      >
                        <RefreshCw />{" "}
                        {taskSummary && taskSummary.pendingTasks.length > 0
                          ? `Resume pending tasks (${taskSummary.pendingTasks.length})`
                          : `Retry missing targets (${snapshotSummary.missingTargetIds.length})`}
                      </Button>
                    )}
                    {hasPartialSnapshot && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="w-full border-warning/60 text-warning hover:bg-warning/10 hover:text-warning"
                        onClick={() => void generateNightPlan(true)}
                        disabled={running}
                      >
                        Generate partial plan ({snapshotSummary?.matchedTargets}/{snapshotSummary?.totalTargets})
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full border-warning/60 text-warning hover:bg-warning/10 hover:text-warning"
                      onClick={() => {
                        setMode("demo");
                        setRunError(null);
                        setPartialOutcome(null);
                      }}
                    >
                      <FlaskConical /> Switch to Demo Mode
                    </Button>
                  </div>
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
                {(p) => (
                  <Input
                    {...p}
                    autoFocus
                    value={draft.name}
                    maxLength={80}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  />
                )}
              </Field>
            </div>
            <Field label="Right Ascension (degrees)" hint="0 to 360" error={draftErrors["ra"]}>
              {(p) => (
                <Input
                  {...p}
                  className="font-mono"
                  inputMode="decimal"
                  value={draft.ra}
                  onChange={(e) => setDraft({ ...draft, ra: e.target.value })}
                />
              )}
            </Field>
            <Field label="Declination (degrees)" hint="-90 to +90" error={draftErrors["dec"]}>
              {(p) => (
                <Input
                  {...p}
                  className="font-mono"
                  inputMode="decimal"
                  value={draft.dec}
                  onChange={(e) => setDraft({ ...draft, dec: e.target.value })}
                />
              )}
            </Field>
            <Field label="Exposure duration (minutes)" error={draftErrors["durationMin"]}>
              {(p) => (
                <Input
                  {...p}
                  className="font-mono"
                  inputMode="decimal"
                  value={draft.durationMin}
                  onChange={(e) => setDraft({ ...draft, durationMin: e.target.value })}
                />
              )}
            </Field>
            <Field label="Scientific priority">
              {(p) => (
                <Select
                  value={draft.priority}
                  onValueChange={(v) => setDraft({ ...draft, priority: v as Priority })}
                >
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
