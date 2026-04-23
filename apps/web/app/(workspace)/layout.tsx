/**
 * Workspace layout — fixed left sidebar + main content area.
 *
 * The sidebar is a client component (dnd-kit + TanStack Virtual
 * require browser APIs); everything else in this layout can stream
 * from the server. The layout is applied to every route under the
 * `(workspace)` route group so kanban boards, scope views, daily-note
 * pages, and the workspace landing all share identical chrome.
 *
 * Structure:
 *   <WorkspaceLayout>
 *     <Sidebar/>
 *     <main>
 *       <WorkspaceHeader/>    // project name + Kanban/Scope/terminal toggle,
 *                             // + pull/push toolbar when on a project URL
 *       {children}
 *     </main>
 *     <TerminalDock/>
 *   </WorkspaceLayout>
 *
 * The header is a client component because it observes the current
 * pathname (for the active project id) and wires the terminal dock
 * toggle via a CustomEvent. The pull/push toolbar moved here from
 * `kanban-client.tsx` so it is available on both Kanban and Scope
 * surfaces for the same project — see T3 in batch D.
 */

import type { ReactNode } from "react";
import { WorkspaceSidebar } from "./workspace-sidebar";
import { TerminalDock } from "./terminal-dock";
import { WorkspaceHeader } from "./workspace-header";

export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen">
      <aside className="h-screen w-72 shrink-0 border-r border-zinc-800 bg-zinc-950/80">
        <div className="flex h-12 items-center border-b border-zinc-900 px-4">
          <span className="text-xs uppercase tracking-[0.18em] text-zinc-500">
            Workspace
          </span>
        </div>
        <WorkspaceSidebar />
      </aside>
      <main className="flex flex-1 flex-col bg-transparent">
        <WorkspaceHeader />
        <div className="flex-1 overflow-hidden">{children}</div>
      </main>
      <TerminalDock />
    </div>
  );
}
