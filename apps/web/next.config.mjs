/** @type {import('next').NextConfig} */
// Production artifact configuration for the web pipeline.
//
// `next build` writes to `.next/` and is served by `next start -p 3100` in
// both local smoke runs and CI. The optional `standalone` output mode emits
// `.next/standalone/` alongside the regular build so the same artefact can
// be copied into the Electron shell's `apps/desktop/dist/web/` in a later
// packaging sub-AC — set VIBONITOR_WEB_STANDALONE=1 to opt in without
// changing the shape of the default CI build.
const STANDALONE = process.env.VIBONITOR_WEB_STANDALONE === "1";

const nextConfig = {
  reactStrictMode: true,
  // Transpile the @vibonitor/ui and @vibonitor/runtime workspace packages so
  // Next.js can resolve and bundle their ESM / TS sources across web +
  // desktop runtimes without needing a separate build step in dev.
  transpilePackages: ["@vibonitor/core", "@vibonitor/ui", "@vibonitor/runtime", "@vibonitor/db"],
  // Keep the build deterministic under CI — source maps are cheap, don't
  // skip them just because we're in production mode.
  productionBrowserSourceMaps: true,
  // The smoke suite treats the landing route as the "shell is live" probe.
  // A dedicated `poweredByHeader: false` keeps the production response
  // identical between web + desktop renderers (desktop pipes the same HTTP
  // response into its Electron window) so header diffs can't masquerade as
  // parity regressions.
  poweredByHeader: false,
  ...(STANDALONE ? { output: "standalone" } : {}),
  // better-sqlite3 is a native binary; chokidar binds to native FS
  // watchers. Marking them as external skips the webpack bundle step
  // so the Next.js Node.js runtime (route handlers, instrumentation
  // hook) can `require()` the installed binaries directly.
  serverExternalPackages: ["better-sqlite3", "chokidar", "fsevents", "node-pty"],
  experimental: {
    typedRoutes: true
  },
  // Workspace packages under @vibonitor/* use NodeNext-style `.js`
  // extensions on relative imports even though the source files are
  // `.ts`/`.tsx`. TypeScript's `moduleResolution: "bundler"` handles this
  // at typecheck time, but Next.js's webpack pipeline needs the explicit
  // alias below to follow the same convention at build time.
  webpack: (config, { isServer }) => {
    config.resolve.extensionAlias = {
      ...(config.resolve.extensionAlias ?? {}),
      ".js": [".ts", ".tsx", ".js"],
      ".jsx": [".tsx", ".jsx"],
    };
    // Client bundle must never try to pull native node modules through
    // transpilePackages dependency chains. These are server-only —
    // stubbing them to `false` in the browser build tells webpack to
    // emit a noop module instead of attempting the real resolve (which
    // hits `.node` binaries that the browser loader rejects).
    if (!isServer) {
      config.resolve.alias = {
        ...(config.resolve.alias ?? {}),
        "better-sqlite3": false,
        chokidar: false,
        fsevents: false,
        "node-pty": false,
      };
    } else {
      // Server bundle: `serverExternalPackages` is honored for top-level
      // imports, but when a dependency inside `transpilePackages`
      // (e.g. `packages/runtime/src/watcher.ts`) imports chokidar, Next's
      // server compiler still walks into the native `.node` binaries and
      // trips `next-error-browser-binary-loader` in `next dev`. The
      // externals hook below forces every `require("chokidar")` (and
      // siblings) to stay as a runtime `require` regardless of which
      // package issued the import, so chokidar is loaded from
      // `node_modules` at startup instead of being bundled.
      const NATIVE_SERVER_EXTERNALS = new Set([
        "better-sqlite3",
        "chokidar",
        "fsevents",
        "node-pty",
      ]);
      const existing = Array.isArray(config.externals)
        ? config.externals
        : config.externals
          ? [config.externals]
          : [];
      config.externals = [
        ({ request }, callback) => {
          if (request && NATIVE_SERVER_EXTERNALS.has(request)) {
            return callback(null, `commonjs ${request}`);
          }
          return callback();
        },
        ...existing,
      ];
    }
    return config;
  }
};

export default nextConfig;
