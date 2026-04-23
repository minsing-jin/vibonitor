"use client";

/**
 * `<KanbanCardDetailPanel>` — right-drawer detail view + editor.
 *
 * Gap #14 closed: title / body / labels / milestone / assignees / status
 * are now editable with a single "Save" button that flushes all dirty
 * fields through the host's `onSave` callback in one PATCH. Terminal
 * tab remains embedded for per-card vibecoding.
 */

import * as React from "react";
import { cn } from "../lib/cn.js";
import { TerminalPane } from "../terminal/TerminalPane.js";
import type { KanbanIssuePatch } from "./hooks.js";
import type { KanbanIssueView } from "./types.js";

export interface KanbanCardDetailPanelProps {
  issue: KanbanIssueView | null;
  onClose: () => void;
  open: boolean;
  /** Optional host hook — when provided, the panel renders editable fields. */
  onSave?: (issueId: string, patch: KanbanIssuePatch) => Promise<unknown>;
}

type Tab = "details" | "terminal";

interface DraftState {
  title: string;
  body: string;
  labels: string;
  milestone: string;
  assignees: string;
  status: string;
}

function draftFromIssue(issue: KanbanIssueView): DraftState {
  return {
    title: issue.title,
    body: issue.body,
    labels: issue.labels.join(", "),
    milestone: issue.milestone ?? "",
    assignees: issue.assignees.join(", "),
    status: issue.status,
  };
}

function splitCsv(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function buildPatch(issue: KanbanIssueView, draft: DraftState): KanbanIssuePatch {
  const patch: KanbanIssuePatch = {};
  if (draft.title !== issue.title) patch.title = draft.title;
  if (draft.body !== issue.body) patch.body = draft.body;
  if (draft.status !== issue.status) patch.status = draft.status;
  const nextLabels = splitCsv(draft.labels);
  if (nextLabels.join("|") !== issue.labels.join("|")) patch.labels = nextLabels;
  const nextMilestone = draft.milestone.trim();
  const currentMilestone = issue.milestone ?? "";
  if (nextMilestone !== currentMilestone) {
    patch.milestone = nextMilestone.length > 0 ? nextMilestone : null;
  }
  const nextAssignees = splitCsv(draft.assignees);
  if (nextAssignees.join("|") !== issue.assignees.join("|")) {
    patch.assignees = nextAssignees;
  }
  return patch;
}

export function KanbanCardDetailPanel({
  issue,
  open,
  onClose,
  onSave,
}: KanbanCardDetailPanelProps) {
  const [tab, setTab] = React.useState<Tab>("details");
  const [draft, setDraft] = React.useState<DraftState | null>(
    issue ? draftFromIssue(issue) : null
  );
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!issue) {
      setDraft(null);
      return;
    }
    setTab("details");
    setDraft(draftFromIssue(issue));
    setSaveError(null);
  }, [issue?.id, issue?.updated_at]);

  const patch = React.useMemo(() => {
    if (!issue || !draft) return {} as KanbanIssuePatch;
    return buildPatch(issue, draft);
  }, [issue, draft]);
  const dirty = Object.keys(patch).length > 0;

  const handleSave = React.useCallback(async () => {
    if (!issue || !onSave || !dirty) return;
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(issue.id, patch);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }, [issue, onSave, dirty, patch]);

  return (
    <aside
      aria-hidden={!open}
      data-testid="kanban-card-detail-panel"
      className={cn(
        "fixed right-0 top-0 z-30 h-full w-[520px] transform border-l border-zinc-800 bg-zinc-950/95 shadow-2xl transition-transform",
        open ? "translate-x-0" : "translate-x-full pointer-events-none"
      )}
    >
      {issue && draft ? (
        <div className="flex h-full flex-col">
          <header className="flex items-start justify-between gap-3 border-b border-zinc-800 p-4">
            <div className="min-w-0 flex-1">
              <p className="text-xs uppercase tracking-wide text-zinc-500">
                {issue.github_issue_number ? `Issue #${issue.github_issue_number}` : "Local issue"}
                {issue.github_state ? ` · ${issue.github_state}` : null}
              </p>
              {onSave ? (
                <input
                  data-testid="kanban-card-detail-title"
                  className="mt-1 w-full rounded bg-transparent text-lg font-semibold text-zinc-100 outline-none focus:bg-zinc-900/60 focus:px-2"
                  value={draft.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                />
              ) : (
                <h2 className="mt-1 text-lg font-semibold text-zinc-100">{issue.title}</h2>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              aria-label="Close card detail"
            >
              ×
            </button>
          </header>
          <nav className="flex gap-1 border-b border-zinc-800 px-4 pt-2 text-xs">
            <TabButton active={tab === "details"} onClick={() => setTab("details")}>
              Details
            </TabButton>
            <TabButton active={tab === "terminal"} onClick={() => setTab("terminal")}>
              Terminal
            </TabButton>
          </nav>
          {tab === "details" ? (
            <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4 text-sm text-zinc-200">
              {onSave ? (
                <EditableField label="Status">
                  <input
                    data-testid="kanban-card-detail-status"
                    className="w-full rounded border border-zinc-800 bg-zinc-900/50 px-2 py-1 text-sm text-cyan-300 outline-none focus:border-cyan-700"
                    value={draft.status}
                    onChange={(e) => setDraft({ ...draft, status: e.target.value })}
                  />
                </EditableField>
              ) : (
                <MetaRow label="Status" value={<span className="text-cyan-300">{issue.status}</span>} />
              )}
              {onSave ? (
                <EditableField label="Milestone">
                  <input
                    data-testid="kanban-card-detail-milestone"
                    className="w-full rounded border border-zinc-800 bg-zinc-900/50 px-2 py-1 text-sm outline-none focus:border-cyan-700"
                    placeholder="e.g. v1.0"
                    value={draft.milestone}
                    onChange={(e) => setDraft({ ...draft, milestone: e.target.value })}
                  />
                </EditableField>
              ) : issue.milestone ? (
                <MetaRow label="Milestone" value={issue.milestone} />
              ) : null}
              {onSave ? (
                <EditableField label="Assignees (comma-separated)">
                  <input
                    data-testid="kanban-card-detail-assignees"
                    className="w-full rounded border border-zinc-800 bg-zinc-900/50 px-2 py-1 text-sm outline-none focus:border-cyan-700"
                    placeholder="alice, bob"
                    value={draft.assignees}
                    onChange={(e) => setDraft({ ...draft, assignees: e.target.value })}
                  />
                </EditableField>
              ) : issue.assignees.length > 0 ? (
                <MetaRow
                  label="Assignees"
                  value={
                    <div className="flex flex-wrap gap-1">
                      {issue.assignees.map((a) => (
                        <span key={a} className="rounded bg-zinc-800 px-1.5 py-0.5 text-xs">
                          @{a}
                        </span>
                      ))}
                    </div>
                  }
                />
              ) : null}
              {onSave ? (
                <EditableField label="Labels (comma-separated)">
                  <input
                    data-testid="kanban-card-detail-labels"
                    className="w-full rounded border border-zinc-800 bg-zinc-900/50 px-2 py-1 text-sm outline-none focus:border-cyan-700"
                    placeholder="bug, priority:high"
                    value={draft.labels}
                    onChange={(e) => setDraft({ ...draft, labels: e.target.value })}
                  />
                </EditableField>
              ) : issue.labels.length > 0 ? (
                <MetaRow
                  label="Labels"
                  value={
                    <div className="flex flex-wrap gap-1">
                      {issue.labels.map((label) => (
                        <span
                          key={label}
                          className="rounded bg-zinc-800 px-1.5 py-0.5 text-xs text-zinc-200"
                        >
                          {label}
                        </span>
                      ))}
                    </div>
                  }
                />
              ) : null}
              {issue.pr_links.length > 0 ? (
                <MetaRow
                  label="PR links"
                  value={
                    <ul className="space-y-1">
                      {issue.pr_links.map((url) => (
                        <li key={url}>
                          <a
                            className="text-cyan-400 hover:underline"
                            href={url}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {url}
                          </a>
                        </li>
                      ))}
                    </ul>
                  }
                />
              ) : null}
              <MetaRow
                label="Comments"
                value={<span className="text-zinc-300">{issue.comments_count}</span>}
              />
              <section>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Body</h3>
                {onSave ? (
                  <textarea
                    data-testid="kanban-card-detail-body"
                    className="mt-2 h-48 w-full resize-y rounded-md border border-zinc-800 bg-zinc-900/50 p-3 text-sm leading-relaxed text-zinc-200 outline-none focus:border-cyan-700"
                    value={draft.body}
                    onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                  />
                ) : (
                  <pre className="mt-2 whitespace-pre-wrap break-words rounded-md border border-zinc-800 bg-zinc-900/50 p-3 text-sm leading-relaxed text-zinc-200">
                    {issue.body || "— empty —"}
                  </pre>
                )}
              </section>
              {onSave ? (
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    data-testid="kanban-card-detail-save"
                    onClick={handleSave}
                    disabled={!dirty || saving}
                    className={cn(
                      "rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                      dirty && !saving
                        ? "bg-cyan-600 text-zinc-50 hover:bg-cyan-500"
                        : "bg-zinc-800 text-zinc-500"
                    )}
                  >
                    {saving ? "Saving…" : dirty ? "Save" : "No changes"}
                  </button>
                  {saveError ? (
                    <span className="text-xs text-rose-400">{saveError}</span>
                  ) : null}
                </div>
              ) : null}
              <footer className="mt-auto text-[11px] text-zinc-600">
                Updated {new Date(issue.updated_at).toLocaleString()}
                {issue.synced_at ? ` · synced ${new Date(issue.synced_at).toLocaleString()}` : " · never synced"}
              </footer>
            </div>
          ) : (
            <div className="flex-1 overflow-hidden p-2">
              <TerminalPane
                scope={{ kind: "kanban_card", id: issue.id }}
                label={issue.title}
                className="h-full"
              />
            </div>
          )}
        </div>
      ) : (
        <div className="p-6 text-sm text-zinc-500">No card selected.</div>
      )}
    </aside>
  );
}

function MetaRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">{label}</div>
      <div className="mt-1">{value}</div>
    </div>
  );
}

function EditableField({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">{label}</div>
      <div className="mt-1">{children}</div>
    </div>
  );
}

function TabButton({
  children,
  active,
  onClick,
}: {
  children: React.ReactNode;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "rounded-t-md px-3 py-1",
        active
          ? "bg-zinc-900 text-zinc-100"
          : "text-zinc-400 hover:text-zinc-200"
      )}
    >
      {children}
    </button>
  );
}
