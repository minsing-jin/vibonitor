// The SSOT for project configuration is `vibo.config.json` at the
// monorepo root — users edit it directly and the package mirrors the
// parsed registry back out through `projects` / `projectsById`. We
// reach out to the root JSON via a relative import so tsc resolves it
// with `resolveJsonModule: true` (see tsconfig.base) and downstream
// bundlers (Next.js `transpilePackages`, Electron tsc) inline the
// payload. Keep this as the one place in the codebase that knows
// about the root file — all other callers depend on the exported
// objects here.
import raw from "../../../../vibo.config.json";
import { ProjectConfigFileSchema, type Project } from "../types/project";

const parsed = ProjectConfigFileSchema.parse(raw);

export const projects: Project[] = parsed.projects.map((item) => ({
  ...item,
  owner: item.github.owner,
  repo: item.github.repo,
  goals: item.philosophy ?? [],
  milestones: []
}));

export const projectsById = Object.fromEntries(projects.map((project) => [project.id, project]));
