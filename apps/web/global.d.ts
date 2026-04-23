/**
 * Global ambient declarations for apps/web tsc.
 *
 * `@vibonitor/ui`'s TerminalSession performs a side-effect dynamic
 * import of `xterm/css/xterm.css` to load the default xterm
 * stylesheet. That path is bundled by Next.js (via
 * `transpilePackages`) but tsc from apps/web does not pick up
 * `packages/ui/src/global.d.ts` because that file is outside this
 * project's `include`. Mirror the declaration here so the web
 * typecheck resolves the module.
 */

declare module "xterm/css/xterm.css";
