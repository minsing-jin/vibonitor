"use client";

/**
 * `<TerminalDock>` — the bottom-docked terminal pane shared across the
 * workspace layout. Open/close toggle lives in a header button; when
 * opened, renders `<TerminalPane>` scoped to the currently-focused
 * project or kanban card.
 *
 * Scope resolution has two inputs:
 *   1. The URL — e.g. `/project/<id>/kanban` implies a `project` scope.
 *   2. A `vibonitor:open-terminal-dock` CustomEvent dispatched by the
 *      sidebar's "Open terminal" context menu. Listening to it lets
 *      the dock auto-open at an explicitly-chosen scope even when the
 *      user is on a route that does not encode a project id.
 */

import * as React from "react";
import { usePathname } from "next/navigation";
import { TerminalPane, type TerminalScope } from "@vibonitor/ui";

function scopeFromPath(pathname: string): TerminalScope {
  // /project/<id>/kanban  → project scope
  // /project/<id>/kanban/card/<cid> → kanban_card scope (future)
  const projectMatch = pathname.match(/^\/project\/([^/]+)/);
  if (projectMatch) {
    const cardMatch = pathname.match(/\/card\/([^/]+)/);
    if (cardMatch) {
      return { kind: "kanban_card", id: cardMatch[1] };
    }
    return { kind: "project", id: projectMatch[1] };
  }
  return { kind: "project", id: "__default__" };
}

export function TerminalDock() {
  const pathname = usePathname() ?? "/";
  const urlScope = React.useMemo(() => scopeFromPath(pathname), [pathname]);
  const [open, setOpen] = React.useState(false);
  const [overrideScope, setOverrideScope] =
    React.useState<TerminalScope | null>(null);

  // Reset override whenever the URL scope changes — the user navigated.
  React.useEffect(() => {
    setOverrideScope(null);
  }, [urlScope.kind, urlScope.id]);

  React.useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ scope?: TerminalScope }>).detail;
      if (detail?.scope) {
        setOverrideScope(detail.scope);
        setOpen(true);
      } else {
        setOpen(true);
      }
    };
    window.addEventListener("vibonitor:open-terminal-dock", handler);
    return () =>
      window.removeEventListener("vibonitor:open-terminal-dock", handler);
  }, []);

  const scope = overrideScope ?? urlScope;

  // Sentinel ids (e.g. "__default__" when the URL carries no project
  // segment) cannot back a real PTY — the terminal-create route will
  // reject the tree_node_id because it is not in `tree_nodes`. Disable
  // the dock toggle so the user gets a clear affordance instead of a
  // cryptic 400 on session spawn.
  const sentinelScope = scope.kind === "project" && scope.id.startsWith("__");

  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-0 z-20"
      data-testid="terminal-dock-root"
    >
      <div className="pointer-events-auto mx-auto flex w-full flex-col">
        <div className="flex justify-end px-3 pb-1">
          <button
            type="button"
            onClick={() => {
              if (sentinelScope) return;
              setOpen((prev) => !prev);
            }}
            disabled={sentinelScope}
            title={
              sentinelScope
                ? "Open a project to spawn a terminal here."
                : undefined
            }
            className="rounded-t-md border border-b-0 border-zinc-800 bg-zinc-900 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-zinc-900"
            data-testid="terminal-dock-toggle"
          >
            {sentinelScope
              ? "Open a project to spawn a terminal here."
              : open
                ? "Close terminals"
                : "Open terminals"}
          </button>
        </div>
        {open && !sentinelScope ? (
          <div
            className="pointer-events-auto mx-auto h-[320px] w-full max-w-[1400px] px-3 pb-3"
            data-testid="terminal-dock-body"
          >
            <TerminalPane
              key={`${scope.kind}:${scope.id}`}
              scope={scope}
              label={scope.kind === "project" ? scope.id : `card:${scope.id}`}
              className="h-full"
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
