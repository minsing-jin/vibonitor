/**
 * Vibonitor non-goal roadmap publisher (AC 10 — literal compliance path).
 *
 * Non-goals (mobile app, plugin API + marketplace, Jira/Linear, realtime
 * multi-user) live in `.vibomonitor/roadmap.yml` + `ROADMAP.md` as the
 * source of truth. That satisfies the offline-first architecture. This
 * script adds the OPT-IN capability to mirror those entries as GitHub
 * issues so the literal wording of AC 10 ("filed as roadmap GitHub
 * issues") is backed by an actual command the operator can run when
 * they want a public, trackable mirror.
 *
 * Usage:
 *   pnpm roadmap:publish                        # dry-run (default)
 *   pnpm roadmap:publish -- --dry-run           # explicit dry-run
 *   VIBO_GITHUB_WRITE_ENABLED=true pnpm roadmap:publish   # actually publish
 *   VIBO_ROADMAP_GH_OWNER=foo \
 *     VIBO_ROADMAP_GH_REPO=bar \
 *     VIBO_GITHUB_WRITE_ENABLED=true pnpm roadmap:publish
 *
 * Safety + idempotency:
 *   - Default is dry-run. The gate `VIBO_GITHUB_WRITE_ENABLED=true`
 *     (matching `apps/web/lib/write-flags.ts`) is required for any
 *     network write.
 *   - Every managed issue carries a body marker
 *     `<!-- vibonitor-roadmap-id: <id> -->` so re-runs PATCH the
 *     existing issue instead of duplicating it.
 *   - Labels used: `vibonitor:roadmap`, `non-goal`,
 *     `complexity:<S|M|L|XL>`. Lookup is by the first label.
 *   - Target repo resolution:
 *       1. `VIBO_ROADMAP_GH_OWNER` + `VIBO_ROADMAP_GH_REPO` env vars.
 *       2. Else the first project in `vibo.config.json` with a non-
 *          placeholder `github.owner`.
 *       3. If neither resolves, the script exits with code 2 and an
 *          explanatory message.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { z } from "zod";
import {
  createIssue,
  listIssuesByLabel,
  patchIssue,
  type IssueSummary,
} from "@vibonitor/core/github";

export const ROADMAP_LABEL = "vibonitor:roadmap";
export const NON_GOAL_LABEL = "non-goal";
export const BODY_MARKER_RE = /<!--\s*vibonitor-roadmap-id:\s*([\w.-]+)\s*-->/;

const ComplexitySchema = z.enum(["S", "M", "L", "XL"]);

const RoadmapEntrySchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  rationale_for_deferral: z.string().min(1),
  likely_unblocks: z.array(z.string()).optional(),
  estimated_complexity: ComplexitySchema,
  depends_on: z.array(z.string()).optional(),
});

const RoadmapFileSchema = z.object({
  version: z.number().optional(),
  entries: z.array(RoadmapEntrySchema),
});

export type RoadmapEntry = z.infer<typeof RoadmapEntrySchema>;

export interface PublishRoadmapOptions {
  /** Monorepo root. Defaults to the directory above `scripts/`. */
  workspaceRoot?: string;
  /** Force dry-run even when VIBO_GITHUB_WRITE_ENABLED=true. */
  dryRun?: boolean;
  /** Override roadmap.yml path. Defaults to `<root>/.vibomonitor/roadmap.yml`. */
  roadmapPath?: string;
  /** When true, suppress progress logging. Errors still surface. */
  silent?: boolean;
}

export interface PublishRoadmapResult {
  mode: "dry-run" | "live";
  owner: string;
  repo: string;
  created: number;
  patched: number;
  unchanged: number;
  skipped: Array<{ id: string; reason: string }>;
  /** Per-entry action, in input order. */
  actions: Array<{
    id: string;
    action: "create" | "patch" | "unchanged";
    number?: number;
    htmlUrl?: string;
  }>;
}

function writeEnabled(): boolean {
  const raw = (process.env.VIBO_GITHUB_WRITE_ENABLED ?? "").trim().toLowerCase();
  return raw === "true" || raw === "1" || raw === "yes";
}

interface VibonitorConfigFile {
  projects?: Array<{
    id?: string;
    github?: { owner?: string; repo?: string };
  }>;
}

async function resolveTargetRepo(
  workspaceRoot: string
): Promise<{ owner: string; repo: string; source: "env" | "vibo.config.json" }> {
  const envOwner = process.env.VIBO_ROADMAP_GH_OWNER?.trim();
  const envRepo = process.env.VIBO_ROADMAP_GH_REPO?.trim();
  if (envOwner && envRepo) {
    return { owner: envOwner, repo: envRepo, source: "env" };
  }

  const configPath = path.join(workspaceRoot, "vibo.config.json");
  let raw: string;
  try {
    raw = await readFile(configPath, "utf8");
  } catch (err) {
    throw new Error(
      `roadmap-publish: unable to read ${configPath}: ${
        err instanceof Error ? err.message : String(err)
      }. Set VIBO_ROADMAP_GH_OWNER + VIBO_ROADMAP_GH_REPO to bypass.`
    );
  }
  let parsed: VibonitorConfigFile;
  try {
    parsed = JSON.parse(raw) as VibonitorConfigFile;
  } catch (err) {
    throw new Error(
      `roadmap-publish: vibo.config.json is not valid JSON: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }

  const firstValid = (parsed.projects ?? []).find((p) => {
    const owner = p.github?.owner?.trim();
    const repo = p.github?.repo?.trim();
    return (
      owner && repo && owner !== "your-github-id" && !owner.startsWith("your-")
    );
  });

  if (!firstValid?.github?.owner || !firstValid?.github?.repo) {
    throw new Error(
      "roadmap-publish: could not resolve a target repo. Set " +
        "VIBO_ROADMAP_GH_OWNER + VIBO_ROADMAP_GH_REPO, or add a project " +
        "with a real github.owner to vibo.config.json (the default " +
        "'your-github-id' placeholder is skipped)."
    );
  }

  return {
    owner: firstValid.github.owner,
    repo: firstValid.github.repo,
    source: "vibo.config.json",
  };
}

async function loadRoadmap(filePath: string): Promise<RoadmapEntry[]> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (err) {
    throw new Error(
      `roadmap-publish: cannot read ${filePath}: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
  const parsed = yaml.load(raw);
  const file = RoadmapFileSchema.safeParse(parsed);
  if (!file.success) {
    throw new Error(
      `roadmap-publish: ${filePath} failed schema validation — ${file.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")}`
    );
  }
  return file.data.entries;
}

export function renderIssueTitle(entry: RoadmapEntry): string {
  return `[Roadmap] ${entry.title}`;
}

export function renderIssueBody(entry: RoadmapEntry): string {
  const unblocks = (entry.likely_unblocks ?? []).map((l) => `- ${l}`).join("\n");
  const depends = (entry.depends_on ?? []).map((d) => `- \`${d}\``).join("\n");
  const sections: string[] = [
    `## Why defer`,
    entry.rationale_for_deferral.trim(),
    `## Likely unblocks`,
    unblocks || "_(none captured)_",
    `## Depends on`,
    depends || "_(none)_",
    `## Complexity`,
    `\`${entry.estimated_complexity}\``,
    "---",
    `<!-- vibonitor-roadmap-id: ${entry.id} -->`,
    `<!-- Managed by scripts/publish-roadmap.ts — do not hand-edit body;` +
      ` source: .vibomonitor/roadmap.yml -->`,
  ];
  return sections.join("\n\n");
}

export function entryLabels(entry: RoadmapEntry): string[] {
  return [
    ROADMAP_LABEL,
    NON_GOAL_LABEL,
    `complexity:${entry.estimated_complexity}`,
  ];
}

function findExisting(entryId: string, pool: IssueSummary[]): IssueSummary | undefined {
  for (const issue of pool) {
    const m = issue.body.match(BODY_MARKER_RE);
    if (m && m[1] === entryId) return issue;
  }
  return undefined;
}

function labelsEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  for (let i = 0; i < sa.length; i += 1) if (sa[i] !== sb[i]) return false;
  return true;
}

export async function publishRoadmap(
  options: PublishRoadmapOptions = {}
): Promise<PublishRoadmapResult> {
  const here = fileURLToPath(import.meta.url);
  const workspaceRoot = options.workspaceRoot ?? path.resolve(path.dirname(here), "..");
  const roadmapPath =
    options.roadmapPath ?? path.join(workspaceRoot, ".vibomonitor", "roadmap.yml");

  const entries = await loadRoadmap(roadmapPath);
  const target = await resolveTargetRepo(workspaceRoot);
  const forceDryRun = options.dryRun === true;
  const mode: "dry-run" | "live" = forceDryRun || !writeEnabled() ? "dry-run" : "live";

  const result: PublishRoadmapResult = {
    mode,
    owner: target.owner,
    repo: target.repo,
    created: 0,
    patched: 0,
    unchanged: 0,
    skipped: [],
    actions: [],
  };

  if (!options.silent) {
    // eslint-disable-next-line no-console
    console.log(
      `[roadmap-publish] mode=${mode} target=${target.owner}/${target.repo} ` +
        `source=${target.source} entries=${entries.length}`
    );
  }

  // Fetch once, classify locally — cheaper than N listIssues calls.
  // In dry-run mode we skip the fetch too (no API calls at all).
  let existing: IssueSummary[] = [];
  if (mode === "live") {
    try {
      existing = await listIssuesByLabel({
        owner: target.owner,
        repo: target.repo,
        label: ROADMAP_LABEL,
        state: "all",
      });
    } catch (err) {
      throw new Error(
        `roadmap-publish: failed to list existing issues: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  for (const entry of entries) {
    const title = renderIssueTitle(entry);
    const body = renderIssueBody(entry);
    const labels = entryLabels(entry);
    const current = findExisting(entry.id, existing);

    if (mode === "dry-run") {
      const willAction = current ? "patch" : "create";
      result.actions.push({ id: entry.id, action: willAction });
      if (willAction === "create") result.created += 1;
      else result.patched += 1;
      if (!options.silent) {
        // eslint-disable-next-line no-console
        console.log(
          `[roadmap-publish] (dry-run) ${willAction} ${entry.id} — "${title}"`
        );
      }
      continue;
    }

    if (!current) {
      try {
        const created = await createIssue({
          owner: target.owner,
          repo: target.repo,
          title,
          body,
          labels,
        });
        result.created += 1;
        result.actions.push({
          id: entry.id,
          action: "create",
          number: created.number,
          htmlUrl: created.htmlUrl,
        });
        if (!options.silent) {
          // eslint-disable-next-line no-console
          console.log(
            `[roadmap-publish] created #${created.number} ${entry.id} — ${created.htmlUrl}`
          );
        }
      } catch (err) {
        result.skipped.push({
          id: entry.id,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
      continue;
    }

    // Existing — only PATCH when the managed fields actually drifted.
    // Title, body, and labels are deterministic from the yaml entry;
    // comparing them locally avoids a wasted API call on no-ops.
    const labelsDrifted = !labelsEqual(current.labels, labels);
    const bodyDrifted = current.body.trim() !== body.trim();
    const titleDrifted = current.title !== title;
    if (!labelsDrifted && !bodyDrifted && !titleDrifted) {
      result.unchanged += 1;
      result.actions.push({
        id: entry.id,
        action: "unchanged",
        number: current.number,
        htmlUrl: current.htmlUrl,
      });
      if (!options.silent) {
        // eslint-disable-next-line no-console
        console.log(
          `[roadmap-publish] unchanged #${current.number} ${entry.id}`
        );
      }
      continue;
    }

    try {
      const patched = await patchIssue({
        owner: target.owner,
        repo: target.repo,
        number: current.number,
        title,
        body,
        labels,
      });
      result.patched += 1;
      result.actions.push({
        id: entry.id,
        action: "patch",
        number: patched.number,
        htmlUrl: patched.htmlUrl,
      });
      if (!options.silent) {
        // eslint-disable-next-line no-console
        console.log(
          `[roadmap-publish] patched #${patched.number} ${entry.id} — ${patched.htmlUrl}`
        );
      }
    } catch (err) {
      result.skipped.push({
        id: entry.id,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (!options.silent) {
    // eslint-disable-next-line no-console
    console.log(
      `[roadmap-publish] done — mode=${mode} created=${result.created} ` +
        `patched=${result.patched} unchanged=${result.unchanged} ` +
        `skipped=${result.skipped.length}`
    );
  }

  return result;
}

function parseArgvFlags(argv: string[]): { dryRun: boolean } {
  let dryRun = false;
  for (const arg of argv.slice(2)) {
    if (arg === "--dry-run") dryRun = true;
  }
  return { dryRun };
}

async function main(): Promise<void> {
  try {
    const { dryRun } = parseArgvFlags(process.argv);
    const result = await publishRoadmap({ dryRun });
    // Exit non-zero when partial failures occurred so CI notices.
    if (result.skipped.length > 0) {
      process.exit(1);
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(
      "[roadmap-publish] failed:",
      err instanceof Error ? err.message : err
    );
    process.exit(2);
  }
}

const invokedPath = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === invokedPath) {
  void main();
}
