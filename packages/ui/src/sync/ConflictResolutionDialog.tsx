"use client";

/**
 * `<ConflictResolutionDialog>` — modal overlay that shows the agent's
 * 3-way-merge summary + proposals for one conflicting entity.
 *
 * Layout:
 *   - Top: agent summary (natural-language description of the drift).
 *   - Middle left: proposal list (radio-style). Each proposal shows
 *     its title, rationale, and a short diff preview against the base.
 *   - Middle right: the rendered content of the currently-selected
 *     proposal (monospace pre block).
 *   - Bottom: Cancel / Apply buttons. Apply invokes `onResolve(proposal)`.
 */

import * as React from "react";
import { cn } from "../lib/cn.js";
import { AgentModelChip } from "../components/agent-model-chip.js";
import type { SyncConflict, SyncProposal } from "./types.js";

export interface ConflictResolutionDialogProps {
  conflict: SyncConflict;
  onClose: () => void;
  onResolve: (proposal: SyncProposal) => Promise<boolean>;
}

export function ConflictResolutionDialog({
  conflict,
  onClose,
  onResolve,
}: ConflictResolutionDialogProps) {
  const [selectedId, setSelectedId] = React.useState<string>(
    conflict.proposals[0]?.id ?? ""
  );
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const selected = conflict.proposals.find((p) => p.id === selectedId) ?? null;

  const handleApply = async () => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const ok = await onResolve(selected);
      if (!ok) setError("Failed to apply merge.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6"
      data-testid="conflict-resolution-dialog"
    >
      <div className="flex h-full w-full max-w-5xl flex-col rounded-lg border border-zinc-800 bg-zinc-950">
        <header className="flex items-start justify-between border-b border-zinc-800 px-5 py-3">
          <div>
            <p className="text-[11px] uppercase tracking-[0.18em] text-zinc-500">
              3-way merge · {conflict.entity_type}
            </p>
            <h2 className="mt-1 text-lg font-semibold text-zinc-100">
              {conflict.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            aria-label="Close merge dialog"
          >
            ✕
          </button>
        </header>
        <section className="border-b border-zinc-800 bg-zinc-900/40 px-5 py-3 text-sm text-zinc-200">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
              Agent summary
            </h3>
            <AgentModelChip tone="amber" prefix="Agent" />
          </div>
          <p className="mt-1 whitespace-pre-wrap leading-relaxed">
            {conflict.summary}
          </p>
        </section>
        <div className="flex flex-1 gap-0 overflow-hidden">
          <aside className="flex w-[40%] min-w-[280px] flex-col overflow-y-auto border-r border-zinc-800">
            <h3 className="sticky top-0 bg-zinc-950/90 px-4 pt-3 pb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">
              Proposals ({conflict.proposals.length})
            </h3>
            <ul className="flex flex-col gap-2 px-3 pb-4">
              {conflict.proposals.map((p) => {
                const active = p.id === selectedId;
                return (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(p.id)}
                      className={cn(
                        "w-full rounded-md border px-3 py-2 text-left text-sm transition-colors",
                        active
                          ? "border-cyan-500/60 bg-cyan-500/10 text-cyan-100"
                          : "border-zinc-800 bg-zinc-900/40 text-zinc-200 hover:border-zinc-700"
                      )}
                    >
                      <p className="font-medium">{p.title}</p>
                      <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">
                        {p.rationale}
                      </p>
                    </button>
                  </li>
                );
              })}
            </ul>
          </aside>
          <main className="flex flex-1 flex-col overflow-hidden">
            <h3 className="border-b border-zinc-800 px-4 py-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">
              Preview: {selected?.title ?? "—"}
            </h3>
            <pre className="flex-1 overflow-auto whitespace-pre-wrap break-words px-4 py-3 font-mono text-xs text-zinc-200">
              {selected?.content ?? ""}
            </pre>
          </main>
        </div>
        <footer className="flex items-center justify-between border-t border-zinc-800 px-5 py-3">
          <div className="text-[11px] text-zinc-500">
            {error ? <span className="text-red-300">{error}</span> : null}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded border border-zinc-700 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleApply}
              disabled={busy || !selected}
              className="rounded border border-cyan-500 bg-cyan-600 px-3 py-1 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-60"
            >
              {busy ? "Applying…" : "Apply merge"}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
