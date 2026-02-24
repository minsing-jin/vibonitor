interface WhatIDidTodayProps {
  lines: string[];
}

export function WhatIDidToday({ lines }: WhatIDidTodayProps) {
  return (
    <section className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5">
      <h2 className="text-lg font-semibold text-zinc-100">오늘의 성과물 (What I did today)</h2>
      <ol className="mt-3 space-y-2 text-sm text-zinc-300">
        {lines.slice(0, 3).map((line, index) => (
          <li key={`${line}-${index}`} className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2">
            {line}
          </li>
        ))}
      </ol>
    </section>
  );
}
