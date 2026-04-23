/**
 * Vibonitor workspace seeder.
 *
 * Reads `vibo.config.json` at the monorepo root and materializes a
 * minimum-viable `tree_nodes` projection so the sidebar / kanban / daily
 * note surfaces render against real data on a fresh install. Idempotent
 * by construction: every insert is guarded by a `findById` check so
 * re-running the script is a no-op.
 *
 * Usage:
 *   pnpm db:seed            # from monorepo root (see root package.json)
 *   tsx scripts/db-seed.ts  # direct invocation
 *   import { seedWorkspace } from "./scripts/db-seed"; // programmatic
 *
 * Layout produced:
 *   /workspace (folder)
 *       /<project-id-1> (project, owner/repo)
 *       /<project-id-2> (project, owner/repo)
 *   /daily_notes (daily_note root)
 *
 * Implementation notes:
 *   - The script deliberately uses only `@vibonitor/db`'s public API —
 *     no raw SQL — so a future migration that renames a column gives
 *     us a single compile error to fix rather than drift.
 *   - `require`-style dynamic imports are avoided: tsx handles ESM fine,
 *     and Batch C is stabilizing the module resolution story; a dynamic
 *     path here would complicate that.
 *   - The GitHub pointer for each project is persisted to `app_meta`
 *     under `project:<id>:github` to match the POST /api/vibo/tree
 *     handler's advisory stash (so the sync routes can resolve
 *     owner/repo without re-reading vibo.config.json).
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { ManifestSchema } from "@vibonitor/core";
import {
  createRepositoryRegistry,
  getDbHandle,
  runMigrationsOnStartup,
  type ManifestData,
  type ManifestMilestoneData,
  type RepositoryRegistry,
} from "@vibonitor/db";

/** Top-level folder that holds every project node. */
export const WORKSPACE_ROOT_ID = "workspace";
/** Sibling of the workspace folder holding auto-generated daily notes. */
export const DAILY_NOTES_ROOT_ID = "daily_notes";

interface VibonitorProjectConfig {
  id: string;
  name?: string;
  description?: string;
  github?: { owner?: string; repo?: string };
  /** Optional repo root override; resolved against `workspaceRoot` when relative. */
  localPath?: string;
  /** Path to `manifest.yml` within the project repo; defaults to `.vibomonitor/manifest.yml`. */
  manifestPath?: string;
}

interface VibonitorConfig {
  projects: VibonitorProjectConfig[];
}

export interface SeedWorkspaceOptions {
  /** Monorepo root. Defaults to the directory above `scripts/`. */
  workspaceRoot?: string;
  /** Path to the config file. Defaults to `<workspaceRoot>/vibo.config.json`. */
  configPath?: string;
  /** Override the SQLite location (defaults to `$VIBO_DB_PATH` or `.vibomonitor/vibonitor.db`). */
  dbPath?: string;
  /** Optional pre-built registry — skips `getDbHandle` when provided. */
  registry?: RepositoryRegistry;
  /** When true, do not print to stdout. */
  silent?: boolean;
}

export interface SeedWorkspaceResult {
  /** Inserted or pre-existing workspace root node id. */
  workspaceRootId: string;
  /** Inserted or pre-existing daily note root node id. */
  dailyNotesRootId: string;
  /** Per-project outcome keyed by project id. */
  projects: Array<{ id: string; created: boolean; title: string }>;
  /**
   * Per-project scope/roadmap outcome. One entry is emitted for every
   * project the seeder considered (including ones whose manifest.yml
   * was missing or failed to parse), so callers can distinguish
   * "nothing to seed" from "seed failed".
   */
  manifests: Array<{
    projectId: string;
    status: "seeded" | "missing" | "parse-error" | "invalid";
    /** Seeded milestone count; `0` when the status is not `seeded`. */
    milestones: number;
    /** Relative path to the manifest file that was inspected. */
    path: string;
    /** Populated only when status is `parse-error` or `invalid`. */
    reason?: string;
  }>;
}

function resolveRoot(): string {
  // `import.meta.url` points at the tsx-loaded file; the scripts/ dir is
  // a direct child of the monorepo root so one `..` lift lands us there.
  const here = fileURLToPath(new URL(".", import.meta.url));
  return path.resolve(here, "..");
}

function defaultDbPath(root: string): string {
  if (process.env.VIBO_DB_PATH) return process.env.VIBO_DB_PATH;
  return path.resolve(root, ".vibomonitor", "vibonitor.db");
}

async function loadConfig(configPath: string): Promise<VibonitorConfig> {
  const raw = await readFile(configPath, "utf-8");
  const parsed = JSON.parse(raw) as Partial<VibonitorConfig>;
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.projects)) {
    throw new Error(`${configPath} must export { projects: [...] }`);
  }
  return { projects: parsed.projects };
}

/**
 * Programmatic entry point. Idempotent.
 */
export async function seedWorkspace(
  options: SeedWorkspaceOptions = {}
): Promise<SeedWorkspaceResult> {
  const workspaceRoot = options.workspaceRoot ?? resolveRoot();
  const configPath =
    options.configPath ?? path.resolve(workspaceRoot, "vibo.config.json");
  const dbPath = options.dbPath ?? defaultDbPath(workspaceRoot);

  const log = options.silent
    ? () => {}
    : (msg: string) => {
        // eslint-disable-next-line no-console
        console.log(msg);
      };

  log(`[vibonitor/seed] workspace root: ${workspaceRoot}`);
  log(`[vibonitor/seed] config:         ${configPath}`);
  log(`[vibonitor/seed] database:       ${dbPath}`);

  const cfg = await loadConfig(configPath);

  let registry = options.registry;
  let ownedHandle: Awaited<ReturnType<typeof getDbHandle>> | null = null;
  if (!registry) {
    ownedHandle = await getDbHandle({ path: dbPath });
    await runMigrationsOnStartup({ handle: ownedHandle });
    registry = createRepositoryRegistry(ownedHandle.driver);
  }

  const result: SeedWorkspaceResult = {
    workspaceRootId: WORKSPACE_ROOT_ID,
    dailyNotesRootId: DAILY_NOTES_ROOT_ID,
    projects: [],
    manifests: [],
  };

  try {
    await registry.transaction(async (tx) => {
      // 1. Workspace root folder.
      const existingWorkspace = await tx.treeNodes.findById(WORKSPACE_ROOT_ID);
      if (!existingWorkspace) {
        await tx.treeNodes.insert({
          id: WORKSPACE_ROOT_ID,
          parent_id: null,
          kind: "folder",
          title: "Workspace",
          path: `/${WORKSPACE_ROOT_ID}`,
          position: 0,
        });
        log(`[vibonitor/seed] + folder /${WORKSPACE_ROOT_ID}`);
      }

      // 2. Daily-note root (sibling).
      const existingDailyRoot = await tx.treeNodes.findById(
        DAILY_NOTES_ROOT_ID
      );
      if (!existingDailyRoot) {
        await tx.treeNodes.insert({
          id: DAILY_NOTES_ROOT_ID,
          parent_id: null,
          kind: "daily_note",
          title: "Daily notes",
          path: `/${DAILY_NOTES_ROOT_ID}`,
          position: 1,
        });
        log(`[vibonitor/seed] + daily_note /${DAILY_NOTES_ROOT_ID}`);
      }

      // 3. Projects. Each `vibo.config.json` entry becomes a child of the
      //    workspace folder. The id mirrors `config.id` so tree URLs
      //    (/project/<id>/kanban) stay stable across resets.
      //
      //    Placeholder owners (the sentinel value shipped in the default
      //    `vibo.config.json` or any value matching the `YOUR_…` /
      //    `…_PLACEHOLDER` convention) are skipped so a fresh clone does
      //    NOT materialise fake project nodes that would hide the
      //    sidebar `<NewProjectButton>` empty-state CTA. Confirmed-real
      //    owners still seed normally.
      let position = 0;
      for (const project of cfg.projects) {
        if (!project.id) continue;
        if (isPlaceholderOwner(project.github?.owner)) {
          log(
            `[vibonitor/seed] · skipping placeholder project ${project.id} (owner=${project.github?.owner ?? "<unset>"})`
          );
          continue;
        }
        const existing = await tx.treeNodes.findById(project.id);
        if (existing) {
          result.projects.push({
            id: project.id,
            created: false,
            title: existing.title,
          });
          position++;
          continue;
        }
        await tx.treeNodes.insert({
          id: project.id,
          parent_id: WORKSPACE_ROOT_ID,
          kind: "project",
          title: project.name ?? project.id,
          path: `/${WORKSPACE_ROOT_ID}/${project.id}`,
          position,
        });
        result.projects.push({
          id: project.id,
          created: true,
          title: project.name ?? project.id,
        });
        log(`[vibonitor/seed] + project /${WORKSPACE_ROOT_ID}/${project.id}`);
        position++;
      }

      // 3b. Scope + roadmap milestones. For every project the seeder
      //     just inserted (or confirmed), pull `.vibomonitor/manifest.yml`
      //     off disk and mirror it into SQLite via `manifests.upsert`.
      //
      //     `manifests.upsert` is idempotent and also the shared write
      //     path for the `projectScope` + `roadmapMilestones`
      //     repositories (they compose on top of the manifest row —
      //     see `packages/db/src/repositories/project-scope.repository.ts`
      //     and `roadmap-milestone.repository.ts`). Writing the parsed
      //     payload in one atomic upsert is therefore equivalent to
      //     seeding `project_scope` + every `roadmap_milestone` row at
      //     once, and keeps the SQLite cache in lockstep with the
      //     on-disk SSOT on every re-run.
      //
      //     This step stays inside the tree-node transaction so a seed
      //     that touches both the sidebar projection and the manifest
      //     cache remains atomic. Filesystem reads outside a SQLite
      //     transaction are harmless — SQLite only cares about the
      //     statements it executes, and any `readFile` failure short-
      //     circuits before a write runs.
      for (const project of cfg.projects) {
        if (!project.id) continue;
        if (isPlaceholderOwner(project.github?.owner)) continue;

        const manifestOutcome = await readAndParseManifest(
          workspaceRoot,
          project
        );

        if (manifestOutcome.kind === "missing") {
          result.manifests.push({
            projectId: project.id,
            status: "missing",
            milestones: 0,
            path: manifestOutcome.relative,
          });
          log(
            `[vibonitor/seed] · no manifest for ${project.id} at ${manifestOutcome.relative} — skipping`
          );
          continue;
        }

        if (manifestOutcome.kind === "error") {
          result.manifests.push({
            projectId: project.id,
            status: manifestOutcome.status,
            milestones: 0,
            path: manifestOutcome.relative,
            reason: manifestOutcome.reason,
          });
          log(
            `[vibonitor/seed] ! ${project.id} manifest ${manifestOutcome.status}: ${manifestOutcome.reason}`
          );
          continue;
        }

        const data = manifestOutcome.data;
        await tx.manifests.upsert({
          project_tree_node_id: project.id,
          data,
        });
        result.manifests.push({
          projectId: project.id,
          status: "seeded",
          milestones: data.milestones.length,
          path: manifestOutcome.relative,
        });
        log(
          `[vibonitor/seed] + manifest cache /${project.id} (${data.principles.length} principles, ${data.milestones.length} milestones)`
        );
      }
    });

    // 4. GitHub pointer stash (outside the tree transaction — advisory).
    for (const project of cfg.projects) {
      if (!project.github?.owner || !project.github?.repo) continue;
      if (isPlaceholderOwner(project.github.owner)) continue;
      try {
        await registry.appMeta.set(
          `project:${project.id}:github`,
          JSON.stringify({
            owner: project.github.owner,
            repo: project.github.repo,
          })
        );
      } catch (err) {
        log(
          `[vibonitor/seed] ! could not stash github pointer for ${project.id}: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
    }

    // 5. Auto-create today's daily_note child under the daily_notes
    //    root so a fresh seed surfaces the "Today" entry in the sidebar
    //    without requiring a first page load. Mirrors the runtime
    //    auto-create in GET /api/vibo/tree so both paths converge on
    //    the same id (`daily-note:YYYY-MM-DD`) and stay idempotent.
    try {
      const dailyRoot = await registry.treeNodes.findById(DAILY_NOTES_ROOT_ID);
      if (dailyRoot) {
        const date = todaySeedDateStamp();
        const childId = `daily-note:${date}`;
        const existing = await registry.treeNodes.findById(childId);
        if (!existing) {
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
          log(`[vibonitor/seed] + daily_note /${dailyRoot.id}/${date}`);
        }
      }
    } catch (err) {
      log(
        `[vibonitor/seed] ! could not auto-create today's daily_note: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }

    return result;
  } finally {
    if (ownedHandle) {
      // Best-effort — the caller's process can keep running with the
      // connection cached; the seeder is short-lived so releasing is
      // cheap and deterministic.
      try {
        ownedHandle.driver.close?.();
      } catch {
        /* ignore */
      }
    }
  }
}

type ManifestReadResult =
  | { kind: "ok"; relative: string; data: ManifestData }
  | { kind: "missing"; relative: string }
  | {
      kind: "error";
      relative: string;
      status: "parse-error" | "invalid";
      reason: string;
    };

/**
 * Resolve, read, and validate `.vibomonitor/manifest.yml` for one
 * project. Mirrors the path-resolution rule used by the web route
 * `/api/vibo/project/[id]/manifest` so the seed sees the same file the
 * runtime watcher/editor would.
 *
 * The function never throws on user-facing parse/validation failures —
 * those are surfaced as `{ kind: "error" }` so the seed can continue
 * with the remaining projects and the caller can decide what to report.
 * True filesystem errors that are NOT "file not found" still bubble up,
 * because a seed run that cannot read the project root is a genuine
 * setup fault the operator needs to notice.
 */
async function readAndParseManifest(
  workspaceRoot: string,
  project: VibonitorProjectConfig
): Promise<ManifestReadResult> {
  const manifestRelative =
    project.manifestPath ?? ".vibomonitor/manifest.yml";
  const repoRoot = project.localPath
    ? path.isAbsolute(project.localPath)
      ? project.localPath
      : path.resolve(workspaceRoot, project.localPath)
    : workspaceRoot;
  const manifestAbs = path.resolve(repoRoot, manifestRelative);
  const relative = path.relative(workspaceRoot, manifestAbs) || manifestRelative;

  let raw: string;
  try {
    raw = await readFile(manifestAbs, "utf-8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { kind: "missing", relative };
    throw err;
  }

  let parsed: unknown;
  try {
    parsed = yaml.load(raw) ?? {};
  } catch (err) {
    return {
      kind: "error",
      relative,
      status: "parse-error",
      reason: err instanceof Error ? err.message : String(err),
    };
  }

  // Merge with defaults so legacy manifests missing newer fields (or
  // the `version` literal) still round-trip through the schema —
  // matches the tolerant-read behaviour the web GET route already
  // ships with.
  const withDefaults = {
    version: 1,
    northStar: "",
    principles: [],
    currentFocus: "",
    successMetric: "",
    milestones: [],
    ...(isRecord(parsed) ? parsed : {}),
  };

  const parseResult = ManifestSchema.safeParse(withDefaults);
  if (!parseResult.success) {
    return {
      kind: "error",
      relative,
      status: "invalid",
      reason: parseResult.error.issues.map((i) => i.message).join("; "),
    };
  }

  const validated = parseResult.data;
  const milestones: ManifestMilestoneData[] = validated.milestones.map((m) => {
    const entry: ManifestMilestoneData = {
      id: m.id,
      title: m.title,
      status: m.status,
    };
    if (m.due !== undefined) entry.due = m.due;
    if (m.notes !== undefined) entry.notes = m.notes;
    return entry;
  });

  const data: ManifestData = {
    version: 1,
    northStar: validated.northStar,
    principles: [...validated.principles],
    currentFocus: validated.currentFocus,
    successMetric: validated.successMetric,
    milestones,
  };

  return { kind: "ok", relative, data };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Return `true` when a project's `github.owner` looks like a shipped
 * placeholder rather than a real GitHub account. Three shapes count as
 * placeholders:
 *   - the literal string `"your-github-id"` that the default
 *     `vibo.config.json` ships with;
 *   - any value beginning with `YOUR_` (`YOUR_OWNER`, `YOUR_ORG`, …);
 *   - any value ending with `_PLACEHOLDER`.
 *
 * Keeping the rule narrow avoids false positives on legitimately-named
 * org accounts; the three patterns above have no realistic GitHub
 * username equivalents.
 */
function isPlaceholderOwner(owner: string | undefined): boolean {
  if (!owner) return false;
  if (owner === "your-github-id") return true;
  if (owner.startsWith("YOUR_")) return true;
  if (owner.endsWith("_PLACEHOLDER")) return true;
  return false;
}

/**
 * Local-clock `YYYY-MM-DD` stamp for the auto-created daily_note child.
 * Matches the runtime helper in `apps/web/app/api/vibo/tree/route.ts`
 * so a fresh seed and the first GET agree on today's id.
 */
function todaySeedDateStamp(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * CLI entry. `tsx scripts/db-seed.ts` runs this. Fails loud so a CI
 * seed step surfaces the error instead of silently skipping.
 */
async function main(): Promise<void> {
  try {
    const result = await seedWorkspace();
    const created = result.projects.filter((p) => p.created).length;
    const total = result.projects.length;
    const manifestsSeeded = result.manifests.filter(
      (m) => m.status === "seeded"
    ).length;
    const manifestsTotal = result.manifests.length;
    // eslint-disable-next-line no-console
    console.log(
      `[vibonitor/seed] done — ${created} new project(s), ${total - created} existing, ${manifestsSeeded}/${manifestsTotal} manifest(s) seeded, root=${result.workspaceRootId}`
    );
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("[vibonitor/seed] failed:", err);
    process.exit(1);
  }
}

// Only run `main` when this module is executed directly. `tsx` sets
// import.meta.url to the file URL; comparing against `process.argv[1]`
// keeps the `seedWorkspace` export import-safe.
const invokedPath = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === invokedPath) {
  void main();
}
