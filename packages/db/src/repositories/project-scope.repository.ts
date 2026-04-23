/**
 * Typed repository over the scope portion of `.vibomonitor/manifest.yml`.
 *
 * Architecture (per `CLAUDE.md`): the on-disk YAML manifest is the
 * single source of truth for project scope (north-star, principles,
 * current focus, success metric) *and* roadmap milestones. SQLite is
 * an index/cache. This repository is the typed CRUD surface for the
 * *scope* portion specifically — the scope editor UI reads and writes
 * here rather than loading the whole manifest every time it needs to
 * tweak one field.
 *
 * Storage strategy: scope and roadmap share one cached manifest row
 * per project (see `manifest.repository.ts`). Rather than duplicate
 * storage, this repository composes on top of the manifest repository
 * and keeps the underlying payload shape canonical: scope edits load
 * the existing manifest, merge the new scope fields, and upsert the
 * manifest back in place. That keeps the cache single-rooted and
 * matches how the on-disk `manifest.yml` is structured.
 *
 * Sync discipline: scope is local-only — it is NOT mirrored to GitHub
 * (only per-issue milestone labels on kanban cards participate in the
 * GitHub sync). This repository therefore has no remote-side concerns.
 */

import type { SqlDriver } from "../driver";
import {
  createManifestRepository,
  type ManifestRepository,
} from "./manifest.repository";
import type {
  ManifestData,
  ManifestEntry,
  ProjectScopeData,
  ProjectScopeEntry,
  ProjectScopeInsertInput,
  ProjectScopeUpdateInput,
  RepositoryClock,
  RepositoryListOptions,
} from "./types";

/**
 * Empty scope projection used when the caller patches a project that
 * has no manifest cache entry yet. The manifest repository seeds the
 * rest of the structure with safe defaults (empty milestones list,
 * empty strings) so scope-only writes never need to know about the
 * roadmap fields.
 */
const EMPTY_SCOPE: ProjectScopeData = {
  version: 1,
  northStar: "",
  principles: [],
  currentFocus: "",
  successMetric: "",
};

export interface ProjectScopeRepository {
  /** Shared SQL driver used by every method on this repository. */
  readonly driver: SqlDriver;

  /**
   * Insert a scope entry for one project.
   *
   * Throws when a manifest entry already exists for the project. Use
   * {@link upsert} when callers want write-or-update semantics, which
   * is the common case for a SSOT-mirroring cache.
   */
  insert(input: ProjectScopeInsertInput): Promise<ProjectScopeEntry>;

  /**
   * Fetch the cached scope for one project.
   *
   * Returns `undefined` when no manifest entry has been written for
   * the project yet. The scope projection always hides milestones
   * behind the typed surface so callers only see the four scope
   * fields.
   */
  findByProject(
    projectTreeNodeId: string
  ): Promise<ProjectScopeEntry | undefined>;

  /** Alias for {@link findByProject}; mirrors the `*Repository.findById` shape. */
  findById(projectTreeNodeId: string): Promise<ProjectScopeEntry | undefined>;

  /**
   * List every cached scope entry, ordered by project id ASC.
   *
   * Roadmap-only manifest entries still surface here with an empty
   * scope payload — the repository deliberately does not hide them,
   * because the scope editor wants to see every project even if the
   * scope fields have not been filled in yet.
   */
  list(options?: RepositoryListOptions): Promise<ProjectScopeEntry[]>;

  /**
   * Apply a partial patch to one scope entry.
   *
   * When the project has no manifest entry yet, the repository seeds
   * one with the provided fields (falling back to empty defaults for
   * the omitted fields). Roadmap milestones on the underlying manifest
   * row are preserved unchanged.
   */
  update(
    projectTreeNodeId: string,
    patch: ProjectScopeUpdateInput
  ): Promise<ProjectScopeEntry | undefined>;

  /**
   * Insert or replace the scope entry for one project.
   *
   * Roadmap milestones on the underlying manifest row are preserved
   * unchanged. Always returns the persisted entry.
   */
  upsert(input: ProjectScopeInsertInput): Promise<ProjectScopeEntry>;

  /**
   * Delete the scope entry for one project.
   *
   * Because scope and roadmap share one manifest row, "deleting" a
   * scope resets it to the empty-defaults shape rather than tearing
   * down the manifest row — a manifest row with empty scope and
   * populated milestones is still meaningful. Returns `true` when an
   * existing entry was cleared, `false` when no entry existed.
   */
  delete(projectTreeNodeId: string): Promise<boolean>;
}

export interface CreateProjectScopeRepositoryOptions {
  /** Clock used for default timestamp fields. */
  now: RepositoryClock;
  /**
   * Optional pre-built manifest repository to compose on top of. When
   * omitted, the factory creates a fresh one over the same driver and
   * clock. Passing the shared repository keeps transaction semantics
   * consistent across the registry.
   */
  manifests?: ManifestRepository;
}

/** Create a typed repository over the scope portion of the manifest. */
export function createProjectScopeRepository(
  driver: SqlDriver,
  options: CreateProjectScopeRepositoryOptions
): ProjectScopeRepository {
  const manifests =
    options.manifests ?? createManifestRepository(driver, { now: options.now });

  async function findByProject(
    projectTreeNodeId: string
  ): Promise<ProjectScopeEntry | undefined> {
    const entry = await manifests.findByProject(projectTreeNodeId);
    return entry ? projectScopeFromManifest(entry) : undefined;
  }

  async function list(
    optionsArg?: RepositoryListOptions
  ): Promise<ProjectScopeEntry[]> {
    const entries = await manifests.list(optionsArg);
    return entries.map(projectScopeFromManifest);
  }

  async function insert(
    input: ProjectScopeInsertInput
  ): Promise<ProjectScopeEntry> {
    const manifest = await manifests.insert({
      project_tree_node_id: input.project_tree_node_id,
      data: mergeScopeIntoManifest(undefined, input.data),
      updated_at: input.updated_at,
    });
    return projectScopeFromManifest(manifest);
  }

  async function update(
    projectTreeNodeId: string,
    patch: ProjectScopeUpdateInput
  ): Promise<ProjectScopeEntry | undefined> {
    const existing = await manifests.findByProject(projectTreeNodeId);
    const nextScope = mergeScopePatch(
      existing ? scopeFromManifest(existing.data) : EMPTY_SCOPE,
      patch
    );

    if (!existing) {
      // Seed a fresh manifest row only when the caller actually
      // supplied scope content. A pure timestamp patch on a missing
      // entry is a phantom write — surface the miss instead.
      if (!hasScopeContent(patch)) return undefined;
      const seeded = await manifests.insert({
        project_tree_node_id: projectTreeNodeId,
        data: mergeScopeIntoManifest(undefined, nextScope),
        updated_at: patch.updated_at,
      });
      return projectScopeFromManifest(seeded);
    }

    const updated = await manifests.update(projectTreeNodeId, {
      data: mergeScopeIntoManifest(existing.data, nextScope),
      updated_at: patch.updated_at,
    });
    return updated ? projectScopeFromManifest(updated) : undefined;
  }

  async function upsert(
    input: ProjectScopeInsertInput
  ): Promise<ProjectScopeEntry> {
    const existing = await manifests.findByProject(input.project_tree_node_id);
    const manifest = await manifests.upsert({
      project_tree_node_id: input.project_tree_node_id,
      data: mergeScopeIntoManifest(existing?.data, input.data),
      updated_at: input.updated_at,
    });
    return projectScopeFromManifest(manifest);
  }

  async function remove(projectTreeNodeId: string): Promise<boolean> {
    const existing = await manifests.findByProject(projectTreeNodeId);
    if (!existing) return false;
    await manifests.update(projectTreeNodeId, {
      data: mergeScopeIntoManifest(existing.data, EMPTY_SCOPE),
    });
    return true;
  }

  return {
    get driver() {
      return driver;
    },
    insert,
    findByProject,
    findById: findByProject,
    list,
    update,
    upsert,
    delete: remove,
  };
}

/** Project a full manifest entry onto its scope-only view. */
function projectScopeFromManifest(entry: ManifestEntry): ProjectScopeEntry {
  return {
    project_tree_node_id: entry.project_tree_node_id,
    data: scopeFromManifest(entry.data),
    updated_at: entry.updated_at,
  };
}

/** Extract the scope fields from a full manifest payload. */
function scopeFromManifest(data: ManifestData): ProjectScopeData {
  return {
    version: 1,
    northStar: data.northStar,
    principles: [...data.principles],
    currentFocus: data.currentFocus,
    successMetric: data.successMetric,
  };
}

/**
 * Merge a scope payload into an existing manifest (preserving
 * milestones) or seed a fresh manifest with empty milestones.
 */
function mergeScopeIntoManifest(
  existing: ManifestData | undefined,
  scope: ProjectScopeData
): ManifestData {
  return {
    version: 1,
    northStar: scope.northStar,
    principles: [...scope.principles],
    currentFocus: scope.currentFocus,
    successMetric: scope.successMetric,
    milestones: existing ? [...existing.milestones] : [],
  };
}

/** Apply a scope patch against a baseline scope, preserving omitted fields. */
function mergeScopePatch(
  base: ProjectScopeData,
  patch: ProjectScopeUpdateInput
): ProjectScopeData {
  return {
    version: 1,
    northStar: patch.northStar !== undefined ? patch.northStar : base.northStar,
    principles:
      patch.principles !== undefined
        ? [...patch.principles]
        : [...base.principles],
    currentFocus:
      patch.currentFocus !== undefined ? patch.currentFocus : base.currentFocus,
    successMetric:
      patch.successMetric !== undefined
        ? patch.successMetric
        : base.successMetric,
  };
}

/**
 * Whether a patch supplies at least one scope field (distinct from a
 * bare timestamp refresh). Used on the missing-entry branch of
 * {@link update} to decide whether to seed a new manifest row.
 */
function hasScopeContent(patch: ProjectScopeUpdateInput): boolean {
  return (
    patch.northStar !== undefined ||
    patch.principles !== undefined ||
    patch.currentFocus !== undefined ||
    patch.successMetric !== undefined
  );
}
