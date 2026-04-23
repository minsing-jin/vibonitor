/**
 * `/daily-note` → today's note.
 *
 * Bare `/daily-note` routes to the current UTC date so bookmarks that
 * drop the date segment land on something useful.
 */

import { redirect } from "next/navigation";

export default function DailyNoteIndex() {
  const today = new Date().toISOString().slice(0, 10);
  redirect(`/daily-note/${today}`);
}
