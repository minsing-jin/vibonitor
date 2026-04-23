/**
 * Shared feature-outcome fingerprints for the cross-runtime parity matrix.
 *
 * A "fingerprint" is a normalized, deterministic projection of the shape
 * the UI consumes for a given feature. It strips every value that can
 * legitimately differ between two runs — generated ids, wall-clock
 * timestamps, the project slug itself — so that two fingerprints
 * produced by identical logical operations compare byte-for-byte equal.
 *
 * Why this lives under `tests/parity/shared/`:
 *   - The parity-matrix Playwright project only picks up `*.spec.ts`
 *     files (`testMatch: /parity\/.*\.spec\.ts$/`), so helpers in a
 *     subfolder without that suffix are never executed as tests.
 *   - Placing them alongside the specs keeps the "shared test module"
 *     semantics — one normalisation contract, imported from every
 *     parity spec, so a contract drift fails a single well-scoped
 *     assertion rather than a distant expectation somewhere else.
 *
 * The fingerprints are intentionally shallow: we only capture fields
 * the MVP UX actually surfaces today. Broadening the captured fields
 * is cheap — extend the `*Fingerprint` record types and update the
 * mapper — but we keep the surface tight so parity drift in an
 * unrelated field does not spuriously red-line the suite.
 */
import type { APIRequestContext } from "@playwright/test";

/**
 * Shape produced by `/api/vibo/tree` after normalising away volatile
 * fields. `parent_id` is preserved because sidebar hierarchy is a
 * structural invariant; `id` becomes "<label>:root" when the caller
 * pins a label so two runtimes can compare their seeded project
 * sub-trees without caring about the concrete id.
 */
export interface TreeNodeFingerprint {
  id: string;
  parentId: string | null;
  kind: string;
  title: string;
  /** Depth in the tree relative to the seed root (0 for the root). */
  depth: number;
  /** Stable child ordering used for structural comparison. */
  childrenIds: string[];
}

export interface KanbanIssueFingerprint {
  /** Logical ordinal of the card within the seeded project. */
  ordinal: number;
  title: string;
  status: string;
  /** Presence-only check for body — two runtimes may stamp different
   *  timestamps in the body, but both MUST populate it. */
  hasBody: boolean;
}

export interface DailyNoteFingerprint {
  date: string;
  /** Whether the aggregate endpoint is returning the envelope the UI
   *  hydrates from. True iff `sections.date` echoed the caller's date. */
  hasDateEcho: boolean;
  /** Keys that must always be arrays per the API contract. */
  kanbanMovesIsArray: boolean;
  terminalActivityIsArray: boolean;
  /** githubActivity is nullable (blank workspace / missing PAT), so
   *  we capture the nullability rather than the payload. */
  githubActivityNullable: boolean;
}

export interface FeatureFingerprint {
  tree: TreeNodeFingerprint[];
  kanban: KanbanIssueFingerprint[];
  dailyNote: DailyNoteFingerprint;
}

/**
 * Arguments for a single fingerprint capture. Callers provide the
 * project id they seeded against plus a label that stabilises ids in
 * the normalised payload — two runtimes can then produce fingerprints
 * that differ only in that label.
 */
export interface CaptureFingerprintOptions {
  request: APIRequestContext;
  projectId: string;
  /** ISO date string the daily-note aggregate should be tested for. */
  date: string;
}

/**
 * Capture the current state of `/api/vibo/tree` and extract the subtree
 * rooted at `projectId`, normalising ids relative to the root so that
 * two differently-named projects still fingerprint-match.
 */
export async function captureTreeFingerprint(
  options: CaptureFingerprintOptions
): Promise<TreeNodeFingerprint[]> {
  const res = await options.request.get("/api/vibo/tree", {
    headers: { "cache-control": "no-store" },
  });
  if (!res.ok()) {
    throw new Error(
      `captureTreeFingerprint: GET /api/vibo/tree → ${res.status()} ${await res.text()}`
    );
  }
  const body = (await res.json()) as {
    ok: boolean;
    nodes: Array<{
      id: string;
      parent_id: string | null;
      kind: string;
      title: string;
      path: string;
      position: number;
    }>;
    message?: string;
  };
  if (!body.ok) {
    throw new Error(
      `captureTreeFingerprint: body ok=false (${body.message ?? ""})`
    );
  }

  // Build id→node + children map.
  const byId = new Map<string, (typeof body.nodes)[number]>();
  for (const n of body.nodes) byId.set(n.id, n);
  const childrenOf = new Map<string | null, string[]>();
  for (const n of body.nodes) {
    const list = childrenOf.get(n.parent_id) ?? [];
    list.push(n.id);
    childrenOf.set(n.parent_id, list);
  }
  // Stable ordering: by position, then by id.
  for (const list of childrenOf.values()) {
    list.sort((a, b) => {
      const pa = byId.get(a)?.position ?? 0;
      const pb = byId.get(b)?.position ?? 0;
      return pa - pb || (a < b ? -1 : 1);
    });
  }

  // Walk only the subtree under `projectId`.
  const out: TreeNodeFingerprint[] = [];
  const root = byId.get(options.projectId);
  if (!root) return out;

  const idRemap = new Map<string, string>();
  idRemap.set(root.id, "<root>");
  const queue: Array<{ node: (typeof body.nodes)[number]; depth: number }> = [
    { node: root, depth: 0 },
  ];
  while (queue.length > 0) {
    const { node, depth } = queue.shift()!;
    const children = (childrenOf.get(node.id) ?? []).filter((c) =>
      byId.has(c)
    );
    // Remap child ids to logical labels — `<root>/c0`, `<root>/c0/c1`, ...
    const remappedChildren = children.map((childId, i) => {
      const logical = `${idRemap.get(node.id) ?? node.id}/c${i}`;
      idRemap.set(childId, logical);
      return logical;
    });
    out.push({
      id: idRemap.get(node.id) ?? node.id,
      parentId:
        node.parent_id === null ? null : idRemap.get(node.parent_id) ?? null,
      kind: node.kind,
      title: node.title,
      depth,
      childrenIds: remappedChildren,
    });
    for (const childId of children) {
      const childNode = byId.get(childId);
      if (childNode) queue.push({ node: childNode, depth: depth + 1 });
    }
  }
  return out;
}

/**
 * Capture the kanban issue list for `projectId` and normalise it into
 * a fingerprint: a stable ordinal, the title, the status, and a
 * presence-only flag for the body field (whose contents are allowed
 * to differ — they carry free-text that seed helpers stamp with a
 * timestamp).
 */
export async function captureKanbanFingerprint(
  options: CaptureFingerprintOptions
): Promise<KanbanIssueFingerprint[]> {
  const res = await options.request.get(
    `/api/vibo/kanban/project/${encodeURIComponent(options.projectId)}`,
    { headers: { "cache-control": "no-store" } }
  );
  if (!res.ok()) {
    throw new Error(
      `captureKanbanFingerprint: GET /api/vibo/kanban/project/${options.projectId} → ${res.status()} ${await res.text()}`
    );
  }
  const body = (await res.json()) as {
    ok: boolean;
    issues: Array<{
      id: string;
      title: string;
      body: string | null;
      status: string;
      created_at: string;
    }>;
    message?: string;
  };
  if (!body.ok) {
    throw new Error(
      `captureKanbanFingerprint: body ok=false (${body.message ?? ""})`
    );
  }
  // Stable order: by created_at ASC, then title for equal-time inserts.
  const sorted = [...body.issues].sort(
    (a, b) =>
      (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0) ||
      (a.title < b.title ? -1 : a.title > b.title ? 1 : 0)
  );
  return sorted.map((issue, ordinal) => ({
    ordinal,
    title: issue.title,
    status: issue.status,
    hasBody: typeof issue.body === "string" && issue.body.length > 0,
  }));
}

/**
 * Capture the daily-note aggregate envelope and reduce it to presence /
 * shape flags. The actual list contents depend on when the test ran
 * (kanban moves in the last 24h, etc.), so we only fingerprint the
 * invariants the API contract guarantees regardless of runtime.
 */
export async function captureDailyNoteFingerprint(
  options: Omit<CaptureFingerprintOptions, "projectId">
): Promise<DailyNoteFingerprint> {
  const res = await options.request.get(
    `/api/vibo/daily-note/aggregate?date=${encodeURIComponent(options.date)}`,
    { headers: { "cache-control": "no-store" } }
  );
  if (!res.ok()) {
    throw new Error(
      `captureDailyNoteFingerprint: GET /api/vibo/daily-note/aggregate?date=${options.date} → ${res.status()} ${await res.text()}`
    );
  }
  const body = (await res.json()) as {
    ok: boolean;
    sections?: {
      date?: string;
      kanbanMoves?: unknown;
      terminalActivity?: unknown;
      githubActivity?: unknown;
    };
    message?: string;
  };
  if (!body.ok) {
    throw new Error(
      `captureDailyNoteFingerprint: body ok=false (${body.message ?? ""})`
    );
  }

  return {
    date: options.date,
    hasDateEcho: body.sections?.date === options.date,
    kanbanMovesIsArray: Array.isArray(body.sections?.kanbanMoves),
    terminalActivityIsArray: Array.isArray(body.sections?.terminalActivity),
    githubActivityNullable:
      body.sections?.githubActivity === null ||
      typeof body.sections?.githubActivity === "object",
  };
}

/**
 * One-shot helper: capture all three fingerprints for a given runtime
 * seed. Wraps the individual captures so the parity spec bodies read
 * `captureFeatureFingerprint(request, { projectId, date })` instead of
 * threading three separate calls.
 */
export async function captureFeatureFingerprint(
  options: CaptureFingerprintOptions
): Promise<FeatureFingerprint> {
  const [tree, kanban, dailyNote] = await Promise.all([
    captureTreeFingerprint(options),
    captureKanbanFingerprint(options),
    captureDailyNoteFingerprint({ request: options.request, date: options.date }),
  ]);
  return { tree, kanban, dailyNote };
}

/**
 * Strip title-level substrings that differ per-runtime by design
 * (e.g. "E2E Web Parity" vs "E2E Desktop Parity"). The parity-matrix
 * spec reuses this so two fingerprints that differ only in the
 * runtime-identifying title can still be compared for structural
 * equality.
 */
export function normaliseRuntimeTitles(
  fingerprint: FeatureFingerprint,
  runtimes: readonly string[]
): FeatureFingerprint {
  const pattern = new RegExp(
    `\\b(?:${runtimes.map((r) => r.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`,
    "gi"
  );
  const stripTitle = (s: string) => s.replace(pattern, "<runtime>").trim();
  return {
    tree: fingerprint.tree.map((n) => ({ ...n, title: stripTitle(n.title) })),
    kanban: fingerprint.kanban.map((i) => ({
      ...i,
      title: stripTitle(i.title),
    })),
    dailyNote: fingerprint.dailyNote,
  };
}
