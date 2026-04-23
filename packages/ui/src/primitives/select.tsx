import * as React from "react";

import { cn } from "../lib/cn.js";

/**
 * `<Select>` — native `<select>` wrapper. We deliberately avoid a Radix
 * popover dependency at this layer because @vibonitor/ui ships to both
 * the Electron renderer and the Next.js web runtime without a portal
 * root, and the shadcn primitives package is intentionally zero-runtime.
 * Callers compose `<Select>` + `<option>` children exactly like they
 * would against a raw `<select>`.
 */
export interface SelectProps
  extends React.SelectHTMLAttributes<HTMLSelectElement> {}

export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  ({ className, children, ...props }, ref) => {
    return (
      <select
        ref={ref}
        className={cn(
          "flex h-9 w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none transition-colors focus:border-cyan-500 focus-visible:ring-2 focus-visible:ring-cyan-400 disabled:cursor-not-allowed disabled:opacity-60",
          className
        )}
        {...props}
      >
        {children}
      </select>
    );
  }
);
Select.displayName = "Select";
