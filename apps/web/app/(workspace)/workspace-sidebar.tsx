"use client";

/**
 * `<WorkspaceSidebar>` — client wrapper around the shared
 * `<SidebarTree>` primitive.
 *
 * Owns:
 *   - the `useTreeNodes()` data hook
 *   - routing on activation (project → kanban, daily_note → daily page)
 *   - the toast fallback when a user tries to reorder a file node on
 *     the web host (desktop gets a real FS rename via IPC instead).
 *   - a per-project-node mini nav that surfaces Kanban + Scope so
 *     users can jump between the two surfaces without losing context
 *     (seed-supplement.md gap F — "context-switch cost reduction").
 *   - a right-click context menu on project nodes that opens a
 *     terminal scoped to the project and dispatches a custom event so
 *     the bottom terminal dock can auto-open.
 */

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  SidebarTree,
  useTreeNodes,
  resolveTerminalAdapter,
  type NewProjectInput,
  type SidebarNode,
} from "@vibonitor/ui";

interface CtxMenuState {
  node: SidebarNode;
  x: number;
  y: number;
}

export function WorkspaceSidebar() {
  const router = useRouter();
  const [toast, setToast] = React.useState<string | null>(null);
  const [selected, setSelected] = React.useState<SidebarNode | null>(null);
  const [ctxMenu, setCtxMenu] = React.useState<CtxMenuState | null>(null);
  const { nodes, status, error, commitMove, refresh } = useTreeNodes({
    onUnsupportedFileMove: (node) => {
      setToast(`File moves are not available on the web. Use the desktop app to move "${node.title}".`);
      window.setTimeout(() => setToast(null), 4000);
    },
  });

  const handleCreateProject = React.useCallback(
    async (input: NewProjectInput) => {
      const payload: {
        parent_id: string | null;
        kind: "project";
        title: string;
        github?: { owner: string; repo: string };
      } = {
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

  const handleActivate = (node: SidebarNode) => {
    setSelected(node);
    if (node.kind === "project") {
      router.push(`/project/${node.id}/kanban`);
    } else if (node.kind === "daily_note") {
      // Node titles for daily notes follow `YYYY-MM-DD` by convention;
      // fall back to today if the title fails to parse.
      const iso = /^\d{4}-\d{2}-\d{2}$/.test(node.title)
        ? node.title
        : new Date().toISOString().slice(0, 10);
      router.push(`/daily-note/${iso}`);
    }
  };

  const handleContextMenu = (
    node: SidebarNode,
    event: React.MouseEvent<HTMLElement>
  ) => {
    if (node.kind !== "project") {
      // Non-project nodes have no terminal affordance yet; allow the
      // native browser menu for those to avoid hijacking the default.
      return;
    }
    setCtxMenu({ node, x: event.clientX, y: event.clientY });
  };

  const dismissCtxMenu = React.useCallback(() => setCtxMenu(null), []);

  React.useEffect(() => {
    if (!ctxMenu) return;
    const onDoc = () => dismissCtxMenu();
    window.addEventListener("click", onDoc);
    window.addEventListener("keydown", onDoc);
    return () => {
      window.removeEventListener("click", onDoc);
      window.removeEventListener("keydown", onDoc);
    };
  }, [ctxMenu, dismissCtxMenu]);

  const handleOpenTerminal = async (node: SidebarNode) => {
    dismissCtxMenu();
    try {
      const adapter = resolveTerminalAdapter();
      await adapter.create({ scope: { kind: "project", id: node.id } });
      // Broadcast a custom event so the dock auto-opens. The dock is a
      // thin presentational component that listens for this.
      window.dispatchEvent(
        new CustomEvent("vibonitor:open-terminal-dock", {
          detail: { scope: { kind: "project", id: node.id } },
        })
      );
    } catch (err) {
      setToast(
        `Could not open terminal: ${err instanceof Error ? err.message : String(err)}`
      );
      window.setTimeout(() => setToast(null), 4000);
    }
  };

  return (
    <div className="flex h-[calc(100vh-3rem)] flex-col">
      <SidebarTree
        nodes={nodes}
        onActivate={handleActivate}
        onMove={commitMove}
        onContextMenu={handleContextMenu}
        onCreateProject={handleCreateProject}
      />
      {status === "loading" ? (
        <div className="px-4 py-2 text-[11px] text-zinc-500">Loading tree…</div>
      ) : null}
      {status === "error" ? (
        <div className="px-4 py-2 text-[11px] text-red-300">Tree error: {error ?? "unknown"}</div>
      ) : null}
      {selected && selected.kind === "project" ? (
        <nav
          aria-label="Project navigation"
          className="mx-2 mb-2 flex flex-col gap-1 rounded border border-zinc-800 bg-zinc-950/70 p-2 text-[11px]"
          data-testid="project-nav"
        >
          <p className="uppercase tracking-[0.18em] text-zinc-500">{selected.title}</p>
          <button
            type="button"
            onClick={() => router.push(`/project/${selected.id}/kanban`)}
            className="rounded px-2 py-1 text-left text-zinc-300 hover:bg-zinc-900"
          >
            Kanban
          </button>
          <button
            type="button"
            onClick={() => router.push(`/project/${selected.id}/scope`)}
            className="rounded px-2 py-1 text-left text-zinc-300 hover:bg-zinc-900"
            data-testid="project-nav-scope"
          >
            Scope / Roadmap
          </button>
          <button
            type="button"
            onClick={() => void handleOpenTerminal(selected)}
            className="rounded px-2 py-1 text-left text-zinc-300 hover:bg-zinc-900"
            data-testid="project-nav-terminal"
          >
            Open terminal
          </button>
        </nav>
      ) : null}
      {toast ? (
        <div
          role="status"
          className="m-2 rounded border border-amber-800/50 bg-amber-950/60 p-2 text-[11px] text-amber-100"
        >
          {toast}
        </div>
      ) : null}
      {ctxMenu ? (
        <div
          role="menu"
          style={{
            position: "fixed",
            top: ctxMenu.y,
            left: ctxMenu.x,
            zIndex: 50,
          }}
          className="min-w-[180px] rounded-md border border-zinc-700 bg-zinc-900 p-1 text-xs text-zinc-200 shadow-lg"
          data-testid="sidebar-context-menu"
        >
          <button
            type="button"
            onClick={() => void handleOpenTerminal(ctxMenu.node)}
            className="block w-full rounded px-2 py-1 text-left hover:bg-zinc-800"
          >
            Open terminal
          </button>
          <button
            type="button"
            onClick={() => {
              dismissCtxMenu();
              router.push(`/project/${ctxMenu.node.id}/kanban`);
            }}
            className="block w-full rounded px-2 py-1 text-left hover:bg-zinc-800"
          >
            Open kanban
          </button>
        </div>
      ) : null}
    </div>
  );
}
