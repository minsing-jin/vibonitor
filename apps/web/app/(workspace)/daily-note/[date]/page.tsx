/**
 * Daily note page for `/daily-note/[date]`.
 *
 * `[date]` is an ISO date (`YYYY-MM-DD`). The page is a thin server
 * wrapper; the editor + aggregates are client components because they
 * stream data from route handlers and drive the briefing fetch.
 */

import type { Metadata } from "next";
import { DailyNotePageClient } from "./daily-note-client";

export const metadata: Metadata = {
  title: "Daily Note",
};

interface PageProps {
  params: Promise<{ date?: string }>;
}

function coerceDate(value: string | undefined): string {
  if (value && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return new Date().toISOString().slice(0, 10);
}

export default async function DailyNotePage({ params }: PageProps) {
  const { date } = await params;
  return <DailyNotePageClient date={coerceDate(date)} />;
}
