"use client";

/**
 * `<WorkspaceHeader>` — route-aware chrome at the top of every
 * workspace page.
 *
 * Responsibilities:
 *   - Derive the active project id from the URL (`/project/[id]/...`)
 *     and surface its title via the tree projection so deep-linked
 *     sessions have a recognizable label even before the sidebar has
 *     finished hydrating.
 *   - Render Kanban / Scope quick-links for the active project — the
 *     sidebar also exposes them, but the header is a permanent anchor
 *     no matter how deep the user drills into a card or setting.
 *   - Toggle the bottom terminal dock via the shared
 *     `vibonitor:open-terminal-dock` custom event.
 *   - Mount the `<PullPushToolbar>` (moved from kanban-client.tsx per
 *     T3) so it works on both Kanban and Scope surfaces.
 *
 * Why client? We read `usePathname()` to find the active project id,
 * and the pull/push toolbar needs the browser to talk to the API. The
 * header is deliberately slim so it streams with the layout.
 */

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  AgentModelChip,
  PullPushToolbar,
  useTreeNodes,
} from "@vibonitor/ui";

function projectIdFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/project\/([^/]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

function surfaceFromPath(pathname: string): "kanban" | "scope" | "other" {
  if (/^\/project\/[^/]+\/kanban/.test(pathname)) return "kanban";
  if (/^\/project\/[^/]+\/scope/.test(pathname)) return "scope";
  return "other";
}

export function WorkspaceHeader() {
  const pathname = usePathname() ?? "/";
  const projectId = projectIdFromPath(pathname);
  const surface = surfaceFromPath(pathname);
  const { nodes } = useTreeNodes();

  const projectTitle = React.useMemo(() => {
    if (!projectId) return null;
    const hit = nodes.find((n) => n.id === projectId);
    return hit?.title ?? projectId;
  }, [nodes, projectId]);

  const toggleTerminals = React.useCallback(() => {
    window.dispatchEvent(new CustomEvent("vibonitor:open-terminal-dock"));
  }, []);

  return (
    <header
      className="flex items-center justify-between gap-4 border-b border-zinc-900 px-6 py-3"
      data-testid="workspace-header"
    >
      <div className="flex items-center gap-4">
        {projectTitle ? (
          <div>
            <p className="text-[11px] uppercase tracking-[0.18em] text-zinc-500">
              Project
            </p>
            <h1
              className="text-lg font-semibold text-zinc-100"
              data-testid="workspace-header-project-title"
            >
              {projectTitle}
            </h1>
          </div>
        ) : (
          <Link
            href="/"
            className="text-sm font-semibold text-zinc-100 hover:text-zinc-300"
          >
            Workspace
          </Link>
        )}
        {projectId ? (
          <nav
            aria-label="Project surfaces"
            className="flex items-center gap-1 text-xs"
            data-testid="workspace-header-surfaces"
          >
            <Link
              href={`/project/${projectId}/kanban`}
              className={
                "rounded px-2 py-1 " +
                (surface === "kanban"
                  ? "bg-cyan-900/40 text-cyan-100"
                  : "text-zinc-300 hover:bg-zinc-900")
              }
            >
              Kanban
            </Link>
            <Link
              href={`/project/${projectId}/scope`}
              className={
                "rounded px-2 py-1 " +
                (surface === "scope"
                  ? "bg-cyan-900/40 text-cyan-100"
                  : "text-zinc-300 hover:bg-zinc-900")
              }
            >
              Scope
            </Link>
          </nav>
        ) : null}
        {/* Today: one-click daily-note entry, always visible so the user
            can jump out of any project into today's note. `/daily-note`
            redirects to `/daily-note/<today>` server-side, so no client
            date math is required here. */}
        <Link
          href="/daily-note"
          className="rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800"
          data-testid="workspace-header-today-link"
        >
          Today
        </Link>
      </div>
      <div className="flex items-center gap-2">
        {projectId ? <PullPushToolbar projectId={projectId} /> : null}
        <button
          type="button"
          onClick={toggleTerminals}
          className="rounded border border-zinc-800 bg-zinc-900 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
          data-testid="workspace-header-terminal-toggle"
        >
          Terminals
        </button>
        <AgentModelChip
          tone="muted"
          data-testid="workspace-header-agent-model-chip"
        />
      </div>
    </header>
  );
}
