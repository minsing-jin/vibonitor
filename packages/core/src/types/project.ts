import { z } from "zod";

export const ProjectConfigSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().default(""),
  github: z.object({
    owner: z.string().min(1),
    repo: z.string().min(1)
  }),
  localPath: z.string().optional(),
  philosophy: z.array(z.string()).optional(),
  northStar: z.string().optional(),
  manifestPath: z.string().default(".vibomonitor/manifest.yml"),
  todayPath: z.string().default(".vibomonitor/today.md"),
  actionItemsPath: z.string().default(".vibomonitor/action-items.json"),
  challengesPath: z.string().default(".vibomonitor/challenges.json"),
  commands: z
    .object({
      dev: z.string().optional(),
      test: z.string().optional(),
      lint: z.string().optional(),
      build: z.string().optional()
    })
    .optional()
});

export const ProjectConfigFileSchema = z.object({
  projects: z.array(ProjectConfigSchema)
});

export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;

export interface Project extends ProjectConfig {
  owner: string;
  repo: string;
  goals: string[];
  milestones: string[];
}
