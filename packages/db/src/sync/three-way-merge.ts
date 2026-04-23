/**
 * 3-way-merge triple builder.
 *
 * The Vibonitor sync layer is "explicit pull / explicit push" with a
 * 3-way-merge conflict resolution pipeline:
 *   - `local`  — the current content on disk inside `.vibomonitor/`.
 *   - `base`   — the content at the last successful sync. Cached on
 *                disk at `.vibomonitor/.sync/<entity_id>.base.md`.
 *   - `remote` — the current content on the remote (GitHub issue body,
 *                label-backed status, etc.).
 *
 * When both `local != base` AND `remote != base`, the push / pull
 * produces a conflict. The Claude agent resolver is handed the triple
 * plus a natural-language context blob and asked to propose 3–4 merge
 * options, one of which is always "keep local" and another is always
 * "accept remote".
 *
 * This module is storage-aware only enough to:
 *   - canonicalize content (\n line endings, trailing newline) before
 *     hashing so benign newline drift does not masquerade as dirty.
 *   - compute sha256 hashes (hex) with Node's `crypto` module, using a
 *     dynamic import so the package compiles in non-node targets too.
 *   - read the base snapshot from the file system; writing is done by
 *     the caller after a successful merge.
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";

/**
 * MVP restriction — the 3-way merge + base-snapshot pipeline only
 * supports `kanban_issue` entities today. Scope / roadmap / daily-note
 * rows live purely in local `.vibomonitor/*` files and are explicitly
 * non-synced per the seed supplement. Any other entity_type passed in
 * is a programming error — see `.vibomonitor/roadmap.yml` for the
 * future expansion slot.
 */
export const SUPPORTED_SYNC_ENTITY_TYPES = ["kanban_issue"] as const;
export type SupportedSyncEntityType =
  (typeof SUPPORTED_SYNC_ENTITY_TYPES)[number];

export class UnsupportedSyncEntityTypeError extends Error {
  constructor(
    public readonly entityType: string,
    public readonly entityId?: string
  ) {
    super(
      `entity_type "${entityType}"${entityId ? ` (id=${entityId})` : ""} is not supported by the sync pipeline. MVP scope is kanban_issue only — scope / roadmap / daily-note stay local. Track expansion in .vibomonitor/roadmap.yml.`
    );
    this.name = "UnsupportedSyncEntityTypeError";
  }
}

export function assertSupportedSyncEntityType(
  entityType: string,
  entityId?: string
): asserts entityType is SupportedSyncEntityType {
  if (!(SUPPORTED_SYNC_ENTITY_TYPES as readonly string[]).includes(entityType)) {
    throw new UnsupportedSyncEntityTypeError(entityType, entityId);
  }
}

export interface ThreeWayTriple {
  local: string;
  base: string;
  remote: string;
  localHash: string;
  baseHash: string;
  remoteHash: string;
  localDirty: boolean;
  remoteDirty: boolean;
  isConflict: boolean;
}

export function canonicalize(content: string): string {
  let out = content.replace(/\r\n?/g, "\n");
  if (out.length > 0 && !out.endsWith("\n")) out += "\n";
  return out;
}

export function hashContent(content: string): string {
  return createHash("sha256").update(canonicalize(content), "utf8").digest("hex");
}

export function baseSnapshotPath(
  projectRoot: string,
  entityId: string
): string {
  return path.join(projectRoot, ".vibomonitor", ".sync", `${entityId}.base.md`);
}

export async function readBaseSnapshot(
  projectRoot: string,
  entityId: string,
  fallback = "",
  entityType?: string
): Promise<string> {
  if (entityType !== undefined) assertSupportedSyncEntityType(entityType, entityId);
  const file = baseSnapshotPath(projectRoot, entityId);
  try {
    return await fs.readFile(file, "utf8");
  } catch {
    return fallback;
  }
}

export async function writeBaseSnapshot(
  projectRoot: string,
  entityId: string,
  content: string,
  entityType?: string
): Promise<string> {
  if (entityType !== undefined) assertSupportedSyncEntityType(entityType, entityId);
  const file = baseSnapshotPath(projectRoot, entityId);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const canonical = canonicalize(content);
  await fs.writeFile(file, canonical, "utf8");
  return canonical;
}

export function buildThreeWayTriple(args: {
  local: string;
  base: string;
  remote: string;
}): ThreeWayTriple {
  const local = canonicalize(args.local);
  const base = canonicalize(args.base);
  const remote = canonicalize(args.remote);
  const localHash = hashContent(local);
  const baseHash = hashContent(base);
  const remoteHash = hashContent(remote);
  const localDirty = localHash !== baseHash;
  const remoteDirty = remoteHash !== baseHash;
  const isConflict = localDirty && remoteDirty && localHash !== remoteHash;
  return {
    local,
    base,
    remote,
    localHash,
    baseHash,
    remoteHash,
    localDirty,
    remoteDirty,
    isConflict,
  };
}

/**
 * Convenience wrapper that also loads the base snapshot from disk.
 * Callers pass `local` (already-read file content) and `remote` (fetched
 * from GitHub); we load `base` on their behalf. If the base file is
 * missing we default to the empty string — which is the correct answer
 * for a first-ever push/pull.
 */
export async function buildThreeWayTripleFromDisk(args: {
  projectRoot: string;
  entityId: string;
  local: string;
  remote: string;
  entityType?: string;
}): Promise<ThreeWayTriple> {
  if (args.entityType !== undefined) {
    assertSupportedSyncEntityType(args.entityType, args.entityId);
  }
  const base = await readBaseSnapshot(
    args.projectRoot,
    args.entityId,
    ""
  );
  return buildThreeWayTriple({
    local: args.local,
    base,
    remote: args.remote,
  });
}

/**
 * Produce a compact unified-style diff summary between two strings.
 * Used purely for human-readable agent context; there is no intent to
 * reconstruct the exact `diff` format.
 */
export function summarizeDiff(a: string, b: string, maxLines = 40): string {
  const aLines = canonicalize(a).split("\n");
  const bLines = canonicalize(b).split("\n");
  const rows: string[] = [];
  const max = Math.max(aLines.length, bLines.length);
  for (let i = 0; i < max; i++) {
    if (aLines[i] === bLines[i]) {
      rows.push(`  ${aLines[i] ?? ""}`);
    } else {
      if (aLines[i] !== undefined) rows.push(`- ${aLines[i]}`);
      if (bLines[i] !== undefined) rows.push(`+ ${bLines[i]}`);
    }
    if (rows.length > maxLines) {
      rows.push(`… (${max - i - 1} more lines)`);
      break;
    }
  }
  return rows.join("\n");
}
