import { cn } from "@/utils/cn";

interface ProgressProps {
  value: number;
  className?: string;
}

export function Progress({ value, className }: ProgressProps) {
  const safeValue = Math.max(0, Math.min(100, value));
  return (
    <div className={cn("h-2 w-full overflow-hidden rounded-full bg-zinc-800", className)}>
      <div className="h-full bg-cyan-500 transition-all" style={{ width: `${safeValue}%` }} />
    </div>
  );
}
