/**
 * Vibonitor desktop packaging helper.
 *
 * Reads VIBONITOR_PACKAGE_WITH_NATIVE to select the electron-builder config:
 *   - unset / "0" → electron-builder.yml  (lean: no native rebuild, fast CI)
 *   - "1"          → electron-builder.with-native.yml  (full: rebuilds node-pty + better-sqlite3)
 *
 * Pass any extra electron-builder flags (e.g. "--dir") as process arguments:
 *   node scripts/package.mjs --dir
 *
 * This is the single switch the packaging scripts use so developers never
 * have to pass --config manually — matching the convention documented in
 * electron-builder.yml.
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const cwd = resolve(__dirname, "..");

const useNative = process.env.VIBONITOR_PACKAGE_WITH_NATIVE === "1";
const configFile = useNative
  ? "electron-builder.with-native.yml"
  : "electron-builder.yml";

const configPath = resolve(cwd, configFile);
if (!existsSync(configPath)) {
  process.stderr.write(
    `[desktop/scripts/package.mjs] config not found: ${configPath}\n`
  );
  process.exit(1);
}

const extraArgs = process.argv.slice(2);

process.stdout.write(
  `[desktop/scripts/package.mjs] profile=${useNative ? "with-native" : "lean"} config=${configFile} args=${JSON.stringify(extraArgs)}\n`
);

// Resolve the electron-builder binary from node_modules/.bin rather than
// relying on a global install or PATH shadowing.
const binPath = resolve(cwd, "node_modules", ".bin", "electron-builder");

execFileSync(binPath, ["--config", configFile, ...extraArgs], {
  stdio: "inherit",
  cwd
});
