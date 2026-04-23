/**
 * Project landing page for `/project/[id]`.
 *
 * Defaults to the Scope/Roadmap view — that's where the project's
 * north-star, principles, current focus, and milestones live, which
 * is the natural "what is this project about?" answer for a user who
 * lands on the project root URL. Kanban is one click away from the
 * workspace header.
 *
 * Using Next.js `redirect()` keeps the URL consistent with the rest of
 * the workspace router shape — `/project/<id>/scope` stays the canonical
 * location, and shared links that omit the section still resolve.
 */

import { redirect } from "next/navigation";

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function ProjectLandingPage({ params }: PageProps) {
  const { id } = await params;
  redirect(`/project/${id}/scope`);
}
