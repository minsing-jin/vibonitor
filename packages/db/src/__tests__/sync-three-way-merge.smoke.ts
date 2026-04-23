/**
 * Smoke test for the 3-way merge helpers.
 *
 * Run with `pnpm --filter @vibonitor/db exec tsx src/__tests__/sync-three-way-merge.smoke.ts`.
 *
 * This is not wired into the package `test` script by default so that
 * the file lives alongside its kin without changing the existing
 * migrator/connection/repositories smoke gate.
 */

import * as assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import {
  buildThreeWayTriple,
  buildThreeWayTripleFromDisk,
  canonicalize,
  hashContent,
  readBaseSnapshot,
  summarizeDiff,
  writeBaseSnapshot,
} from "../sync/three-way-merge";

function assertEq<T>(label: string, actual: T, expected: T): void {
  try {
    assert.deepStrictEqual(actual, expected);
    console.log(`  ok  ${label}`);
  } catch (err) {
    console.error(`  FAIL ${label}:`, err);
    process.exitCode = 1;
  }
}

async function main() {
  console.log("three-way-merge smoke:");

  // canonicalize normalizes line endings + trailing newline.
  assertEq("canonicalize CRLF", canonicalize("a\r\nb"), "a\nb\n");
  assertEq("canonicalize empty", canonicalize(""), "");
  assertEq("canonicalize preserves trailing newline", canonicalize("a\n"), "a\n");

  // hashContent returns stable hex.
  const h1 = hashContent("hello");
  const h2 = hashContent("hello");
  assertEq("hash is stable", h1, h2);

  // clean: no dirty flags.
  const clean = buildThreeWayTriple({ local: "x", base: "x", remote: "x" });
  assertEq("clean localDirty", clean.localDirty, false);
  assertEq("clean remoteDirty", clean.remoteDirty, false);
  assertEq("clean isConflict", clean.isConflict, false);

  // local-only: no conflict, only local dirty.
  const local = buildThreeWayTriple({ local: "y", base: "x", remote: "x" });
  assertEq("local dirty localDirty", local.localDirty, true);
  assertEq("local dirty remoteDirty", local.remoteDirty, false);
  assertEq("local dirty isConflict", local.isConflict, false);

  // conflict.
  const c = buildThreeWayTriple({ local: "A", base: "x", remote: "B" });
  assertEq("conflict localDirty", c.localDirty, true);
  assertEq("conflict remoteDirty", c.remoteDirty, true);
  assertEq("conflict isConflict", c.isConflict, true);

  // base snapshot roundtrip.
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "vibonitor-sync-"));
  try {
    await writeBaseSnapshot(tmp, "entity-1", "first\nsecond");
    const back = await readBaseSnapshot(tmp, "entity-1", "");
    assertEq("base snapshot roundtrip", back, "first\nsecond\n");

    const triple = await buildThreeWayTripleFromDisk({
      projectRoot: tmp,
      entityId: "entity-1",
      local: "first\nchanged",
      remote: "first\nsecond",
    });
    assertEq("loaded base localDirty", triple.localDirty, true);
    assertEq("loaded base remoteDirty", triple.remoteDirty, false);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }

  // summarizeDiff is deterministic.
  const d = summarizeDiff("a\nb\nc", "a\nX\nc");
  assertEq(
    "summarizeDiff",
    d,
    ["  a", "- b", "+ X", "  c", "  "].join("\n")
  );

  console.log("three-way-merge smoke: done.");
}

main().catch((err) => {
  console.error("smoke test crashed:", err);
  process.exit(1);
});
