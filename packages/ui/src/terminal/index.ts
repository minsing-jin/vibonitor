export {
  TerminalPane,
  type TerminalPaneProps,
} from "./TerminalPane.js";
export {
  TerminalSession,
  type TerminalSessionProps,
} from "./TerminalSession.js";
export {
  useTerminalSessions,
  type UseTerminalSessionsOptions,
  type UseTerminalSessionsResult,
} from "./hooks.js";
export { resolveTerminalAdapter } from "./adapter.js";
export type {
  TerminalAdapter,
  TerminalScope,
  TerminalScopeKind,
  TerminalSessionSummary,
  TerminalStreamMessage,
} from "./types.js";
