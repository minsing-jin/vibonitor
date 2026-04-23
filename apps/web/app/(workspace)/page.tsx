/**
 * Workspace landing route — `/`.
 *
 * Mounts under the `(workspace)` route group so the sidebar, terminal
 * dock, and header chrome render around the project grid.
 *
 * Rendering logic is split:
 *   - The page shell is a server component (SEO-friendly metadata and
 *     streaming-friendly first paint).
 *   - The body — which needs the tree projection + the "New project"
 *     form — is a thin client component that hits `/api/vibo/tree` and
 *     renders one card per project with links to Kanban and Scope.
 *
 * The landing deliberately keeps the existing "pillar cards" so the
 * feature-parity smoke suite (which asserts each pillar's copy on both
 * web and desktop) stays green.
 */

import type { Metadata } from "next";
import { WorkspaceLandingClient } from "./landing-client";

export const metadata: Metadata = {
  title: "Workspace",
};

export default function WorkspaceLandingPage() {
  return <WorkspaceLandingClient />;
}
