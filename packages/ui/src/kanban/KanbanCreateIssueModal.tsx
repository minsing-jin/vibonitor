"use client";

/**
 * `<KanbanCreateIssueModal>` — minimal create modal for a new issue.
 *
 * Fields: title (required), body (optional markdown), status (select).
 * The status list is supplied by the parent so column identity stays
 * centralized. On submit the host inserts the row into SQLite via
 * `/api/vibo/kanban/project/[id]/issue`, which also marks the entity
 * as `dirty_local` in `sync_state`.
 */

import * as React from "react";
import { cn } from "../lib/cn.js";

export interface KanbanCreateIssueModalProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (input: { title: string; body: string; status: string }) => Promise<void> | void;
  columns: Array<{ id: string; title: string }>;
  defaultStatus?: string;
}

export function KanbanCreateIssueModal(props: KanbanCreateIssueModalProps) {
  const { open, onClose, onSubmit, columns, defaultStatus } = props;
  const [title, setTitle] = React.useState("");
  const [body, setBody] = React.useState("");
  const [status, setStatus] = React.useState(defaultStatus ?? columns[0]?.id ?? "");
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (open) {
      setTitle("");
      setBody("");
      setStatus(defaultStatus ?? columns[0]?.id ?? "");
    }
  }, [open, defaultStatus, columns]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    try {
      await onSubmit({ title: title.trim(), body, status });
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        className="flex w-full max-w-lg flex-col gap-3 rounded-lg border border-zinc-800 bg-zinc-950 p-5 shadow-2xl"
      >
        <header>
          <h2 className="text-lg font-semibold text-zinc-100">New issue</h2>
          <p className="text-xs text-zinc-500">
            Stored locally in SQLite. Will push to GitHub on sync.
          </p>
        </header>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-zinc-400">Title</span>
          <input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-cyan-500"
            placeholder="What needs to happen?"
            required
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-zinc-400">Body (markdown)</span>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            className="min-h-[120px] rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-cyan-500"
            placeholder="Context, links, acceptance criteria…"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-zinc-400">Status</span>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-cyan-500"
          >
            {columns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        </label>
        <footer className="mt-2 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-zinc-800 px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-900"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || !title.trim()}
            className={cn(
              "rounded-md px-3 py-1.5 text-sm font-medium",
              "bg-cyan-600 text-white hover:bg-cyan-500",
              "disabled:cursor-not-allowed disabled:opacity-60"
            )}
          >
            {busy ? "Saving…" : "Create"}
          </button>
        </footer>
      </form>
    </div>
  );
}
