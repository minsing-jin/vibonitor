import { notFound } from "next/navigation";
import { GitHubActivityList } from "@/components/project/github-activity-list";
import { ProjectWorkstation } from "@/components/project/project-workstation";
import { projectsById } from "@/data/projects";
import { loadProjectContext } from "@/lib/vibo-service";
import { getRecentActivity, getRepoStats, type RecentActivity } from "@/utils/github";

interface ProjectPageProps {
  params: Promise<{ id: string }>;
}

export default async function ProjectDetailPage({ params }: ProjectPageProps) {
  const { id } = await params;
  const project = projectsById[id];

  if (!project) {
    notFound();
  }

  let activityError: string | null = null;
  let repoStats = null;
  let activity: RecentActivity = { since: new Date(0).toISOString(), commits: [], mergedPullRequests: [] };

  try {
    [repoStats, activity] = await Promise.all([
      getRepoStats(project.github.owner, project.github.repo),
      getRecentActivity(project.github.owner, project.github.repo)
    ]);
  } catch (error) {
    activityError = error instanceof Error ? error.message : "GitHub 데이터를 불러오지 못했습니다.";
  }

  const context = await loadProjectContext(project.id);

  return (
    <section className="space-y-8">
      <div className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight text-zinc-100">{project.name}</h1>
        <p className="text-zinc-400">{context.manifest?.northStar || project.description}</p>
        <p className="text-xs text-zinc-500">CurrentFocus: {context.manifest?.currentFocus || "미설정"}</p>
      </div>

      <ProjectWorkstation
        projectId={project.id}
        initial={{
          manifest: context.manifest,
          actionItems: context.actionItems,
          challenges: context.challenges,
          progressPercent: context.progressPercent,
          nextAction: context.nextAction,
          momentum7d: context.momentum7d,
          stale: context.stale
        }}
      />

      <GitHubActivityList
        repoStats={repoStats}
        commits={activity.commits}
        pullRequests={activity.mergedPullRequests}
        error={activityError}
      />
    </section>
  );
}
