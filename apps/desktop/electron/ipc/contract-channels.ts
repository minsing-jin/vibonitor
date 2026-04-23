/**
 * Runtime-side mirror of the canonical IPC channel names declared in
 * `@vibonitor/runtime/contracts`.
 *
 * Why duplicate? The main process is compiled to CommonJS (see
 * `tsconfig.main.json`), while the runtime package is shipped as ESM
 * TypeScript sources that the web bundler transpiles at build time. The
 * desktop main process has no bundler in the pipeline, so importing a
 * *value* from the runtime package would require an extra compile step
 * we are deliberately avoiding in this sub-AC.
 *
 * Types from the contract are safely `import type`-able (TypeScript
 * erases them), so the handlers continue to reference the shared types
 * directly — only the small string constant tables below are mirrored.
 *
 * ⚠️ SYNC DISCIPLINE: if you add/rename a channel in
 *    `packages/runtime/src/contracts/fs.ts` or `.../terminal.ts`, update
 *    this mirror in the same commit. A smoke test at the bottom of the
 *    handler module verifies the mirror matches the renderer adapter's
 *    expectations via runtime equality checks (see tests).
 */

export const FsIpcChannels = Object.freeze({
  workspaceRoot: "runtime/fs.workspaceRoot",
  readFile: "runtime/fs.readFile",
  readFileBytes: "runtime/fs.readFileBytes",
  writeFile: "runtime/fs.writeFile",
  exists: "runtime/fs.exists",
  stat: "runtime/fs.stat",
  readDir: "runtime/fs.readDir",
  mkdirp: "runtime/fs.mkdirp",
  remove: "runtime/fs.remove",
  move: "runtime/fs.move",
  watchStart: "runtime/fs.watchStart",
  watchStop: "runtime/fs.watchStop",
  watchEvent: "runtime/fs.watchEvent"
} as const);

export const TerminalIpcChannels = Object.freeze({
  spawn: "runtime/terminal.spawn",
  list: "runtime/terminal.list",
  attach: "runtime/terminal.attach",
  destroy: "runtime/terminal.destroy",
  write: "runtime/terminal.write",
  resize: "runtime/terminal.resize",
  kill: "runtime/terminal.kill",
  scrollback: "runtime/terminal.scrollback",
  detach: "runtime/terminal.detach",
  dataEvent: "runtime/terminal.data",
  exitEvent: "runtime/terminal.exit"
} as const);

export const PtyIpcChannels = Object.freeze({
  create: "pty:create",
  write: "pty:write",
  resize: "pty:resize",
  kill: "pty:kill",
  dataEvent: "pty:data",
  exitEvent: "pty:exit"
} as const);
