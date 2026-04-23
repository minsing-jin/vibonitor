import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../lib/cn.js";

/**
 * Shared Button primitive for the Vibonitor personal-OS workspace.
 *
 * This is the shadcn-style counterpart of the legacy Next.js
 * components/ui/button.tsx, extracted into @vibonitor/ui so that both
 * apps/web (Next.js 15) and the Electron desktop shell render identical
 * controls. Lives under src/primitives/* alongside input, textarea,
 * select, label, dialog, card, and badge so feature-level surfaces
 * (sidebar, kanban, sync, scope, daily-note, terminal) can stop
 * re-implementing the same chrome.
 */
export const buttonVariants = cva(
  "inline-flex items-center justify-center rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 disabled:pointer-events-none disabled:opacity-50",
  {
    variants: {
      variant: {
        default: "bg-cyan-600 text-white hover:bg-cyan-500",
        secondary:
          "border border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800",
        destructive:
          "border border-red-500/50 bg-red-500/10 text-red-200 hover:bg-red-500/20",
        ghost: "text-zinc-200 hover:bg-zinc-800/60",
        outline:
          "border border-zinc-700 bg-transparent text-zinc-200 hover:bg-zinc-800/60",
      },
      size: {
        default: "h-10 px-4 py-2",
        sm: "h-8 rounded-md px-3",
        lg: "h-11 rounded-md px-8",
        icon: "h-9 w-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, type, ...props }, ref) => {
    return (
      <button
        ref={ref}
        type={type ?? "button"}
        className={cn(buttonVariants({ variant, size, className }))}
        {...props}
      />
    );
  }
);
Button.displayName = "Button";
