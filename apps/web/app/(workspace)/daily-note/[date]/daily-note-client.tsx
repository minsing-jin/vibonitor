"use client";

/**
 * `<DailyNotePageClient>` — orchestrates the three API calls behind
 * the daily-note page:
 *   1. GET  /api/vibo/daily-note/aggregate   (kanban, terminal, github)
 *   2. POST /api/vibo/agent/briefing         (3-line summary)
 *   3. POST /api/vibo/daily-note/save        (persist markdown)
 *
 * The editor body is stored only in local state for the MVP — the
 * `Save` button writes it to `.vibomonitor/today.md` via the save
 * route. A future iteration can debounce auto-save.
 */

import * as React from "react";
import { useSearchParams } from "next/navigation";
import {
  DailyNoteAggregates,
  DailyNoteEditor,
  type DailyNoteSections,
} from "@vibonitor/ui";

type BriefingStatus = "idle" | "loading" | "ready" | "error";

interface ProjectDayBriefingInput {
  todayText: string;
  commits: string[];
  prTitles: string[];
  currentFocus: string;
  milestonesSummary: string;
}

interface ManifestContext {
  currentFocus: string;
  milestonesSummary: string;
}

const EMPTY_MANIFEST_CONTEXT: ManifestContext = {
  currentFocus: "",
  milestonesSummary: "",
};

interface ManifestMilestone {
  title?: unknown;
  status?: unknown;
}

function summarizeMilestones(raw: unknown): string {
  if (!Array.isArray(raw)) return "";
  const parts: string[] = [];
  for (const entry of raw.slice(0, 3)) {
    if (!entry || typeof entry !== "object") continue;
    const m = entry as ManifestMilestone;
    const title = typeof m.title === "string" ? m.title.trim() : "";
    if (!title) continue;
    const status = typeof m.status === "string" ? m.status.trim() : "";
    parts.push(status ? `${title} (${status})` : title);
  }
  return parts.join(", ");
}

function buildProjectDayInput(
  sections: DailyNoteSections,
  manifest: ManifestContext
): ProjectDayBriefingInput {
  // Kanban moves + terminal activity become the "todayText" payload so
  // the summarizer sees a single human-readable block for the day —
  // this matches the shape `summarizeProjectDay` expects in
  // `@vibonitor/core/summarize` (the evolved `utils/summarize.ts`).
  const kanbanLines = sections.kanbanMoves
    .slice(0, 10)
    .map((m) => `- ${m.title} → ${m.toStatus}`);
  const terminalLines = sections.terminalActivity
    .slice(0, 5)
    .map(
      (t) =>
        `- ${t.title} (${t.cwd}) — last cmds: ${t.recentCommands.slice(-3).join(" | ") || "(none)"}`
    );

  const todayText = [
    `Kanban moves today:\n${kanbanLines.join("\n") || "없음"}`,
    `Terminal activity:\n${terminalLines.join("\n") || "없음"}`,
  ].join("\n\n");

  const commits =
    sections.githubActivity?.commits
      .slice(0, 12)
      .map((c) => `${c.sha.slice(0, 7)} ${c.message}`) ?? [];
  const prTitles =
    sections.githubActivity?.mergedPullRequests
      .slice(0, 12)
      .map((p) => `#${p.number} ${p.title}`) ?? [];

  return {
    todayText,
    commits,
    prTitles,
    currentFocus: manifest.currentFocus,
    milestonesSummary: manifest.milestonesSummary,
  };
}

export function DailyNotePageClient({ date }: { date: string }) {
  const params = useSearchParams();
  const projectId = params.get("projectId") ?? undefined;

  const [markdown, setMarkdown] = React.useState("# Today\n\n");
  const [sections, setSections] = React.useState<DailyNoteSections | null>(null);
  const [sectionsStatus, setSectionsStatus] = React.useState<BriefingStatus>("idle");
  const [sectionsError, setSectionsError] = React.useState<string | null>(null);
  const [briefing, setBriefing] = React.useState<string[] | null>(null);
  const [briefingStatus, setBriefingStatus] = React.useState<BriefingStatus>("idle");
  const [briefingError, setBriefingError] = React.useState<string | null>(null);
  const [manifestContext, setManifestContext] =
    React.useState<ManifestContext>(EMPTY_MANIFEST_CONTEXT);
  const [saveStatus, setSaveStatus] = React.useState<string | null>(null);

  // Fetch aggregates on mount + whenever the date/projectId changes.
  React.useEffect(() => {
    const ctrl = new AbortController();
    setSectionsStatus("loading");
    setSectionsError(null);
    const params = new URLSearchParams({ date });
    if (projectId) params.set("projectId", projectId);
    fetch(`/api/vibo/daily-note/aggregate?${params.toString()}`, { signal: ctrl.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`aggregate ${res.status}`);
        const body = (await res.json()) as { ok: boolean; sections?: DailyNoteSections; message?: string };
        if (!body.ok || !body.sections) throw new Error(body.message ?? "aggregate failed");
        setSections(body.sections);
        setSectionsStatus("ready");
      })
      .catch((err: unknown) => {
        if ((err as { name?: string }).name === "AbortError") return;
        setSectionsError(err instanceof Error ? err.message : String(err));
        setSectionsStatus("error");
      });
    return () => ctrl.abort();
  }, [date, projectId]);

  // Fetch the project's manifest so the briefing call carries
  // currentFocus + a milestones summary. The manifest route lives at
  // `/api/vibo/project/[id]/manifest` and returns an empty-shape
  // default on 404, so every non-5xx response can be safely parsed.
  // On ANY failure we fall back to empty strings — the daily-note page
  // must not crash when the manifest is absent or malformed.
  React.useEffect(() => {
    if (!projectId) {
      setManifestContext(EMPTY_MANIFEST_CONTEXT);
      return;
    }
    const ctrl = new AbortController();
    fetch(`/api/vibo/project/${encodeURIComponent(projectId)}/manifest`, {
      signal: ctrl.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`manifest ${res.status}`);
        const body = (await res.json()) as {
          ok?: boolean;
          manifest?: { currentFocus?: unknown; milestones?: unknown };
        };
        if (!body.ok || !body.manifest) {
          setManifestContext(EMPTY_MANIFEST_CONTEXT);
          return;
        }
        const focus =
          typeof body.manifest.currentFocus === "string"
            ? body.manifest.currentFocus.trim()
            : "";
        setManifestContext({
          currentFocus: focus,
          milestonesSummary: summarizeMilestones(body.manifest.milestones),
        });
      })
      .catch((err: unknown) => {
        if ((err as { name?: string }).name === "AbortError") return;
        setManifestContext(EMPTY_MANIFEST_CONTEXT);
      });
    return () => ctrl.abort();
  }, [projectId]);

  // Fetch briefing once aggregates arrive.
  React.useEffect(() => {
    if (!sections) return;
    const ctrl = new AbortController();
    setBriefingStatus("loading");
    setBriefingError(null);
    fetch("/api/vibo/agent/briefing", {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: ctrl.signal,
      body: JSON.stringify({
        variant: "project-day",
        callSite: "daily-note.page",
        input: buildProjectDayInput(sections, manifestContext),
      }),
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`briefing ${res.status}`);
        const body = (await res.json()) as { ok: boolean; lines?: string[]; message?: string };
        if (!body.ok || !body.lines) throw new Error(body.message ?? "briefing failed");
        setBriefing(body.lines);
        setBriefingStatus("ready");
      })
      .catch((err: unknown) => {
        if ((err as { name?: string }).name === "AbortError") return;
        setBriefingError(err instanceof Error ? err.message : String(err));
        setBriefingStatus("error");
      });
    return () => ctrl.abort();
  }, [sections, manifestContext]);

  const handleSave = async (value: string) => {
    setSaveStatus("Saving…");
    try {
      const res = await fetch("/api/vibo/daily-note/save", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ date, markdown: value }),
      });
      const body = (await res.json()) as { ok: boolean; mode?: string; message?: string };
      if (!body.ok) throw new Error(body.message ?? "save failed");
      setSaveStatus(body.mode === "dry-run" ? "Saved (dry-run)" : "Saved");
      window.setTimeout(() => setSaveStatus(null), 2500);
    } catch (err) {
      setSaveStatus(err instanceof Error ? err.message : String(err));
    }
  };

  const emptySections: DailyNoteSections = {
    date,
    kanbanMoves: [],
    terminalActivity: [],
    githubActivity: null,
  };

  return (
    <div className="flex h-screen flex-col">
      <header className="flex items-center justify-between border-b border-zinc-800 px-6 py-3">
        <div>
          <p className="text-[11px] uppercase tracking-[0.18em] text-zinc-500">Daily note</p>
          <h1 className="text-lg font-semibold text-zinc-100">{date}</h1>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-zinc-500">
          {saveStatus ? <span>{saveStatus}</span> : null}
          {sectionsStatus === "loading" ? <span>Loading aggregates…</span> : null}
          {sectionsStatus === "error" ? (
            <span className="text-red-300">Aggregates: {sectionsError}</span>
          ) : null}
        </div>
      </header>
      <div className="grid flex-1 grid-cols-1 gap-6 overflow-auto p-6 lg:grid-cols-[1fr_1fr]">
        <section className="flex flex-col gap-4">
          <DailyNoteAggregates
            sections={sections ?? emptySections}
            briefingLines={briefing}
            briefingStatus={briefingStatus}
            briefingError={briefingError}
          />
        </section>
        <section className="flex flex-col">
          <DailyNoteEditor
            value={markdown}
            onChange={setMarkdown}
            onSave={handleSave}
            className="h-full"
            placeholder={`# ${date}\n\n- What did I do?\n- What's blocking me?\n- What's next?`}
          />
        </section>
      </div>
    </div>
  );
}
