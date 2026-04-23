"use client";

/**
 * `<WorkspaceLandingClient>` — the project grid + pillar cards.
 *
 * Lives on the workspace landing route `/`. Pulls the tree projection
 * via `useTreeNodes()` and renders one card per project node with
 * quick-links to Kanban / Scope. When the tree is empty the workspace
 * sidebar shows the "New project" CTA; this grid mirrors that state
 * with an inline prompt so users can create their first project from
 * the main panel too.
 *
 * The pillar cards (Sidebar / Kanban / Terminals / Daily Note) are
 * preserved verbatim — the feature-parity smoke suite asserts their
 * headings and body copy on both web and desktop, so any drift here
 * breaks CI.
 */

import * as React from "react";
import Link from "next/link";
import {
  Button,
  NewProjectButton,
  useTreeNodes,
  type NewProjectInput,
  type SidebarNode,
} from "@vibonitor/ui";

const pillars = [
  {
    title: "Sidebar",
    body:
      "Notion-style collapsible hierarchy — folders, projects, daily notes, scoped to your workspace.",
  },
  {
    title: "Kanban",
    body:
      "Issue-based board with full GitHub sync (title, body, state, labels, milestone, assignee, PRs).",
  },
  {
    title: "Terminals",
    body:
      "Embedded sessions on every project node and kanban card. cwd, history, and scrollback survive restarts.",
  },
  {
    title: "Daily Note",
    body:
      "Auto-aggregated moves, logs, and GitHub activity with a 3-line AI briefing from your own model.",
  },
] as const;

export function WorkspaceLandingClient() {
  const { nodes, status, error, refresh } = useTreeNodes();

  const projects: SidebarNode[] = React.useMemo(
    () => nodes.filter((n) => n.kind === "project"),
    [nodes]
  );

  const handleCreateProject = React.useCallback(
    async (input: NewProjectInput) => {
      const payload: Record<string, unknown> = {
        parent_id: null,
        kind: "project",
        title: input.title,
      };
      if (input.owner && input.repo) {
        payload.github = { owner: input.owner, repo: input.repo };
      }
      const res = await fetch("/api/vibo/tree", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as
          | { message?: string }
          | null;
        throw new Error(body?.message ?? `create failed: ${res.status}`);
      }
      await refresh();
    },
    [refresh]
  );

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col gap-12 px-6 py-12 sm:px-10">
      <header className="space-y-4">
        <p className="text-sm uppercase tracking-[0.2em] text-sea">
          Vibonitor · apps/web
        </p>
        <h1 className="text-4xl font-semibold tracking-tight text-zinc-50 sm:text-5xl">
          Personal OS for vibecoding.
        </h1>
        <p className="max-w-2xl text-base text-zinc-400 sm:text-lg">
          One workspace for sidebar, kanban, embedded terminals, and daily
          notes — file-SSOT with GitHub Issues sync, on web and desktop.
          Scaffold online. Full features landing next.
        </p>
        <div
          className="flex flex-wrap items-center gap-3 pt-2"
          data-testid="ui-package-consumer"
        >
          <Link href="/daily-note">
            <Button size="lg">Open workspace</Button>
          </Link>
          <Link href="/daily-note">
            <Button variant="secondary">Today&rsquo;s daily note</Button>
          </Link>
          <Button variant="ghost" size="sm">
            Shared via @vibonitor/ui
          </Button>
        </div>
      </header>

      <section aria-label="Projects" className="space-y-3">
        <div className="flex items-baseline justify-between">
          <h2 className="text-xl font-semibold text-zinc-100">Projects</h2>
          <p className="text-[11px] uppercase tracking-[0.18em] text-zinc-500">
            {status === "loading" ? "Loading…" : `${projects.length} tracked`}
          </p>
        </div>
        {status === "error" ? (
          <p className="text-sm text-red-300">
            Could not load tree: {error ?? "unknown"}
          </p>
        ) : null}
        {projects.length === 0 && status === "ready" ? (
          <div
            className="rounded-xl border border-dashed border-zinc-800 bg-zinc-950/40 p-6"
            data-testid="landing-empty-state"
          >
            <p className="mb-2 text-sm text-zinc-400">
              No projects yet. Create one to unlock the kanban, scope, and
              daily-note flows for it.
            </p>
            <NewProjectButton onSubmit={handleCreateProject} />
          </div>
        ) : null}
        {projects.length > 0 ? (
          <div
            className="grid gap-3 sm:grid-cols-2"
            data-testid="landing-project-grid"
          >
            {projects.map((project) => (
              <article
                key={project.id}
                className="flex flex-col gap-2 rounded-xl border border-zinc-800 bg-zinc-950/40 p-4"
                data-testid="landing-project-card"
                data-project-id={project.id}
              >
                <header>
                  <p className="text-[11px] uppercase tracking-[0.18em] text-zinc-500">
                    Project
                  </p>
                  <h3 className="text-lg font-semibold text-zinc-100">
                    {project.title}
                  </h3>
                  <p className="truncate text-xs text-zinc-500" title={project.path}>
                    {project.path}
                  </p>
                </header>
                <nav
                  aria-label={`${project.title} quick links`}
                  className="mt-2 flex flex-wrap gap-2 text-xs"
                >
                  <Link
                    href={`/project/${project.id}/kanban`}
                    className="rounded border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-zinc-100 hover:bg-zinc-800"
                  >
                    Kanban
                  </Link>
                  <Link
                    href={`/project/${project.id}/scope`}
                    className="rounded border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-zinc-100 hover:bg-zinc-800"
                  >
                    Scope
                  </Link>
                </nav>
              </article>
            ))}
          </div>
        ) : null}
      </section>

      <section aria-label="Core pillars" className="grid gap-4 sm:grid-cols-2">
        {pillars.map((pillar) => (
          <article
            key={pillar.title}
            className="rounded-xl border border-zinc-800/80 bg-zinc-950/40 p-5 backdrop-blur"
          >
            <h2 className="text-lg font-semibold text-zinc-100">
              {pillar.title}
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-zinc-400">
              {pillar.body}
            </p>
          </article>
        ))}
      </section>

      <footer className="border-t border-zinc-900 pt-6 text-xs text-zinc-500">
        <p>
          Next.js 15 · React 19 · Tailwind 3 · App Router · TypeScript strict.
          apps/web now consumes @vibonitor/ui over the pnpm workspace.
        </p>
      </footer>
    </main>
  );
}
