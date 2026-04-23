"use client";

import * as React from "react";
import { cn } from "../lib/cn.js";

/**
 * `<AgentModelChip>` — read-only badge that advertises the in-app agent
 * model lock (AC 9). Rendered anywhere a user might otherwise expect a
 * model picker: daily-note briefing, conflict-resolution dialog, scope
 * summary footer, Cmd+K palette result row, etc.
 *
 * The chip is deliberately passive:
 *   - It is NEVER a `<select>` or a button that opens one.
 *   - It carries no click handler by default.
 *   - `pickerEnabled` is accepted as a prop so the same chip can switch to
 *     a real picker the moment product ever flips `MODEL_PICKER_ENABLED`.
 *     Today that flag is always `false` in MVP and the chip logs a dev
 *     warning if a caller tries to pass a truthy value.
 *
 * This component lives inside `@vibonitor/ui` (runtime-agnostic, used by
 * web + desktop). It intentionally does NOT import from the monorepo-root
 * `lib/agent-model.ts` — that module is Node-side and the chip must stay
 * React-18/19 friendly across runtimes. Callers are expected to pass the
 * label text from the lock's `LOCKED_CLAUDE_DISPLAY_LABEL`.
 */
export interface AgentModelChipProps extends React.HTMLAttributes<HTMLSpanElement> {
  /**
   * Full human-readable label (e.g. "Claude Opus 4.7 · max effort"). Supply
   * this from `LOCKED_CLAUDE_DISPLAY_LABEL` so display drift is impossible.
   */
  label?: string;
  /**
   * Optional short prefix (e.g. "Agent") rendered as muted text before the
   * model label. Omit when the surrounding section already titles itself.
   */
  prefix?: string;
  /**
   * Explicit lock state. Accepted for forward-compat; in MVP this is always
   * `false` and the chip renders a read-only badge regardless.
   */
  pickerEnabled?: boolean;
  /**
   * Tone lets the chip match the surrounding panel palette.
   *  - "cyan"    (default) — briefing / AI surfaces
   *  - "amber"   — conflict / warning surfaces
   *  - "muted"   — neutral footers
   */
  tone?: "cyan" | "amber" | "muted";
  /**
   * Whether to include a lock glyph prefix. Defaults to true in MVP because
   * the chip is never interactive.
   */
  showLockGlyph?: boolean;
}

const DEFAULT_LABEL = "Claude Opus 4.7 · max effort" as const;

const TONE_CLASSNAMES: Record<NonNullable<AgentModelChipProps["tone"]>, string> = {
  cyan: "border-cyan-900/40 bg-cyan-950/30 text-cyan-300",
  amber: "border-amber-900/40 bg-amber-950/30 text-amber-200",
  muted: "border-zinc-800 bg-zinc-900/40 text-zinc-400",
};

export function AgentModelChip(props: AgentModelChipProps) {
  const {
    label,
    prefix,
    pickerEnabled = false,
    tone = "cyan",
    showLockGlyph = true,
    className,
    title,
    ...rest
  } = props;

  if (pickerEnabled && process.env.NODE_ENV !== "production") {
    // Dev-time nudge: the chip is intentionally read-only in MVP. If a caller
    // flips `pickerEnabled`, they should also build an actual picker component
    // rather than pass the flag here.
    // eslint-disable-next-line no-console
    console.warn(
      "[AgentModelChip] pickerEnabled=true was passed but no picker UI exists in MVP. " +
        "Flip MODEL_PICKER_ENABLED in lib/agent-model.ts AND build a dedicated picker."
    );
  }

  const resolvedLabel = label ?? DEFAULT_LABEL;
  const tooltip =
    title ??
    (pickerEnabled
      ? `Agent model: ${resolvedLabel}`
      : `Locked in MVP — every in-app agent call runs ${resolvedLabel}. No model picker.`);

  return (
    <span
      role="status"
      aria-live="off"
      aria-label={`Agent model (locked): ${resolvedLabel}`}
      data-testid="agent-model-chip"
      data-picker-enabled={pickerEnabled ? "true" : "false"}
      data-model-label={resolvedLabel}
      title={tooltip}
      className={cn(
        "inline-flex select-none items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wide",
        TONE_CLASSNAMES[tone],
        className
      )}
      {...rest}
    >
      {showLockGlyph ? (
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          className="h-3 w-3"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="4" y="10" width="16" height="10" rx="2" />
          <path d="M8 10V7a4 4 0 0 1 8 0v3" />
        </svg>
      ) : null}
      {prefix ? <span className="opacity-70">{prefix}</span> : null}
      <span className="font-medium normal-case tracking-normal">{resolvedLabel}</span>
    </span>
  );
}

AgentModelChip.defaultLabel = DEFAULT_LABEL;
