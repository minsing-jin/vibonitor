/**
 * /api/vibo/tree — tree-node projection over `tree_nodes`.
 *
 * GET  → full tree snapshot used by the sidebar hydration path.
 * POST → create a new node (folder / project / file / daily_note).
 *
 * The sidebar projection is materialized from the `tree_nodes` table
 * (migration 0002); the Next.js app never owns truth — files under
 * `.vibomonitor/*` are — so this handler is a JSON façade over the
 * SQLite index.
 *
 * For the MVP the GET fetches every row in one pass; ~50k nodes ≈ ~5MB
 * of JSON that gzip compresses for transit. A future iteration can
 * switch to an on-demand expand (`?parent_id=...`) query.
 *
 * POST body shape (validated with zod):
 *   {
 *     parent_id: string | null,
 *     kind:      "folder" | "project" | "file" | "daily_note",
 *     title:     string (1..200 chars),
 *     github?:   { owner: string, repo: string }
 *   }
 */

import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getRepositoryRegistry } from "../../../../lib/db/registry";

export const runtime = "nodejs";

const CreateNodeSchema = z.object({
  parent_id: z.union([z.string().min(1), z.null()]).optional().default(null),
  kind: z.enum(["folder", "project", "file", "daily_note"]),
  title: z.string().trim().min(1).max(200),
  github: z
    .object({
      owner: z.string().trim().min(1),
      repo: z.string().trim().min(1),
    })
    .optional(),
});

/**
 * Return today's date as `YYYY-MM-DD` using the server's local clock.
 * Centralized so the auto-create logic and any future callers agree on
 * the canonical id shape (`daily-note:<date>`).
 */
function todayDateStamp(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Idempotent "ensure today's daily_note child exists" step. Runs on
 * every GET so a fresh workspace surfaces today's entry in the sidebar
 * without requiring a manual create. Scoped narrowly:
 *   - Requires a pre-seeded `daily_notes` root node. If absent we do
 *     nothing (creating that root is scripts/db-seed.ts's job).
 *   - Id = `daily-note:YYYY-MM-DD` → primary-key collision prevents
 *     duplicates; a second GET on the same day is a no-op.
 *   - Any failure here is swallowed so the tree snapshot still ships.
 */
async function ensureTodayDailyNoteChild(
  registry: Awaited<ReturnType<typeof getRepositoryRegistry>>
): Promise<void> {
  try {
    const dailyRoot = await registry.treeNodes.findById("daily_notes");
    if (!dailyRoot) return;

    const date = todayDateStamp();
    const childId = `daily-note:${date}`;
    const existing = await registry.treeNodes.findById(childId);
    if (existing) return;

    const siblings = await registry.treeNodes.listChildren(dailyRoot.id);
    const maxPosition = siblings.reduce(
      (max, node) => (node.position > max ? node.position : max),
      -1
    );

    await registry.treeNodes.insert({
      id: childId,
      parent_id: dailyRoot.id,
      kind: "daily_note",
      title: date,
      path: `/${dailyRoot.id}/${date}`,
      position: maxPosition + 1,
    });
  } catch {
    // Non-fatal: the tree GET must still return the current nodes even
    // if the auto-create hits a constraint race or other transient
    // failure. The next GET will retry.
  }
}

export async function GET() {
  try {
    const registry = await getRepositoryRegistry();
    await ensureTodayDailyNoteChild(registry);
    const nodes = await registry.treeNodes.list();
    return NextResponse.json({ ok: true, nodes });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, message, nodes: [] }, { status: 500 });
  }
}

export async function POST(req: Request) {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, message: "Invalid JSON body." },
      { status: 400 }
    );
  }

  const parsed = CreateNodeSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        message: "validation failed",
        issues: parsed.error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      },
      { status: 400 }
    );
  }
  const { parent_id: parentId, kind, title, github } = parsed.data;

  try {
    const registry = await getRepositoryRegistry();
    const created = await registry.transaction(async (tx) => {
      // Validate parent — a stale UI might post a parent id that no
      // longer exists; we surface that as 400 rather than write an
      // orphaned row that points nowhere.
      let parentNode: Awaited<ReturnType<typeof tx.treeNodes.findById>> | undefined;
      if (parentId) {
        parentNode = await tx.treeNodes.findById(parentId);
        if (!parentNode) {
          throw new Error(`parent_id "${parentId}" not found`);
        }
      }

      const siblings = await tx.treeNodes.listChildren(parentId);
      // Project ids are stable + human-readable when a github pointer is
      // supplied (owner/repo becomes the id), so sidebar URLs stay
      // stable across reseeds. Every other kind gets a random uuid.
      const id =
        kind === "project" && github ? `${github.owner}/${github.repo}` : randomUUID();

      // Guarantee a unique id — if the caller reuses a (owner, repo) that
      // already exists we return the existing row rather than throw.
      const existing = await tx.treeNodes.findById(id);
      if (existing) return existing;

      // Materialized path mirrors migration 0002's convention: the root
      // segment is the node id, a child's path is parent.path/id.
      const path = parentNode ? `${parentNode.path}/${id}` : `/${id}`;

      return tx.treeNodes.insert({
        id,
        parent_id: parentId,
        kind,
        title,
        path,
        position: siblings.length,
      });
    });

    // When a project is created with a GitHub pointer, stash it in
    // `app_meta` so downstream sync routes can resolve owner/repo via
    // the `project:<id>:github` key. We do this outside the insert
    // transaction because the value is advisory — if the stash fails
    // the project row is still valid and users can re-seed the mapping.
    if (kind === "project" && github) {
      try {
        await registry.appMeta.set(
          `project:${created.id}:github`,
          JSON.stringify(github)
        );
      } catch {
        /* non-fatal — project exists; sync can re-derive from env */
      }
    }

    return NextResponse.json({ ok: true, node: created }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message.includes("not found") ? 400 : 500;
    return NextResponse.json({ ok: false, message }, { status });
  }
}
