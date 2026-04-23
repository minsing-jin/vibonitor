/**
 * Scope/Roadmap page for `/project/[id]/scope`.
 *
 * Thin server wrapper — `<ScopeView>` is a client component because it
 * uses dnd-kit for milestone reordering. The route reads/writes
 * `.vibomonitor/manifest.yml` via `/api/vibo/project/[id]/manifest`.
 */

import type { Metadata } from "next";
import { ScopePageClient } from "./scope-client";

export const metadata: Metadata = {
  title: "Scope / Roadmap",
};

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function ScopePage({ params }: PageProps) {
  const { id } = await params;
  return <ScopePageClient projectId={id} />;
}
