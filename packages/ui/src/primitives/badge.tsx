import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../lib/cn.js";

/**
 * `<Badge>` — generic pill used for status chips, dirty counters, sync
 * state indicators, label strips on kanban cards, etc. The tonal set
 * matches the DirtyPill / status treatments the feature surfaces were
 * re-implementing inline so visual variance stays bounded.
 *
 * This is distinct from `<AgentModelChip>`, which encodes the AC 9
 * agent-model lock and intentionally carries additional semantics (lock
 * glyph, aria-labels, dev-time picker warning).
 */
export const badgeVariants = cva(
  "inline-flex select-none items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium",
  {
    variants: {
      tone: {
        neutral: "bg-zinc-800 text-zinc-300",
        muted: "border border-zinc-800 bg-zinc-900/40 text-zinc-400",
        cyan: "bg-cyan-500/20 text-cyan-200",
        amber: "bg-amber-500/20 text-amber-200",
        red: "bg-red-500/20 text-red-200",
        green: "bg-emerald-500/20 text-emerald-200",
        violet: "bg-violet-500/20 text-violet-200",
      },
      size: {
        default: "px-2 py-0.5 text-[11px]",
        sm: "px-1.5 py-0 text-[10px]",
        lg: "px-2.5 py-1 text-xs",
      },
    },
    defaultVariants: {
      tone: "neutral",
      size: "default",
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export const Badge = React.forwardRef<HTMLSpanElement, BadgeProps>(
  ({ className, tone, size, children, ...props }, ref) => {
    return (
      <span
        ref={ref}
        className={cn(badgeVariants({ tone, size, className }))}
        {...props}
      >
        {children}
      </span>
    );
  }
);
Badge.displayName = "Badge";
