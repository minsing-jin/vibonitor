interface ProjectGoalsProps {
  goals: string[];
  milestones: string[];
}

export function ProjectGoals({ goals, milestones }: ProjectGoalsProps) {
  return (
    <section className="grid gap-4 md:grid-cols-2">
      <article className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5">
        <h2 className="text-lg font-semibold text-zinc-100">1. 프로젝트 목표</h2>
        <ul className="mt-3 space-y-2 text-sm text-zinc-300">
          {goals.map((goal) => (
            <li key={goal} className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2">
              {goal}
            </li>
          ))}
        </ul>
      </article>

      <article className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5">
        <h2 className="text-lg font-semibold text-zinc-100">마일스톤</h2>
        <ul className="mt-3 space-y-2 text-sm text-zinc-300">
          {milestones.map((milestone) => (
            <li key={milestone} className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2">
              {milestone}
            </li>
          ))}
        </ul>
      </article>
    </section>
  );
}
