/**
 * Shared Scope/Roadmap types.
 *
 * These shapes are the contract between the Next.js API route that
 * reads/writes `.vibomonitor/manifest.yml` and the `<ScopeView>` client
 * component. They intentionally track `types/manifest.ts` in the
 * monorepo root (the zod-backed source of truth) but are re-declared
 * here so `@vibonitor/ui/scope` has no workspace dependency and can be
 * consumed identically by the web and desktop shells.
 */

/** Milestone lifecycle key, mirrors `ManifestSchema.milestones[].status`. */
export type MilestoneStatus = "todo" | "doing" | "done";

/**
 * Roadmap milestone — a first-class citizen of the project scope view.
 *
 * Milestones are distinct from kanban issues: they live in
 * `.vibomonitor/manifest.yml` and never round-trip through GitHub
 * Issues. See seed-supplement.md gap A for the governing constraint.
 */
export interface ScopeMilestone {
  /** Stable slug used for drag targets + manifest order. */
  id: string;
  /** Human-readable milestone title. */
  title: string;
  /** Lifecycle key. */
  status: MilestoneStatus;
  /** Optional ISO date for the target delivery window. */
  due?: string;
  /** Optional free-form notes. */
  notes?: string;
}

/**
 * Full scope/roadmap payload — mirrors `manifest.yml` for the project.
 * `version` is always `1` today; future migrations may bump this.
 */
export interface ScopeManifest {
  /** Manifest schema version. Reserved for forward-compat. */
  version: 1;
  /** One-line vision statement. */
  northStar: string;
  /** Ordered bullet list of project constraints / principles. */
  principles: string[];
  /** One-line current-focus statement. */
  currentFocus: string;
  /** One-line success metric statement. */
  successMetric: string;
  /** Ordered roadmap milestones. */
  milestones: ScopeMilestone[];
}

/**
 * Patch callback shape surfaced by `<ScopeView>`. Hosts receive the full
 * replacement manifest and decide how to persist it; in the apps/web
 * host the callback issues a `PUT /api/vibo/project/[id]/manifest` so
 * the file is the single write surface.
 */
export type ScopeSaveHandler = (next: ScopeManifest) => Promise<void> | void;

/**
 * Empty manifest used as the initial client state before the API GET
 * resolves. Kept at module scope so referential equality survives re-
 * renders (prevents spurious effects that key on the value).
 */
export const EMPTY_SCOPE_MANIFEST: ScopeManifest = Object.freeze({
  version: 1,
  northStar: "",
  principles: [],
  currentFocus: "",
  successMetric: "",
  milestones: [],
}) as ScopeManifest;
