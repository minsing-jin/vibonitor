import { projects } from "@/data/projects";
import { loadProjectContext, type ProjectContext } from "@/lib/vibo-service";

export type SortMode = "active" | "progress" | "stale";

export async function loadDashboardContexts(activeOnly: boolean): Promise<ProjectContext[]> {
  const contexts = await Promise.all(
    projects.map(async (project) => {
      try {
        return await loadProjectContext(project.id);
      } catch {
        return {
          project,
          manifest: null,
          actionItems: [],
          challenges: [],
          todayText: "",
          nextAction: "No data",
          progressPercent: null,
          momentum7d: 0,
          stale: true,
          recentCommits: 0,
          recentMergedPrs: 0,
          briefingToday: null,
          errors: ["Failed to load project context"]
        };
      }
    })
  );

  return activeOnly ? contexts.filter((item) => item.momentum7d > 0) : contexts;
}

export function sortDashboardContexts(contexts: ProjectContext[], sort: SortMode): ProjectContext[] {
  const sorted = [...contexts];
  if (sort === "active") {
    return sorted.sort((a, b) => b.momentum7d - a.momentum7d);
  }
  if (sort === "progress") {
    return sorted.sort((a, b) => (b.progressPercent ?? -1) - (a.progressPercent ?? -1));
  }
  return sorted.sort((a, b) => Number(b.stale) - Number(a.stale));
}
