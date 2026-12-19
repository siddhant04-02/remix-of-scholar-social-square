import type {
  CacheHealthState,
  ReconcileSessionResult,
  SessionSnapshotSummary,
  SessionTaskSummary,
  StorageWriteResult,
} from "./cache";
import { GLOBAL_DEADLINE_MS, type LiveFetchOutcome } from "./predict";
import type { Mode } from "./types";

export interface GenerateButtonState {
  disabled: boolean;
  reason: string | null;
  isError: boolean;
}

/**
 * Computes whether Generate Night Plan is enabled and the exact factual explanation
 * shown beneath it when disabled.
 */
export function getGenerateButtonState(args: {
  mode: Mode;
  hydrated: boolean;
  running: boolean;
  hasValidSession: boolean;
  targetCount: number;
  snapshotSummary: SessionSnapshotSummary | null;
  taskSummary: SessionTaskSummary | null;
  storageIssue: CacheHealthState | null;
}): GenerateButtonState {
  const hasCompleteSnapshot = Boolean(args.snapshotSummary?.complete);
  const disabled = args.running || !args.hydrated || (args.mode === "live" && !hasCompleteSnapshot);

  if (args.mode !== "live" || !args.hydrated || args.running || hasCompleteSnapshot) {
    return { disabled, reason: null, isError: false };
  }

  if (args.storageIssue?.upgradeBlocked || args.snapshotSummary?.upgradeBlocked) {
    return {
      disabled: true,
      reason: "Browser storage upgrade is blocked — close other open OrbitGuard tabs and refresh.",
      isError: true,
    };
  }
  if (args.storageIssue?.errorCode === "transaction" || args.storageIssue?.errorCode === "blocked") {
    return {
      disabled: true,
      reason: args.storageIssue.error ?? "Snapshot could not be saved to browser storage.",
      isError: true,
    };
  }
  if (!args.hasValidSession || args.targetCount === 0) {
    return {
      disabled: true,
      reason: "Complete observatory, session, and target inputs first.",
      isError: false,
    };
  }
  if (args.taskSummary && args.taskSummary.failedWindows > 0) {
    const n = args.taskSummary.failedWindows;
    return {
      disabled: true,
      reason: `${n} window${n === 1 ? "" : "s"} failed or expired — retry to complete the snapshot.`,
      isError: false,
    };
  }
  if (args.taskSummary && args.taskSummary.pendingTasks.length > 0) {
    const n = args.taskSummary.pendingTasks.length;
    return {
      disabled: true,
      reason: `${n} window${n === 1 ? "" : "s"} still pending (${args.taskSummary.completedWindows}/${args.taskSummary.totalExpectedWindows} completed) — resume to finish.`,
      isError: false,
    };
  }
  if (args.taskSummary && args.taskSummary.completedWindows > 0) {
    return {
      disabled: true,
      reason: `${args.taskSummary.completedWindows}/${args.taskSummary.totalExpectedWindows} windows saved — refresh remaining windows to complete the snapshot.`,
      isError: false,
    };
  }
  if (
    args.snapshotSummary &&
    args.snapshotSummary.matchedTargets > 0 &&
    !args.snapshotSummary.complete
  ) {
    return {
      disabled: true,
      reason: `${args.snapshotSummary.matchedTargets}/${args.snapshotSummary.totalTargets} targets complete — refresh remaining targets.`,
      isError: false,
    };
  }
  return {
    disabled: true,
    reason: "No complete snapshot cached for these settings — click Refresh Satellite Data.",
    isError: false,
  };
}

export type RefreshNotificationKind =
  | "write_error"
  | "cancelled_complete"
  | "cancelled"
  | "partial_failure"
  | "incomplete"
  | "memory_only"
  | "success";

export interface RefreshNotification {
  kind: RefreshNotificationKind;
  message: string;
  toastMessage?: string;
  blockedError?: boolean;
}

export function formatTargetWindowCount(
  taskSummary: SessionTaskSummary | null | undefined,
  targetId: string,
  fallbackCompleted: number,
  fallbackTotal: number,
): { completed: number; total: number } {
  const canonical = taskSummary?.byTarget?.[targetId];
  if (canonical) {
    return { completed: canonical.completedWindows, total: canonical.totalWindows };
  }
  return { completed: fallbackCompleted, total: fallbackTotal };
}

/**
 * Selects which targets need upstream retrieval: normal refresh skips targets that already
 * have a fresh, complete `target_snapshots` entry; Force Refresh re-fetches all requested targets.
 */
export function selectTargetsForRefresh<T extends { id: string }>(
  requestedTargets: T[],
  snapshotSummary: SessionSnapshotSummary | null,
  force = false,
): { targetsToFetch: T[]; skippedCompleteIds: string[] } {
  if (force || !snapshotSummary) {
    return { targetsToFetch: requestedTargets, skippedCompleteIds: [] };
  }
  const missingSet = new Set(snapshotSummary.missingTargetIds);
  const targetsToFetch: T[] = [];
  const skippedCompleteIds: string[] = [];
  for (const t of requestedTargets) {
    if (missingSet.has(t.id)) {
      targetsToFetch.push(t);
    } else {
      skippedCompleteIds.push(t.id);
    }
  }
  return { targetsToFetch, skippedCompleteIds };
}

/**
 * Classifies the final notification after a Refresh Satellite Data run so success is
 * shown ONLY when every target snapshot is complete and durably saved.
 */
export function classifyRefreshOutcome(args: {
  targetCount: number;
  outcome: LiveFetchOutcome;
  reconciled: ReconcileSessionResult;
  snapshotWriteFailures: Array<{ targetName: string; result: StorageWriteResult }>;
  taskWriteErrors: StorageWriteResult[];
  hadNonPersistentWrite: boolean;
  deadlineMs?: number;
}): RefreshNotification {
  const { targetCount, outcome, reconciled, snapshotWriteFailures, taskWriteErrors, hadNonPersistentWrite } = args;
  const deadlineMs = args.deadlineMs ?? GLOBAL_DEADLINE_MS;

  const blockedError =
    snapshotWriteFailures.some((f) => f.result.errorCode === "blocked") ||
    reconciled.writeFailures.some((f) => f.errorCode === "blocked") ||
    taskWriteErrors.some((e) => e.errorCode === "blocked") ||
    reconciled.storageHealth.upgradeBlocked;

  const firstWriteFailureMsg =
    snapshotWriteFailures[0]?.result.error ??
    reconciled.writeFailures[0]?.error ??
    taskWriteErrors[0]?.error ??
    null;

  if (
    snapshotWriteFailures.length > 0 ||
    reconciled.writeFailures.length > 0 ||
    taskWriteErrors.length > 0
  ) {
    return {
      kind: "write_error",
      blockedError,
      message: blockedError
        ? "Browser storage upgrade is blocked by another open OrbitGuard tab. Close other OrbitGuard tabs and refresh again."
        : `Could not save satellite snapshot to browser storage: ${firstWriteFailureMsg ?? "storage write failed."}`,
    };
  }

  if (outcome.cancelled) {
    if (reconciled.snapshotSummary.complete) {
      return {
        kind: "cancelled_complete",
        message: "Refresh cancelled, and all completed windows were reconciled into a complete snapshot.",
      };
    }
    return {
      kind: "cancelled",
      message:
        outcome.resumableTaskCount > 0
          ? `Satellite data refresh cancelled (${outcome.resumableTaskCount} pending task${outcome.resumableTaskCount === 1 ? "" : "s"} saved to resume)`
          : "Satellite data refresh cancelled",
    };
  }

  if (outcome.failedTargets.length > 0) {
    const first = outcome.failedTargets[0]!;
    const firstCounts = formatTargetWindowCount(
      reconciled.taskSummary,
      first.targetId,
      first.completedWindows,
      first.totalWindows,
    );
    const kindLabel =
      first.errorKind === "timeout"
        ? "request timed out"
        : first.errorKind === "unavailable"
          ? "saved task expired or unavailable"
          : first.errorKind === "network"
            ? "network error"
            : first.errorKind === "deadline"
              ? "deadline exceeded"
              : "upstream error";
    const resumableCount = reconciled.taskSummary.pendingTasks.length;
    const resumeNote =
      resumableCount > 0
        ? ` ${resumableCount} pending task${resumableCount === 1 ? "" : "s"} saved for resume.`
        : "";
    const message = outcome.timedOut
      ? `Shared ${Math.round(deadlineMs / 1000)}s (${Math.round(deadlineMs / 60_000)}-min) deadline reached. ${reconciled.snapshotSummary.matchedTargets} of ${targetCount} targets complete (${reconciled.taskSummary.completedWindows}/${reconciled.taskSummary.totalExpectedWindows} windows saved).${resumeNote}`
      : outcome.failedTargets.length === 1
        ? `${first.targetName} (${kindLabel}): ${first.error} (${firstCounts.completed}/${firstCounts.total} windows saved).${resumeNote}`
        : `${outcome.failedTargets.length} targets incomplete (${first.targetName}, ${kindLabel}: ${first.error}). ${reconciled.taskSummary.completedWindows}/${reconciled.taskSummary.totalExpectedWindows} windows saved.${resumeNote}`;
    return {
      kind: "partial_failure",
      message,
      ...(reconciled.snapshotSummary.matchedTargets > 0
        ? {
            toastMessage: `Partial refresh: ${reconciled.snapshotSummary.matchedTargets} of ${targetCount} targets complete`,
          }
        : {}),
    };
  }

  if (!reconciled.snapshotSummary.complete) {
    return {
      kind: "incomplete",
      message: `Snapshot is still incomplete (${reconciled.snapshotSummary.matchedTargets}/${targetCount} targets, ${reconciled.taskSummary.completedWindows}/${reconciled.taskSummary.totalExpectedWindows} windows saved). Retry or refresh missing windows.`,
    };
  }

  if (hadNonPersistentWrite) {
    return {
      kind: "memory_only",
      message: `Snapshot ready in memory only for ${targetCount} target${targetCount === 1 ? "" : "s"} (IndexedDB unavailable).`,
    };
  }

  return {
    kind: "success",
    message: `Satellite snapshot saved for ${targetCount} target${targetCount === 1 ? "" : "s"} (${(outcome.elapsedMs / 1000).toFixed(1)}s)`,
  };
}
