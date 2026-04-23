"use client";

/**
 * `<ScopeView>` — project scope + roadmap surface.
 *
 * The view is driven entirely by an in-memory `ScopeManifest` object.
 * Every field edit optimistically updates the local state and a Save
 * button flushes the full manifest to the host via `onSave()`. The
 * host is responsible for persisting to `.vibomonitor/manifest.yml`
 * (see `PUT /api/vibo/project/[id]/manifest`).
 *
 * Sections:
 *   - NorthStar card (single-line)
 *   - Principles list (editable bullets — add / remove / reorder)
 *   - CurrentFocus (single-line)
 *   - SuccessMetric (single-line)
 *   - Milestones (see `<MilestoneList>`)
 *
 * This view is explicitly NOT synced to GitHub; only the manifest
 * file is the source of truth (seed gap A).
 */

import * as React from "react";
import { cn } from "../lib/cn.js";
import { MilestoneList } from "./MilestoneList.js";
import {
  EMPTY_SCOPE_MANIFEST,
  type MilestoneStatus,
  type ScopeManifest,
  type ScopeMilestone,
  type ScopeSaveHandler,
} from "./types.js";

export interface ScopeViewProps {
  manifest: ScopeManifest | null;
  onSave: ScopeSaveHandler;
  /** Loading indicator surfaced in the header. */
  loading?: boolean;
  /** Error message surfaced in the header; null to hide. */
  error?: string | null;
  /** Badge/title shown at the top of the view (e.g. project name). */
  projectLabel?: string;
  className?: string;
}

function makeMilestoneId(): string {
  // Avoid a crypto dep — `randomUUID` is available in Node 19+ and all
  // modern browsers. Falls back to a timestamp-based id on ancient
  // runtimes so `<ScopeView>` never throws during first render.
  const g = globalThis as unknown as { crypto?: { randomUUID?: () => string } };
  if (g.crypto?.randomUUID) return g.crypto.randomUUID().slice(0, 8);
  return `m_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
}

export function ScopeView(props: ScopeViewProps) {
  const { manifest, onSave, loading, error, projectLabel, className } = props;
  const [draft, setDraft] = React.useState<ScopeManifest>(manifest ?? EMPTY_SCOPE_MANIFEST);
  const [dirty, setDirty] = React.useState(false);
  const [saveStatus, setSaveStatus] = React.useState<string | null>(null);

  // Reset local state whenever the upstream manifest reference changes.
  // We intentionally compare by reference so successful saves round-
  // tripping the identical object don't clobber inline edits.
  React.useEffect(() => {
    if (manifest) {
      setDraft(manifest);
      setDirty(false);
    }
  }, [manifest]);

  const update = React.useCallback((patch: Partial<ScopeManifest>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setDirty(true);
  }, []);

  const updatePrinciples = React.useCallback((next: string[]) => {
    setDraft((prev) => ({ ...prev, principles: next }));
    setDirty(true);
  }, []);

  const updateMilestones = React.useCallback((next: ScopeMilestone[]) => {
    setDraft((prev) => ({ ...prev, milestones: next }));
    setDirty(true);
  }, []);

  const handleSave = async () => {
    setSaveStatus("Saving…");
    try {
      await onSave(draft);
      setSaveStatus("Saved");
      setDirty(false);
      window.setTimeout(() => setSaveStatus(null), 2500);
    } catch (err) {
      setSaveStatus(err instanceof Error ? err.message : String(err));
    }
  };

  const handleMilestoneReorder = (nextOrderIds: string[]) => {
    const byId = new Map(draft.milestones.map((m) => [m.id, m]));
    const reordered = nextOrderIds
      .map((id) => byId.get(id))
      .filter((m): m is ScopeMilestone => m != null);
    updateMilestones(reordered);
  };

  const handleMilestoneStatus = (id: string, nextStatus: MilestoneStatus) => {
    updateMilestones(
      draft.milestones.map((m) => (m.id === id ? { ...m, status: nextStatus } : m))
    );
  };

  const handleMilestoneTitle = (id: string, nextTitle: string) => {
    updateMilestones(
      draft.milestones.map((m) => (m.id === id ? { ...m, title: nextTitle } : m))
    );
  };

  const handleMilestoneDue = (id: string, nextDue: string) => {
    updateMilestones(
      draft.milestones.map((m) =>
        m.id === id ? { ...m, due: nextDue.length > 0 ? nextDue : undefined } : m
      )
    );
  };

  const handleMilestoneNotes = (id: string, nextNotes: string) => {
    updateMilestones(
      draft.milestones.map((m) =>
        m.id === id ? { ...m, notes: nextNotes.length > 0 ? nextNotes : undefined } : m
      )
    );
  };

  const handleMilestoneDelete = (id: string) => {
    updateMilestones(draft.milestones.filter((m) => m.id !== id));
  };

  const handleMilestoneAdd = () => {
    const fresh: ScopeMilestone = {
      id: makeMilestoneId(),
      title: "New milestone",
      status: "todo",
    };
    updateMilestones([...draft.milestones, fresh]);
  };

  return (
    <div
      className={cn("flex flex-col gap-4 p-6", className)}
      data-testid="scope-view"
    >
      <header className="flex items-center justify-between border-b border-zinc-800 pb-3">
        <div>
          <p className="text-[11px] uppercase tracking-[0.18em] text-zinc-500">
            Scope / Roadmap
          </p>
          <h1 className="text-lg font-semibold text-zinc-100">
            {projectLabel ?? "Project scope"}
          </h1>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-zinc-500">
          {loading ? <span>Loading…</span> : null}
          {error ? <span className="text-red-300">Error: {error}</span> : null}
          {saveStatus ? <span>{saveStatus}</span> : null}
          <button
            type="button"
            onClick={handleSave}
            disabled={!dirty}
            className="rounded bg-cyan-600 px-3 py-1 text-xs font-medium text-white hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Save
          </button>
        </div>
      </header>

      <SectionCard label="North Star" hint="Single-line vision statement">
        <input
          value={draft.northStar}
          onChange={(e) => update({ northStar: e.currentTarget.value })}
          placeholder="Why does this project exist?"
          className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none placeholder:text-zinc-600"
          data-testid="scope-north-star"
        />
      </SectionCard>

      <SectionCard label="Principles" hint="3–7 constraints that shape decisions">
        <PrincipleEditor value={draft.principles} onChange={updatePrinciples} />
      </SectionCard>

      <SectionCard label="Current focus" hint="What are we working on right now?">
        <input
          value={draft.currentFocus}
          onChange={(e) => update({ currentFocus: e.currentTarget.value })}
          placeholder="Ship the kanban pillar end-to-end"
          className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none placeholder:text-zinc-600"
          data-testid="scope-current-focus"
        />
      </SectionCard>

      <SectionCard label="Success metric" hint="How do we know we succeeded?">
        <input
          value={draft.successMetric}
          onChange={(e) => update({ successMetric: e.currentTarget.value })}
          placeholder="e.g. 10 contextual switches per hour"
          className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none placeholder:text-zinc-600"
          data-testid="scope-success-metric"
        />
      </SectionCard>

      <SectionCard
        label="Roadmap milestones"
        hint="Ordered list — drag to reorder, click status to cycle"
      >
        <MilestoneList
          milestones={draft.milestones}
          onReorder={handleMilestoneReorder}
          onStatusChange={handleMilestoneStatus}
          onTitleChange={handleMilestoneTitle}
          onDueChange={handleMilestoneDue}
          onNotesChange={handleMilestoneNotes}
          onDelete={handleMilestoneDelete}
          onAdd={handleMilestoneAdd}
        />
      </SectionCard>
    </div>
  );
}

function SectionCard(props: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  const { label, hint, children } = props;
  return (
    <section className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-4">
      <div className="mb-3 flex items-baseline justify-between">
        <h2 className="text-sm font-semibold text-zinc-200">{label}</h2>
        {hint ? <span className="text-[11px] text-zinc-500">{hint}</span> : null}
      </div>
      {children}
    </section>
  );
}

function PrincipleEditor(props: {
  value: string[];
  onChange: (next: string[]) => void;
}) {
  const { value, onChange } = props;
  const handleUpdate = (index: number, next: string) => {
    const updated = [...value];
    updated[index] = next;
    onChange(updated);
  };
  const handleRemove = (index: number) => {
    const updated = value.filter((_, i) => i !== index);
    onChange(updated);
  };
  return (
    <div className="flex flex-col gap-2" data-testid="principle-editor">
      {value.map((principle, index) => (
        <div key={index} className="flex items-center gap-2">
          <span className="text-zinc-500">•</span>
          <input
            defaultValue={principle}
            onBlur={(e) => {
              const v = e.currentTarget.value;
              if (v !== principle) handleUpdate(index, v);
            }}
            placeholder="e.g. readability over raw terminals"
            className="flex-1 rounded border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-sm text-zinc-100 outline-none placeholder:text-zinc-600"
          />
          <button
            type="button"
            onClick={() => handleRemove(index)}
            className="rounded px-2 text-[11px] text-zinc-500 hover:text-red-300"
            aria-label="Remove principle"
          >
            ✕
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => onChange([...value, ""])}
        className="self-start rounded-md border border-dashed border-zinc-700 px-3 py-1.5 text-xs text-zinc-400 hover:border-zinc-600 hover:text-zinc-200"
      >
        + Add principle
      </button>
    </div>
  );
}
