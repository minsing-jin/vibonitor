/**
 * Public entry point for `@vibonitor/core`.
 *
 * Consumers pull shared types (`ManifestSchema`, `Project`, …), data
 * loaders (the `vibo.config.json`-backed project registry), GitHub
 * helpers, the Tailwind-aware `cn` utility, and summarization helpers
 * from this package. Everything exported here is runtime-agnostic —
 * nothing reaches into Next.js, Electron, or the browser DOM — so the
 * same binding can be used by web, desktop, CLI, and test code.
 *
 * `RepoFileContent` exists in both `types/manifest` and the GitHub
 * helper module with identical shape; we pick the GitHub one at the
 * top level because it's the live, maintained source. Consumers that
 * need the type can import from either sub-path.
 */

export {
  MilestoneSchema,
  ManifestSchema,
  type Milestone,
  type Manifest,
  type ActionItem,
  type Challenge,
  type ProjectBriefing,
} from "./types/manifest";
export {
  ProjectConfigSchema,
  ProjectConfigFileSchema,
  type ProjectConfig,
  type Project,
} from "./types/project";
export * from "./github";
export { cn } from "./utils/cn";
export { projects, projectsById } from "./data/projects";
