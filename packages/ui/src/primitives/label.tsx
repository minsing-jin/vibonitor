import * as React from "react";

import { cn } from "../lib/cn.js";

/**
 * `<Label>` — section label used above inputs in modals / scope form.
 * Styled to match the muted zinc-400 treatment the feature components
 * were inlining (`text-xs font-medium text-zinc-400`).
 */
export interface LabelProps
  extends React.LabelHTMLAttributes<HTMLLabelElement> {}

export const Label = React.forwardRef<HTMLLabelElement, LabelProps>(
  ({ className, ...props }, ref) => {
    return (
      <label
        ref={ref}
        className={cn(
          "text-xs font-medium leading-none text-zinc-400 peer-disabled:cursor-not-allowed peer-disabled:opacity-70",
          className
        )}
        {...props}
      />
    );
  }
);
Label.displayName = "Label";
