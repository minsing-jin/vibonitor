/**
 * Ambient declarations for non-TS assets the package imports for
 * side-effect at runtime (xterm ships its default stylesheet as a raw
 * `.css` file that bundlers — Next.js webpack / esbuild — inline via
 * `transpilePackages`).
 *
 * The xterm JS module itself uses its own shipped typings via normal
 * module resolution, so we only need to declare the stylesheet path
 * here — deliberately scoped as narrowly as possible so we do not
 * shadow the real xterm.d.ts.
 */

declare module "xterm/css/xterm.css";
