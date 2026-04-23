/**
 * Claude client re-export for apps/web.
 *
 * The implementation lives at the monorepo root
 * (`/lib/claude-client.ts`) so both the legacy `/app` Next.js shell
 * and this workspace-scoped `/apps/web` shell share one binding. Do
 * not copy — re-export so a single patch propagates to both hosts.
 */

export {
  runClaudeAgent,
  ClaudeClientError,
  type ClaudeCompletionResult,
} from "../../../../lib/claude-client";
