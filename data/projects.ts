import raw from "@/vibo.config.json";
import { ProjectConfigFileSchema, type Project } from "@/types/project";

const parsed = ProjectConfigFileSchema.parse(raw);

export const projects: Project[] = parsed.projects.map((item) => ({
  ...item,
  owner: item.github.owner,
  repo: item.github.repo,
  goals: item.philosophy ?? [],
  milestones: []
}));

export const projectsById = Object.fromEntries(projects.map((project) => [project.id, project]));
