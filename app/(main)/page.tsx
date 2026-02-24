import { ProjectCard } from "@/components/project/project-card";
import { loadDashboardContexts, sortDashboardContexts, type SortMode } from "@/lib/vibo-dashboard";

interface HomePageProps {
  searchParams: Promise<{ sort?: string; active?: string }>;
}

export default async function HomePage({ searchParams }: HomePageProps) {
  const params = await searchParams;
  const sort = (["active", "progress", "stale"] as SortMode[]).includes(params.sort as SortMode)
    ? (params.sort as SortMode)
    : "active";
  const activeOnly = params.active === "1";

  const contexts = sortDashboardContexts(await loadDashboardContexts(activeOnly), sort);

  return (
    <section className="space-y-6">
      <div className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight text-zinc-100">프로젝트 워크스테이션</h1>
        <p className="text-zinc-400">Progress와 Momentum을 분리해 멀티 프로젝트 상태를 한눈에 확인합니다.</p>
      </div>

      <div className="flex flex-wrap gap-2 text-xs text-zinc-300">
        <a href="/?sort=active" className="rounded-full border border-zinc-700 px-3 py-1 hover:border-zinc-500">최근 활발</a>
        <a href="/?sort=progress" className="rounded-full border border-zinc-700 px-3 py-1 hover:border-zinc-500">진척 높은</a>
        <a href="/?sort=stale" className="rounded-full border border-zinc-700 px-3 py-1 hover:border-zinc-500">업데이트 오래된</a>
        <a href={`/?sort=${sort}&active=1`} className="rounded-full border border-zinc-700 px-3 py-1 hover:border-zinc-500">active only</a>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {contexts.map((ctx) => (
          <ProjectCard
            key={ctx.project.id}
            project={ctx.project}
            northStar={ctx.manifest?.northStar}
            currentFocus={ctx.manifest?.currentFocus}
            progressPercent={ctx.progressPercent}
            momentum7d={ctx.momentum7d}
            nextAction={ctx.nextAction}
            stale={ctx.stale}
            recent24h={{ commits: ctx.recentCommits, prs: ctx.recentMergedPrs }}
          />
        ))}
      </div>
    </section>
  );
}
