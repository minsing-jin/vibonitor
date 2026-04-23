#!/usr/bin/env node
/**
 * Runtime-agnosticism guard for @vibonitor/ui.
 *
 * The shared UI package is consumed identically by apps/web (Next.js 15)
 * and apps/desktop (Electron shell). It must therefore stay *runtime-
 * agnostic*: no Node.js builtins, no Electron APIs, no native-binding
 * dependencies. Anything runtime-specific belongs in @vibonitor/runtime
 * (which exposes feature-detected adapters the UI reaches for at render
 * time — see packages/ui/src/terminal/adapter.ts).
 *
 * This script walks packages/ui/src/ and fails with a non-zero exit code
 * if any .ts / .tsx file imports a forbidden module. It is wired into
 * `pnpm --filter @vibonitor/ui test` so the guard runs alongside normal
 * typechecks in CI.
 *
 * We deliberately keep the scanner plain ESM JavaScript: the UI tsconfig
 * does not include @types/node, and adding a Node-typed test file would
 * punch a hole in the very isolation this guard exists to protect.
 */

import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import * as path from "node:path";

const SRC_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "src"
);

// Forbidden module specifiers. Matched against the string literal inside
// `from "..."` or `require("...")`. Any match is a violation.
const FORBIDDEN_EXACT = new Set([
  // Node.js builtins (unprefixed) — banned to keep the bundle browser-safe.
  "fs",
  "fs/promises",
  "path",
  "os",
  "crypto",
  "child_process",
  "worker_threads",
  "stream",
  "stream/promises",
  "readline",
  "net",
  "dgram",
  "dns",
  "tls",
  "http",
  "https",
  "http2",
  "url",
  "util",
  "zlib",
  "v8",
  "vm",
  "perf_hooks",
  "async_hooks",
  "inspector",
  // Electron surface. Electron is a desktop-only dependency and must
  // never be referenced from the shared UI.
  "electron",
  "electron/main",
  "electron/renderer",
  "electron/common",
  // Native / platform-bound packages owned by @vibonitor/runtime.
  "better-sqlite3",
  "chokidar",
  "fsevents",
  "node-pty",
]);

// Forbidden specifier prefixes. Catches `node:fs`, `node:path`, etc. and
// any submodule imports from the platform-bound packages above.
const FORBIDDEN_PREFIXES = [
  "node:",
  "electron/",
  "better-sqlite3/",
  "chokidar/",
  "fsevents/",
  "node-pty/",
];

// Known-good identifiers that sometimes *look* forbidden but are in fact
// scoped workspace packages or npm modules that happen to share a name
// with a Node builtin. None today; kept as a documented extension point.
const ALLOWLIST = new Set([]);

/**
 * Extract every module specifier referenced by a file. We match the
 * string literal passed to `import`, `import type`, dynamic `import()`,
 * `export ... from`, and `require(...)`. This is a pragmatic regex
 * scan, not a full TS parser — good enough for a guard that fires on
 * accidental `from "fs"` slips.
 */
function extractSpecifiers(source) {
  const out = [];
  const patterns = [
    // import ... from "..."
    // import "..." (side-effect)
    // export ... from "..."
    /(?:^|[;\s{}()[\]])(?:import|export)\s+(?:[^"';]*?from\s+)?["']([^"']+)["']/g,
    // Dynamic `import("...")`
    /\bimport\(\s*["']([^"']+)["']\s*\)/g,
    // require("...") — should not appear in UI code but we look anyway
    /\brequire\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(source)) !== null) {
      out.push(m[1]);
    }
  }
  return out;
}

function isForbidden(specifier) {
  if (ALLOWLIST.has(specifier)) return false;
  if (FORBIDDEN_EXACT.has(specifier)) return true;
  for (const prefix of FORBIDDEN_PREFIXES) {
    if (specifier.startsWith(prefix)) return true;
  }
  return false;
}

async function walk(dir, out) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walk(full, out);
      continue;
    }
    if (entry.isFile() && (full.endsWith(".ts") || full.endsWith(".tsx"))) {
      out.push(full);
    }
  }
}

async function main() {
  const files = [];
  await walk(SRC_ROOT, files);
  if (files.length === 0) {
    console.error(
      `[check-runtime-agnostic] no .ts/.tsx files found under ${SRC_ROOT} — ` +
        "is the src tree empty? Failing loud rather than silently passing."
    );
    process.exit(2);
  }

  const violations = [];
  for (const file of files) {
    const src = await readFile(file, "utf8");
    const specs = extractSpecifiers(src);
    for (const spec of specs) {
      if (isForbidden(spec)) {
        violations.push({ file: path.relative(SRC_ROOT, file), spec });
      }
    }
  }

  if (violations.length > 0) {
    console.error(
      "[check-runtime-agnostic] FAIL — forbidden imports detected in " +
        "@vibonitor/ui. The shared UI package must stay runtime-agnostic so " +
        "both apps/web and apps/desktop can consume it identically.\n"
    );
    for (const v of violations) {
      console.error(`  src/${v.file} — imports "${v.spec}"`);
    }
    console.error(
      "\nIf you need Node.js / Electron capability, expose it through " +
        "@vibonitor/runtime (see packages/runtime/src/contracts/*) and have " +
        "the UI feature-detect the adapter at render time — the terminal " +
        "pane is the canonical example (packages/ui/src/terminal/adapter.ts)."
    );
    process.exit(1);
  }

  console.log(
    `[check-runtime-agnostic] OK — scanned ${files.length} files under ` +
      `packages/ui/src; no forbidden Node.js / Electron imports detected.`
  );
}

main().catch((err) => {
  console.error("[check-runtime-agnostic] guard crashed:", err);
  process.exit(2);
});
