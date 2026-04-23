/**
 * `@vibonitor/ui/scope` barrel.
 *
 * Exposes the Scope/Roadmap surface so both apps/web and the desktop
 * shell can consume identical primitives. See `types.ts` for the wire
 * contract between this package and `/api/vibo/project/[id]/manifest`.
 */

export { ScopeView, type ScopeViewProps } from "./ScopeView.js";
export { MilestoneList, type MilestoneListProps } from "./MilestoneList.js";
export {
  EMPTY_SCOPE_MANIFEST,
  type MilestoneStatus,
  type ScopeManifest,
  type ScopeMilestone,
  type ScopeSaveHandler,
} from "./types.js";
