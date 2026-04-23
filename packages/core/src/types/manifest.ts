import { z } from "zod";

export const MilestoneSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  status: z.enum(["todo", "doing", "done"]),
  due: z.string().optional(),
  notes: z.string().optional()
});

export const ManifestSchema = z.object({
  version: z.literal(1),
  northStar: z.string().default(""),
  principles: z.array(z.string()).default([]),
  currentFocus: z.string().default(""),
  successMetric: z.string().default(""),
  milestones: z.array(MilestoneSchema).default([])
});

export type Milestone = z.infer<typeof MilestoneSchema>;
export type Manifest = z.infer<typeof ManifestSchema>;

export interface RepoFileContent {
  text: string;
  sha: string;
  htmlUrl: string;
}

export interface ActionItem {
  id: string;
  text: string;
  done: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Challenge {
  id: string;
  title: string;
  description: string;
  attempts: string;
  status: "open" | "resolved";
  createdAt: string;
  updatedAt: string;
}

export interface ProjectBriefing {
  date: string;
  lines: string[];
  createdAt: string;
}
