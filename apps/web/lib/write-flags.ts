/**
 * Per-scope write-enable flags.
 *
 * Legacy behaviour: a single `VIBO_WRITE_ENABLED` env var gated every
 * write — filesystem mutations (daily notes, manifest YAML) AND GitHub
 * PATCH traffic. Finding #8 in the batch-D gap list split that gate
 * because local writes are usually safe by default, while GitHub
 * mutations need an explicit opt-in so a slip in a terminal does not
 * nuke a production issue.
 *
 * The rules:
 *   - `VIBO_LOCAL_WRITE_ENABLED` governs on-disk writes under
 *     `.vibomonitor/*`. Defaults to **true** — the common case is "yes,
 *     save my daily note".
 *   - `VIBO_GITHUB_WRITE_ENABLED` governs GitHub PATCH/PUT traffic.
 *     Defaults to **false** — opt-in only.
 *   - `VIBO_WRITE_ENABLED` is honored as a legacy back-compat override.
 *     When it is *explicitly* set (to "true" or "false"), it wins for
 *     both scopes. When it is unset, the new per-scope flags apply.
 *
 * Dry-run semantics: callers MUST call `isLocalWriteEnabled()` before
 * writing to disk (or `isGithubWriteEnabled()` before pushing to
 * GitHub) and return an equivalent dry-run payload when the flag is
 * false, so the UI keeps rendering success without side effects.
 */

function readBool(name: string): boolean | undefined {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes") {
    return true;
  }
  if (normalized === "false" || normalized === "0" || normalized === "no" || normalized === "") {
    return false;
  }
  return undefined;
}

/**
 * Whether writes that touch the local filesystem (daily notes,
 * manifest YAML, base snapshots) are allowed.
 */
export function isLocalWriteEnabled(): boolean {
  const legacy = readBool("VIBO_WRITE_ENABLED");
  if (legacy !== undefined) return legacy;
  const flag = readBool("VIBO_LOCAL_WRITE_ENABLED");
  // Default true: the common case is "save my work".
  return flag ?? true;
}

/**
 * Whether writes that mutate GitHub (issue PATCH, commit PUT) are
 * allowed. Defaults to false — writers must opt in explicitly to
 * avoid accidental production-issue clobbers.
 */
export function isGithubWriteEnabled(): boolean {
  const legacy = readBool("VIBO_WRITE_ENABLED");
  if (legacy !== undefined) return legacy;
  const flag = readBool("VIBO_GITHUB_WRITE_ENABLED");
  return flag ?? false;
}

/**
 * Back-compat helper for older call sites. Prefer the scope-specific
 * functions above — this one exists so legacy code paths can be
 * migrated incrementally.
 */
export function isLegacyWriteEnabled(): boolean {
  return isLocalWriteEnabled() || isGithubWriteEnabled();
}
