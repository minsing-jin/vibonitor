"use client";

/**
 * `<PullPushToolbar>` — the AC 6 "explicit Pull + explicit Push" chrome.
 *
 * Shows dirty counts from `useSync(projectId)` and exposes two buttons:
 *   - Pull: calls `POST /api/vibo/sync/pull` for the project.
 *   - Push: calls `POST /api/vibo/sync/push` for the project.
 *
 * If the API returns a `409` with a conflict payload, `useSync` stashes
 * it in `activeConflict` — the toolbar renders a
 * `<ConflictResolutionDialog>` overlay inline so the host does not
 * need to compose a second component.
 */

import * as React from "react";
import { cn } from "../lib/cn.js";
import { useSync } from "./hooks.js";
import { ConflictResolutionDialog } from "./ConflictResolutionDialog.js";

export interface PullPushToolbarProps {
  projectId: string;
  className?: string;
  /** Optional override for the "entity label" in the dirty pill. */
  entityLabel?: string;
}

export function PullPushToolbar({
  projectId,
  className,
  entityLabel = "issue",
}: PullPushToolbarProps) {
  const sync = useSync({ projectId });
  const [busy, setBusy] = React.useState<"pull" | "push" | null>(null);

  const handlePull = async () => {
    setBusy("pull");
    try {
      await sync.pull();
    } finally {
      setBusy(null);
    }
  };
  const handlePush = async () => {
    setBusy("push");
    try {
      await sync.push();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-md border border-zinc-800 bg-zinc-950/60 px-2 py-1 text-xs text-zinc-300",
        className
      )}
      data-testid="pull-push-toolbar"
    >
      <span className="text-[11px] uppercase tracking-[0.14em] text-zinc-500">
        Sync
      </span>
      <DirtyPill label={`${sync.dirtyLocal} local ${entityLabel}`} active={sync.dirtyLocal > 0} color="amber" />
      <DirtyPill label={`${sync.dirtyRemote} remote ${entityLabel}`} active={sync.dirtyRemote > 0} color="cyan" />
      {sync.conflicts > 0 ? (
        <DirtyPill label={`${sync.conflicts} conflict${sync.conflicts === 1 ? "" : "s"}`} active color="red" />
      ) : null}
      <div className="ml-2 flex items-center gap-1">
        <button
          type="button"
          onClick={handlePull}
          disabled={busy !== null || sync.status === "loading"}
          className="rounded border border-zinc-700 px-2 py-1 text-xs hover:bg-zinc-800 disabled:opacity-60"
          data-testid="sync-pull"
        >
          {busy === "pull" ? "Pulling…" : "Pull"}
        </button>
        <button
          type="button"
          onClick={handlePush}
          disabled={busy !== null || sync.status === "loading"}
          className="rounded border border-zinc-700 bg-cyan-700/20 px-2 py-1 text-xs text-cyan-100 hover:bg-cyan-700/30 disabled:opacity-60"
          data-testid="sync-push"
        >
          {busy === "push" ? "Pushing…" : "Push"}
        </button>
      </div>
      {sync.error ? (
        <span className="ml-2 text-[11px] text-red-300">{sync.error}</span>
      ) : null}
      {sync.activeConflict ? (
        <ConflictResolutionDialog
          conflict={sync.activeConflict}
          onClose={sync.closeConflict}
          onResolve={async (proposal) => {
            const ok = await sync.resolve({
              entity_type: sync.activeConflict!.entity_type,
              entity_id: sync.activeConflict!.entity_id,
              merged_content: proposal.content,
              proposal_id: proposal.id,
            });
            return ok;
          }}
        />
      ) : null}
    </div>
  );
}

function DirtyPill({
  label,
  active,
  color,
}: {
  label: string;
  active: boolean;
  color: "amber" | "cyan" | "red";
}) {
  const colorClass =
    color === "amber"
      ? "bg-amber-500/20 text-amber-200"
      : color === "cyan"
        ? "bg-cyan-500/20 text-cyan-200"
        : "bg-red-500/20 text-red-200";
  return (
    <span
      className={cn(
        "rounded-full px-2 py-0.5 text-[11px]",
        active ? colorClass : "bg-zinc-800 text-zinc-500"
      )}
    >
      {label}
    </span>
  );
}
