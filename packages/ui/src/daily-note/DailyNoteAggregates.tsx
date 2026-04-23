"use client";

/**
 * `<DailyNoteAggregates>` — readonly sections shown below the editor.
 *
 * Each section is pre-aggregated by the server (SQLite + GitHub API)
 * and passed in as props, so this component has zero server calls of
 * its own. The AI briefing at the top is driven by the `briefingLines`
 * prop (see `/api/vibo/agent/briefing`).
 */

import * as React from "react";
import { cn } from "../lib/cn.js";
import { AgentModelChip } from "../components/agent-model-chip.js";
import type { DailyNoteSections } from "./types.js";

export interface DailyNoteAggregatesProps {
  sections: DailyNoteSections;
  briefingLines?: string[] | null;
  briefingStatus?: "idle" | "loading" | "ready" | "error";
  briefingError?: string | null;
  className?: string;
}

export function DailyNoteAggregates(props: DailyNoteAggregatesProps) {
  const { sections, briefingLines, briefingStatus, briefingError, className } = props;
  return (
    <div className={cn("flex flex-col gap-6", className)} data-testid="daily-note-aggregates">
      <section
        aria-label="AI briefing"
        className="rounded-lg border border-cyan-900/40 bg-cyan-950/20 p-4"
        data-testid="daily-note-briefing"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-cyan-200">Briefing</h2>
          <AgentModelChip tone="cyan" prefix="Agent" />
        </div>
        {briefingStatus === "loading" ? (
          <p className="mt-2 text-xs text-zinc-400">Generating briefing…</p>
        ) : briefingStatus === "error" ? (
          <p className="mt-2 text-xs text-red-300">Briefing failed: {briefingError ?? "unknown"}</p>
        ) : briefingLines && briefingLines.length > 0 ? (
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-zinc-100">
            {briefingLines.slice(0, 3).map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ol>
        ) : (
          <p className="mt-2 text-xs text-zinc-500">No briefing yet.</p>
        )}
      </section>

      <Section title="Today's kanban moves" count={sections.kanbanMoves.length}>
        {sections.kanbanMoves.length === 0 ? (
          <Empty>No cards moved today.</Empty>
        ) : (
          <ul className="space-y-2">
            {sections.kanbanMoves.map((m) => (
              <li key={`${m.issueId}:${m.at}`} className="flex items-center justify-between gap-3 text-sm">
                <span className="truncate text-zinc-200">{m.title}</span>
                <span className="shrink-0 text-xs text-zinc-500">
                  {m.fromStatus} → <span className="text-cyan-300">{m.toStatus}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Today's terminal activity" count={sections.terminalActivity.length}>
        {sections.terminalActivity.length === 0 ? (
          <Empty>No terminal sessions touched today.</Empty>
        ) : (
          <ul className="space-y-3">
            {sections.terminalActivity.map((t) => (
              <li key={t.sessionId} className="rounded border border-zinc-800 bg-zinc-900/40 p-3">
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="font-medium text-zinc-200">{t.title}</span>
                  <span className="shrink-0 text-xs text-zinc-500">
                    {new Date(t.lastActiveAt).toLocaleTimeString()}
                  </span>
                </div>
                <div className="mt-1 truncate text-[11px] text-zinc-500">{t.cwd}</div>
                {t.recentCommands.length > 0 ? (
                  <pre className="mt-2 max-h-32 overflow-auto rounded bg-zinc-950 p-2 text-[11px] leading-snug text-zinc-300">
                    {t.recentCommands.slice(-6).join("\n")}
                  </pre>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section
        title="Today's GitHub activity"
        count={
          (sections.githubActivity?.commits.length ?? 0) +
          (sections.githubActivity?.mergedPullRequests.length ?? 0)
        }
      >
        {!sections.githubActivity ? (
          <Empty>No GitHub integration for this project.</Empty>
        ) : (
          <div className="space-y-3 text-sm">
            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                Commits ({sections.githubActivity.commits.length})
              </h4>
              {sections.githubActivity.commits.length === 0 ? (
                <Empty>No commits today.</Empty>
              ) : (
                <ul className="mt-1 space-y-1">
                  {sections.githubActivity.commits.slice(0, 10).map((c) => (
                    <li key={c.sha} className="truncate">
                      <a href={c.url} target="_blank" rel="noreferrer" className="text-cyan-400 hover:underline">
                        {c.sha.slice(0, 7)}
                      </a>{" "}
                      <span className="text-zinc-300">{c.message}</span>
                      <span className="text-zinc-600"> — {c.author}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                Merged PRs ({sections.githubActivity.mergedPullRequests.length})
              </h4>
              {sections.githubActivity.mergedPullRequests.length === 0 ? (
                <Empty>No PRs merged today.</Empty>
              ) : (
                <ul className="mt-1 space-y-1">
                  {sections.githubActivity.mergedPullRequests.map((p) => (
                    <li key={p.number} className="truncate">
                      <a href={p.url} target="_blank" rel="noreferrer" className="text-cyan-400 hover:underline">
                        #{p.number}
                      </a>{" "}
                      <span className="text-zinc-300">{p.title}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </Section>
    </div>
  );
}

function Section({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-4" aria-label={title}>
      <div className="flex items-baseline justify-between">
        <h3 className="text-sm font-semibold text-zinc-100">{title}</h3>
        {typeof count === "number" ? (
          <span className="text-xs text-zinc-500">{count}</span>
        ) : null}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="text-xs text-zinc-500">{children}</p>;
}
