export {
  SidebarTree,
  NewProjectButton,
  type SidebarTreeProps,
  type NewProjectInput,
} from "./SidebarTree.js";
export { useTreeNodes, type UseTreeNodesOptions, type UseTreeNodesResult } from "./hooks.js";
export { flattenTree, applyMove, siblingIds, collectSubtree } from "./flatten.js";
export type {
  FlatSidebarRow,
  SidebarMoveEvent,
  SidebarMovePatch,
  SidebarNode,
  SidebarNodeKind,
  SidebarTreeState,
} from "./types.js";
