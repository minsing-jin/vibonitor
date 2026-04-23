/**
 * Typed repository over the roadmap milestones persisted in
 * `.vibomonitor/manifest.yml`.
 *
 * Architecture (per `CLAUDE.md`): roadmap milestones are first-class
 * citizens of the project view — structurally distinct from kanban
 * issues and NOT flattened into them. They live under the
 * `milestones[]` field of the YAML manifest, which is the single
 * source of truth; SQLite is an index/cache mirroring that payload.
 * This repository exposes per-milestone CRUD so the roadmap UI can
 * add, reorder, edit, and delete milestones one at a time without
 * loading and re-serialising the whole manifest every interaction.
 *
 * Storage strategy: scope and roadmap share one cached manifest row
 * per project (see `manifest.repository.ts`). Rather than duplicate
 * storage, this repository composes on top of the manifest repository
 * — milestone writes load the existing manifest, splice the
 * individual milestone into the `milestones[]` array, and upsert the
 * manifest back in place. That keeps the cache single-rooted and
 * matches how the on-disk `manifest.yml` is structured.
 *
 * Sync discipline: roadmap milestones are local-only; they are NOT
 * mirrored to GitHub. The per-issue milestone label on a kanban card
 * is a separate concept that DOES participate in the GitHub sync —
 * that lives on `kanban_issues.milestone`, not here.
 *
 * Key discipline: milestone ids are only unique within a project, so
 * every per-entity read/write consumes a `{ project_tree_node_id, id }`
 * key pair. The `findById` convenience alias takes the same pair in a
 * single object so it can slot into generic CRUD consumers without
 * losing the project scope.
 */

import type { SqlDriver } from "../driver";
import {
  createManifestRepository,
  type ManifestRepository,
} from "./manifest.repository";
import type {
  ManifestData,
  ManifestEntry,
  ManifestMilestoneData,
  RepositoryClock,
  RepositoryListOptions,
  RoadmapMilestone,
  RoadmapMilestoneInsertInput,
  RoadmapMilestoneKey,
  RoadmapMilestoneUpdateInput,
} from "./types";

export interface RoadmapMilestoneRepository {
  /** Shared SQL driver used by every method on this repository. */
  readonly driver: SqlDriver;

  /**
   * Append a milestone to one project's manifest.
   *
   * Throws when the project already has a milestone with the same id.
   * Use {@link upsert} to replace an existing milestone in place.
   */
  insert(input: RoadmapMilestoneInsertInput): Promise<RoadmapMilestone>;

  /**
   * Fetch one milestone by `{ project_tree_node_id, id }`.
   *
   * Returns `undefined` when no manifest entry exists for the project
   * or when the project has no milestone with the given id.
   */
  findById(key: RoadmapMilestoneKey): Promise<RoadmapMilestone | undefined>;

  /** Alias for {@link findById}; included for API parity with the sibling repos. */
  findByKey(key: RoadmapMilestoneKey): Promise<RoadmapMilestone | undefined>;

  /**
   * List every milestone for one project in manifest order.
   *
   * The manifest stores milestones in authoring order (the roadmap UI
   * exposes drag-reorder on top of this list); the repository
   * preserves that order verbatim.
   */
  listByProject(
    projectTreeNodeId: string,
    options?: RepositoryListOptions
  ): Promise<RoadmapMilestone[]>;

  /**
   * List every milestone across every cached project.
   *
   * Results are ordered by project id ASC, then by manifest order
   * within each project. Useful for cross-project roadmap surfaces
   * such as the global status panel.
   */
  list(options?: RepositoryListOptions): Promise<RoadmapMilestone[]>;

  /**
   * Apply a partial patch to one milestone.
   *
   * Passing `null` for `due` or `notes` clears the corresponding
   * optional field. Returns `undefined` when the project has no
   * manifest entry or when the milestone id is not present.
   */
  update(
    key: RoadmapMilestoneKey,
    patch: RoadmapMilestoneUpdateInput
  ): Promise<RoadmapMilestone | undefined>;

  /**
   * Insert or replace one milestone in the project's manifest.
   *
   * When the project has no manifest entry yet, the repository seeds
   * one with empty scope defaults and the supplied milestone.
   */
  upsert(input: RoadmapMilestoneInsertInput): Promise<RoadmapMilestone>;

  /**
   * Delete one milestone. Returns `true` when a milestone was removed,
   * `false` when the project or milestone did not exist.
   */
  delete(key: RoadmapMilestoneKey): Promise<boolean>;
}

export interface CreateRoadmapMilestoneRepositoryOptions {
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

/**
 * Empty scope projection used when seeding a brand-new manifest row
 * for a project that has never had scope filled in. Keeping the
 * defaults in sync with {@link ProjectScopeRepository} matters so the
 * two compose cleanly.
 */
const EMPTY_MANIFEST_BASE: Omit<ManifestData, "milestones"> = {
  version: 1,
  northStar: "",
  principles: [],
  currentFocus: "",
  successMetric: "",
};

/** Create a typed repository over the roadmap-milestone portion of the manifest. */
export function createRoadmapMilestoneRepository(
  driver: SqlDriver,
  options: CreateRoadmapMilestoneRepositoryOptions
): RoadmapMilestoneRepository {
  const manifests =
    options.manifests ?? createManifestRepository(driver, { now: options.now });

  async function findByKey(
    key: RoadmapMilestoneKey
  ): Promise<RoadmapMilestone | undefined> {
    const entry = await manifests.findByProject(key.project_tree_node_id);
    if (!entry) return undefined;
    const milestone = entry.data.milestones.find((m) => m.id === key.id);
    return milestone ? toRoadmapMilestone(entry, milestone) : undefined;
  }

  async function listByProject(
    projectTreeNodeId: string,
    optionsArg?: RepositoryListOptions
  ): Promise<RoadmapMilestone[]> {
    const entry = await manifests.findByProject(projectTreeNodeId);
    if (!entry) return [];
    return paginate(
      entry.data.milestones.map((m) => toRoadmapMilestone(entry, m)),
      optionsArg
    );
  }

  async function list(
    optionsArg?: RepositoryListOptions
  ): Promise<RoadmapMilestone[]> {
    const entries = await manifests.list();
    const all: RoadmapMilestone[] = [];
    for (const entry of entries) {
      for (const milestone of entry.data.milestones) {
        all.push(toRoadmapMilestone(entry, milestone));
      }
    }
    return paginate(all, optionsArg);
  }

  async function insert(
    input: RoadmapMilestoneInsertInput
  ): Promise<RoadmapMilestone> {
    const existing = await manifests.findByProject(input.project_tree_node_id);
    if (existing && existing.data.milestones.some((m) => m.id === input.id)) {
      throw new Error(
        `roadmap milestone "${input.id}" already exists on project "${input.project_tree_node_id}".`
      );
    }

    const newMilestone = milestoneFromInput(input);
    const nextMilestones = existing
      ? [...existing.data.milestones, newMilestone]
      : [newMilestone];
    const saved = await manifests.upsert({
      project_tree_node_id: input.project_tree_node_id,
      data: {
        ...EMPTY_MANIFEST_BASE,
        ...(existing?.data ?? {}),
        milestones: nextMilestones,
      },
      updated_at: input.updated_at,
    });
    const persisted = saved.data.milestones.find((m) => m.id === input.id);
    if (!persisted) {
      throw new Error(
        `Inserted roadmap milestone "${input.id}" was not found after write.`
      );
    }
    return toRoadmapMilestone(saved, persisted);
  }

  async function update(
    key: RoadmapMilestoneKey,
    patch: RoadmapMilestoneUpdateInput
  ): Promise<RoadmapMilestone | undefined> {
    const existing = await manifests.findByProject(key.project_tree_node_id);
    if (!existing) return undefined;

    const index = existing.data.milestones.findIndex((m) => m.id === key.id);
    if (index === -1) return undefined;

    const patched = applyMilestonePatch(existing.data.milestones[index]!, patch);
    // Object spread keeps the original ordering — the UI expects drag-
    // reordered arrays to persist exactly as provided, and in-place
    // patching on an existing index is structurally neutral.
    const nextMilestones = [...existing.data.milestones];
    nextMilestones[index] = patched;

    const saved = await manifests.update(key.project_tree_node_id, {
      data: { ...existing.data, milestones: nextMilestones },
      updated_at: patch.updated_at,
    });
    if (!saved) return undefined;
    const persisted = saved.data.milestones.find((m) => m.id === key.id);
    return persisted ? toRoadmapMilestone(saved, persisted) : undefined;
  }

  async function upsert(
    input: RoadmapMilestoneInsertInput
  ): Promise<RoadmapMilestone> {
    const existing = await manifests.findByProject(input.project_tree_node_id);
    const nextMilestone = milestoneFromInput(input);

    let nextMilestones: ManifestMilestoneData[];
    if (existing) {
      const index = existing.data.milestones.findIndex(
        (m) => m.id === input.id
      );
      if (index === -1) {
        nextMilestones = [...existing.data.milestones, nextMilestone];
      } else {
        nextMilestones = [...existing.data.milestones];
        nextMilestones[index] = nextMilestone;
      }
    } else {
      nextMilestones = [nextMilestone];
    }

    const saved = await manifests.upsert({
      project_tree_node_id: input.project_tree_node_id,
      data: {
        ...EMPTY_MANIFEST_BASE,
        ...(existing?.data ?? {}),
        milestones: nextMilestones,
      },
      updated_at: input.updated_at,
    });
    const persisted = saved.data.milestones.find((m) => m.id === input.id);
    if (!persisted) {
      throw new Error(
        `Upserted roadmap milestone "${input.id}" was not found after write.`
      );
    }
    return toRoadmapMilestone(saved, persisted);
  }

  async function remove(key: RoadmapMilestoneKey): Promise<boolean> {
    const existing = await manifests.findByProject(key.project_tree_node_id);
    if (!existing) return false;
    const nextMilestones = existing.data.milestones.filter(
      (m) => m.id !== key.id
    );
    if (nextMilestones.length === existing.data.milestones.length) {
      return false;
    }
    await manifests.update(key.project_tree_node_id, {
      data: { ...existing.data, milestones: nextMilestones },
    });
    return true;
  }

  return {
    get driver() {
      return driver;
    },
    insert,
    findById: findByKey,
    findByKey,
    listByProject,
    list,
    update,
    upsert,
    delete: remove,
  };
}

/**
 * Project a manifest entry and one of its milestones onto the
 * repository-facing {@link RoadmapMilestone} shape. The returned
 * object copies every optional field so callers can mutate the
 * result without writing back into the cache by accident.
 */
function toRoadmapMilestone(
  entry: ManifestEntry,
  milestone: ManifestMilestoneData
): RoadmapMilestone {
  const projection: RoadmapMilestone = {
    project_tree_node_id: entry.project_tree_node_id,
    id: milestone.id,
    title: milestone.title,
    status: milestone.status,
    updated_at: entry.updated_at,
  };
  if (milestone.due !== undefined) projection.due = milestone.due;
  if (milestone.notes !== undefined) projection.notes = milestone.notes;
  return projection;
}

/** Build a canonical milestone payload from an insert/upsert input. */
function milestoneFromInput(
  input: RoadmapMilestoneInsertInput
): ManifestMilestoneData {
  const milestone: ManifestMilestoneData = {
    id: input.id,
    title: input.title,
    status: input.status,
  };
  if (input.due !== undefined) milestone.due = input.due;
  if (input.notes !== undefined) milestone.notes = input.notes;
  return milestone;
}

/**
 * Apply a patch to an existing milestone, honouring `null` as a
 * signal to clear optional fields.
 */
function applyMilestonePatch(
  existing: ManifestMilestoneData,
  patch: RoadmapMilestoneUpdateInput
): ManifestMilestoneData {
  const next: ManifestMilestoneData = {
    id: existing.id,
    title: patch.title !== undefined ? patch.title : existing.title,
    status: patch.status !== undefined ? patch.status : existing.status,
  };
  if (patch.due === null) {
    // explicit clear
  } else if (patch.due !== undefined) {
    next.due = patch.due;
  } else if (existing.due !== undefined) {
    next.due = existing.due;
  }
  if (patch.notes === null) {
    // explicit clear
  } else if (patch.notes !== undefined) {
    next.notes = patch.notes;
  } else if (existing.notes !== undefined) {
    next.notes = existing.notes;
  }
  return next;
}

/** Apply the shared limit/offset pagination semantics to an in-memory list. */
function paginate<T>(items: T[], options?: RepositoryListOptions): T[] {
  const offset = options?.offset ?? 0;
  const limit = options?.limit;
  if (limit === undefined) return items.slice(offset);
  return items.slice(offset, offset + limit);
}
