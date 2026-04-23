import * as React from "react";

import { cn } from "../lib/cn.js";

/**
 * `<Input>` — shadcn-style text input used across scope, sync, kanban,
 * and daily-note surfaces. Mirrors the dark-theme treatment the feature
 * components were copy-pasting (zinc-950 bg, zinc-800 border, cyan-500
 * focus ring) so inputs look identical on web and desktop.
 */
export interface InputProps
  extends React.InputHTMLAttributes<HTMLInputElement> {}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        ref={ref}
        type={type ?? "text"}
        className={cn(
          "flex h-9 w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none transition-colors placeholder:text-zinc-600 focus:border-cyan-500 focus-visible:ring-2 focus-visible:ring-cyan-400 disabled:cursor-not-allowed disabled:opacity-60",
          className
        )}
        {...props}
      />
    );
  }
);
Input.displayName = "Input";
