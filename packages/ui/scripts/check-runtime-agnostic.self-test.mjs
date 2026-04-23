#!/usr/bin/env node
/**
 * Meta-test for the runtime-agnosticism guard.
 *
 * A guard whose regex silently fails to match anything is indistinguishable
 * from a clean tree. We defend against that by writing a handful of temp
 * fixtures with *known-bad* specifiers, running the guard against that
 * temp directory, and asserting it exits non-zero. Then we do the same
 * with a *known-good* fixture and assert it exits zero.
 *
 * The fixtures live in a tmp directory and are torn down on exit — nothing
 * is written to `src/`, so the main guard's real scan is unaffected.
 */

import { mkdtemp, mkdir, writeFile, rm, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GUARD = path.join(HERE, "check-runtime-agnostic.mjs");

// Harness runs the guard inside a throwaway "packages/ui" layout where
// scripts/check-runtime-agnostic.mjs is a copy of the real guard and
// src/ holds the fixture we want to test.
async function runGuardAgainst(fixtureFiles) {
  const tmp = await mkdtemp(path.join(tmpdir(), "vibonitor-ui-guard-"));
  try {
    const scriptsDir = path.join(tmp, "scripts");
    const srcDir = path.join(tmp, "src");
    await mkdir(scriptsDir, { recursive: true });
    await mkdir(srcDir, { recursive: true });
    await cp(GUARD, path.join(scriptsDir, "check-runtime-agnostic.mjs"));
    for (const [relPath, contents] of Object.entries(fixtureFiles)) {
      const full = path.join(srcDir, relPath);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, contents, "utf8");
    }
    const result = spawnSync(
      process.execPath,
      [path.join(scriptsDir, "check-runtime-agnostic.mjs")],
      { encoding: "utf8" }
    );
    return {
      status: result.status,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

function assert(cond, msg) {
  if (!cond) {
    console.error(`[guard self-test] ASSERT FAIL — ${msg}`);
    process.exit(1);
  }
}

async function main() {
  // Clean fixture — imports only React and workspace packages. Must pass.
  const clean = await runGuardAgainst({
    "Button.tsx":
      'import * as React from "react";\nimport { cn } from "@vibonitor/ui/cn";\nexport const Button = () => React.createElement("button");\n',
  });
  assert(
    clean.status === 0,
    `clean fixture should exit 0, got ${clean.status}\nstdout: ${clean.stdout}\nstderr: ${clean.stderr}`
  );

  // Each forbidden spec below is its own fixture — a single slip must be
  // enough to fire the guard.
  const FORBIDDEN_SAMPLES = [
    'import fs from "fs";',
    'import * as path from "node:path";',
    'import { BrowserWindow } from "electron";',
    'import { ipcRenderer } from "electron/renderer";',
    'import Database from "better-sqlite3";',
    'import chokidar from "chokidar";',
    'import pty from "node-pty";',
    'const os = require("os");',
    'const dyn = import("node:crypto");',
  ];

  for (const sample of FORBIDDEN_SAMPLES) {
    const dirty = await runGuardAgainst({
      "offender.ts":
        sample + "\nexport const noop = () => null;\n",
    });
    assert(
      dirty.status !== 0,
      `forbidden sample should fail guard but passed: ${JSON.stringify(sample)}\nstdout: ${dirty.stdout}\nstderr: ${dirty.stderr}`
    );
    assert(
      /forbidden imports detected/i.test(dirty.stderr),
      `guard failure message missing for sample ${JSON.stringify(sample)}\nstderr: ${dirty.stderr}`
    );
  }

  // Empty src tree must also fail — a guard that silently passes on an
  // empty scan is worse than no guard at all.
  const empty = await runGuardAgainst({});
  assert(
    empty.status !== 0,
    `empty src tree should fail guard but passed (status=${empty.status})`
  );

  console.log(
    `[guard self-test] OK — guard correctly rejects ${FORBIDDEN_SAMPLES.length} forbidden samples + empty tree, and accepts clean fixture.`
  );
}

main().catch((err) => {
  console.error("[guard self-test] crashed:", err);
  process.exit(2);
});
