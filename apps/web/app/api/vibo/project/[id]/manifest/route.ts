/**
 * GET / PUT /api/vibo/project/[id]/manifest
 *
 * Read or persist the `.vibomonitor/manifest.yml` for one project.
 * This is the only write path for the Scope/Roadmap view (seed gap
 * A: scope is never synced to GitHub, only the YAML file is touched).
 *
 * Resolution strategy for the target manifest path:
 *   1. Look up `projectId` in `data/projects.ts` (the `vibo.config.json`
 *      registry is the SSOT for project→repo mapping).
 *   2. If the entry declares `localPath`, treat it as the project's
 *      repo root and compose `<repoRoot>/<manifestPath>`.
 *   3. Otherwise, assume the monorepo itself is the project repo —
 *      this is correct for the bootstrap case where `id === "vibonitor"`.
 *
 * Writes are gated by `VIBO_WRITE_ENABLED`; a dry-run response echoes
 * the YAML without touching disk so the UI can still confirm the
 * Save round-trip.
 */

import { NextResponse } from "next/server";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import yaml from "js-yaml";
import { ManifestSchema, type Manifest } from "@vibonitor/core";
import { isLocalWriteEnabled } from "../../../../../../lib/write-flags";

export const runtime = "nodejs";

interface RouteParams {
  params: Promise<{ id: string }>;
}

interface ProjectEntry {
  id: string;
  localPath?: string;
  manifestPath: string;
}

function resolveWorkspaceRoot(): string {
  return path.resolve(process.cwd(), "..", "..");
}

async function resolveProjectManifestPath(projectId: string): Promise<{
  abs: string;
  relative: string;
  project: ProjectEntry | null;
}> {
  const workspaceRoot = resolveWorkspaceRoot();
  // Dynamic import keeps the projects module out of the non-project
  // code path. The registry now ships through `@vibonitor/core`
  // (see `packages/core/src/data/projects.ts`).
  const mod = (await import("@vibonitor/core/data/projects")) as {
    projectsById?: Record<string, ProjectEntry>;
  };
  const entry = mod.projectsById?.[projectId] ?? null;
  const manifestRelative = entry?.manifestPath ?? ".vibomonitor/manifest.yml";

  // `localPath` is optional — when absent, assume the calling monorepo
  // IS the project's repo. Relative `localPath` values are resolved
  // against the monorepo root for consistency with existing CLI
  // semantics (see `cli/vibo.ts`).
  let repoRoot = workspaceRoot;
  if (entry?.localPath) {
    repoRoot = path.isAbsolute(entry.localPath)
      ? entry.localPath
      : path.resolve(workspaceRoot, entry.localPath);
  }
  const abs = path.resolve(repoRoot, manifestRelative);
  // Belt-and-suspenders traversal guard: if the composed path does
  // not start with the resolved repoRoot we refuse the request.
  if (!abs.startsWith(repoRoot + path.sep) && abs !== repoRoot) {
    throw new Error(`manifest path escapes repo root: ${abs}`);
  }
  return { abs, relative: manifestRelative, project: entry };
}

function defaultManifest(): Manifest {
  return {
    version: 1,
    northStar: "",
    principles: [],
    currentFocus: "",
    successMetric: "",
    milestones: [],
  };
}

export async function GET(_: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    if (!id) {
      return NextResponse.json(
        { ok: false, message: "project id required" },
        { status: 400 }
      );
    }
    const { abs, relative, project } = await resolveProjectManifestPath(id);
    let raw: string | null = null;
    try {
      raw = await readFile(abs, "utf-8");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") throw err;
    }

    if (raw === null) {
      // Surface the empty manifest so the UI can render the editor
      // without a 404 dance — a Save will create the file.
      return NextResponse.json({
        ok: true,
        manifest: defaultManifest(),
        path: relative,
        project: project ? { id: project.id } : null,
        exists: false,
      });
    }

    let parsed: unknown = {};
    try {
      parsed = (yaml.load(raw) ?? {}) as unknown;
    } catch (err) {
      return NextResponse.json(
        { ok: false, message: `yaml parse error: ${(err as Error).message}` },
        { status: 500 }
      );
    }

    // Merge with defaults so legacy manifests missing newer fields
    // (e.g. `successMetric`) round-trip cleanly through zod's schema.
    const withDefaults = { ...defaultManifest(), ...(parsed as Record<string, unknown>) };
    const manifestResult = ManifestSchema.safeParse(withDefaults);
    if (!manifestResult.success) {
      return NextResponse.json(
        {
          ok: false,
          message: `manifest validation failed: ${manifestResult.error.issues
            .map((i) => i.message)
            .join("; ")}`,
        },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      manifest: manifestResult.data,
      path: relative,
      project: project ? { id: project.id } : null,
      exists: true,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, message }, { status: 500 });
  }
}

interface PutBody {
  manifest?: unknown;
}

export async function PUT(req: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    if (!id) {
      return NextResponse.json(
        { ok: false, message: "project id required" },
        { status: 400 }
      );
    }

    let body: PutBody;
    try {
      body = (await req.json()) as PutBody;
    } catch {
      return NextResponse.json(
        { ok: false, message: "invalid JSON body" },
        { status: 400 }
      );
    }

    const manifestResult = ManifestSchema.safeParse(body.manifest);
    if (!manifestResult.success) {
      return NextResponse.json(
        {
          ok: false,
          message: `invalid manifest: ${manifestResult.error.issues
            .map((i) => i.message)
            .join("; ")}`,
        },
        { status: 400 }
      );
    }

    const { abs, relative } = await resolveProjectManifestPath(id);
    const yamlText = yaml.dump(manifestResult.data, {
      noRefs: true,
      sortKeys: false,
      lineWidth: 120,
    });

    if (!isLocalWriteEnabled()) {
      return NextResponse.json({
        ok: true,
        mode: "dry-run",
        path: relative,
        yaml: yamlText,
      });
    }

    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, yamlText, "utf-8");
    return NextResponse.json({ ok: true, mode: "write", path: relative });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, message }, { status: 500 });
  }
}
