import type { RecentActivity, RepoStats } from "@/utils/github";

interface GitHubActivityListProps {
  repoStats: RepoStats | null;
  commits: RecentActivity["commits"];
  pullRequests: RecentActivity["mergedPullRequests"];
  error: string | null;
}

export function GitHubActivityList({ repoStats, commits, pullRequests, error }: GitHubActivityListProps) {
  return (
    <section className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-zinc-100">4. GitHub PR / Issue 리스트</h2>
        {repoStats && (
          <p className="text-sm text-zinc-400">
            Open Issue {repoStats.openIssues} / Open PR {repoStats.openPullRequests}
          </p>
        )}
      </div>

      {error ? <p className="mt-3 text-sm text-red-300">{error}</p> : null}

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <article className="rounded-xl border border-zinc-800 bg-zinc-950 p-4">
          <h3 className="text-sm font-semibold text-zinc-200">최근 머지된 PR (24h)</h3>
          <ul className="mt-3 space-y-2 text-sm text-zinc-400">
            {pullRequests.length === 0 ? <li>최근 24시간 내 머지된 PR이 없습니다.</li> : null}
            {pullRequests.map((pr) => (
              <li key={pr.id} className="rounded-md border border-zinc-800 px-2 py-1.5">
                <a href={pr.url} target="_blank" rel="noreferrer" className="text-cyan-300 hover:text-cyan-200">
                  {pr.title}
                </a>
              </li>
            ))}
          </ul>
        </article>

        <article className="rounded-xl border border-zinc-800 bg-zinc-950 p-4">
          <h3 className="text-sm font-semibold text-zinc-200">최근 커밋 (24h)</h3>
          <ul className="mt-3 space-y-2 text-sm text-zinc-400">
            {commits.length === 0 ? <li>최근 24시간 내 커밋이 없습니다.</li> : null}
            {commits.map((commit) => (
              <li key={commit.sha} className="rounded-md border border-zinc-800 px-2 py-1.5">
                <a href={commit.url} target="_blank" rel="noreferrer" className="text-cyan-300 hover:text-cyan-200">
                  {commit.message}
                </a>
              </li>
            ))}
          </ul>
        </article>
      </div>
    </section>
  );
}
