/**
 * Shared helpers for the sync routes.
 *
 * - Resolve the per-project workspace root so `.vibomonitor/.sync/*`
 *   lives under the project.
 * - Read the local issue body from SQLite (we use `kanban_issues.body`
 *   as the SSOT in MVP — the on-disk markdown mirror is a future
 *   improvement once the file watcher stabilizes).
 * - Parse remote metadata from `sync_state.remote_*` columns.
 * - Expose a strongly-typed `ProjectSyncContext` that the route
 *   handlers pass around.
 */

import * as path from "node:path";

import type {
  KanbanIssue,
  RepositoryRegistry,
  SyncState,
} from "@vibonitor/db";

import { getRepositoryRegistry } from "../../../../../lib/db/registry";

export interface ProjectSyncContext {
  projectId: string;
  projectRoot: string;
  registry: RepositoryRegistry;
  remoteOwner?: string | null;
  remoteRepo?: string | null;
}

export function workspaceRoot(): string {
  return path.resolve(process.cwd(), "..", "..");
}

/**
 * Default "project root" used by the base-snapshot helpers. For MVP
 * this is the monorepo root; a future iteration will resolve the
 * project's own `.vibomonitor/` directory.
 */
export function projectRoot(): string {
  return workspaceRoot();
}

export async function loadProjectContext(
  projectId: string
): Promise<ProjectSyncContext> {
  const registry = await getRepositoryRegistry();
  // Resolution chain: sync_state row → appMeta pointer → env
  // VIBONITOR_GITHUB_OWNER/REPO → error path (null/null). The appMeta
  // entry is written by POST /api/vibo/tree (see tree/route.ts:123-134)
  // so sidebar-created projects can push/pull without first populating
  // a sync_state row manually.
  const rows = await registry.syncState.listByTreeNode(projectId);
  const firstRemote = rows.find((r) => r.remote_owner && r.remote_repo);

  let metaOwner: string | null = null;
  let metaRepo: string | null = null;
  if (!firstRemote) {
    try {
      const meta = await registry.appMeta.get(`project:${projectId}:github`);
      if (meta?.value) {
        const parsed = JSON.parse(meta.value) as unknown;
        if (
          parsed &&
          typeof parsed === "object" &&
          "owner" in parsed &&
          "repo" in parsed &&
          typeof (parsed as { owner: unknown }).owner === "string" &&
          typeof (parsed as { repo: unknown }).repo === "string"
        ) {
          metaOwner = (parsed as { owner: string }).owner;
          metaRepo = (parsed as { repo: string }).repo;
        }
      }
    } catch {
      // Parse failure is non-fatal — fall through to env / error path.
    }
  }

  return {
    projectId,
    projectRoot: projectRoot(),
    registry,
    remoteOwner:
      firstRemote?.remote_owner ??
      metaOwner ??
      process.env.VIBONITOR_GITHUB_OWNER ??
      null,
    remoteRepo:
      firstRemote?.remote_repo ??
      metaRepo ??
      process.env.VIBONITOR_GITHUB_REPO ??
      null,
  };
}

export function renderIssueBody(issue: KanbanIssue): string {
  // MVP: the "local content" is the kanban body with a front-matter
  // block that surfaces labels / assignees / state. Keeping this
  // deterministic so the base-snapshot hash stays stable.
  const lines: string[] = [];
  lines.push(`# ${issue.title}`);
  lines.push("");
  if (issue.github_state) lines.push(`state: ${issue.github_state}`);
  if (issue.labels.length > 0)
    lines.push(`labels: ${issue.labels.join(", ")}`);
  if (issue.assignees.length > 0)
    lines.push(`assignees: ${issue.assignees.join(", ")}`);
  if (issue.milestone) lines.push(`milestone: ${issue.milestone}`);
  lines.push("");
  lines.push(issue.body || "");
  return lines.join("\n");
}

export function renderRemoteBody(args: {
  title: string;
  body: string;
  state: string;
  labels: string[];
  assignees: string[];
  milestone: string | null;
}): string {
  const lines: string[] = [];
  lines.push(`# ${args.title}`);
  lines.push("");
  if (args.state) lines.push(`state: ${args.state}`);
  if (args.labels.length > 0) lines.push(`labels: ${args.labels.join(", ")}`);
  if (args.assignees.length > 0)
    lines.push(`assignees: ${args.assignees.join(", ")}`);
  if (args.milestone) lines.push(`milestone: ${args.milestone}`);
  lines.push("");
  lines.push(args.body || "");
  return lines.join("\n");
}

export function labelForIssue(issue: KanbanIssue): string {
  return issue.title || issue.id;
}

export function syncRowOrNull(
  rows: SyncState[],
  entityId: string
): SyncState | null {
  return rows.find((r) => r.entity_id === entityId) ?? null;
}
