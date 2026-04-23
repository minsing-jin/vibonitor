/**
 * Kanban page for `/project/[id]/kanban`.
 *
 * Thin server wrapper — the board is a client component because it
 * wires `useKanbanBoard` + dnd-kit. Column definitions are hard-
 * coded for MVP (Open / In Progress / Blocked / Closed); future
 * iterations will pull them from the issue-label registry in the
 * project's `.vibomonitor/manifest.yml`.
 */

import type { Metadata } from "next";
import { KanbanPageClient } from "./kanban-client";

export const metadata: Metadata = {
  title: "Kanban",
};

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function KanbanPage({ params }: PageProps) {
  const { id } = await params;
  return <KanbanPageClient projectId={id} />;
}
