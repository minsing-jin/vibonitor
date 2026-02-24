import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import type { Project } from "@/types/project";

interface ProjectCardProps {
  project: Project;
  northStar?: string;
  currentFocus?: string;
  progressPercent: number | null;
  momentum7d: number;
  nextAction: string;
  stale: boolean;
  recent24h: { commits: number; prs: number };
}

export function ProjectCard({
  project,
  northStar,
  currentFocus,
  progressPercent,
  momentum7d,
  nextAction,
  stale,
  recent24h
}: ProjectCardProps) {
  return (
    <Card className="shadow-lg shadow-zinc-950/30">
      <CardHeader className="space-y-2 p-5 pb-0">
        <CardTitle className="text-xl">{project.name}</CardTitle>
        <p className="line-clamp-2 text-sm text-zinc-400">{northStar || project.northStar || project.description}</p>
        <p className="line-clamp-1 text-xs text-zinc-500">Focus: {currentFocus || "미설정"}</p>
      </CardHeader>

      <CardContent className="mt-4 space-y-3 text-sm text-zinc-400">
        <div className="flex items-center justify-between">
          <span>{project.owner}/{project.repo}</span>
          <span className={`rounded-full px-2 py-0.5 text-xs ${stale ? "bg-zinc-700 text-zinc-300" : "bg-emerald-900/50 text-emerald-300"}`}>
            Momentum7d {momentum7d}
          </span>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between text-xs">
            <span>Progress</span>
            <span>{progressPercent === null ? "N/A" : `${progressPercent}%`}</span>
          </div>
          <Progress value={progressPercent ?? 0} />
        </div>

        <p className="line-clamp-1 text-xs text-zinc-300">Next Action: {nextAction}</p>
        <p className="text-xs text-zinc-500">24h: commit {recent24h.commits} / merged PR {recent24h.prs}</p>
        <div className="flex items-center justify-end">
          <Link href={`/project/${project.id}`} className="rounded-lg bg-cyan-600 px-3 py-1.5 font-medium text-white transition hover:bg-cyan-500">
            상세 보기
          </Link>
        </div>
      </CardContent>
    </Card>
  );
}
