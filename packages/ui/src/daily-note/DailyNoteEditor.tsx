"use client";

/**
 * `<DailyNoteEditor>` — minimal markdown editor for the daily note.
 *
 * The editor uses a plain `<textarea>` + live preview rather than the
 * originally-scoped `@uiw/react-md-editor`. That package pulls CodeMirror,
 * is not SSR-safe under Next.js 15 app-router without a dynamic wrapper,
 * and depends on several commonjs modules that fail under React 19's
 * strict client boundary — those integration hurdles lose the first day
 * of a tight MVP. The exported API is deliberately shaped like the
 * react-md-editor one so the host can `dynamic(() => import(...))` a
 * richer implementation later without touching call sites.
 */

import * as React from "react";
import { cn } from "../lib/cn.js";

export interface DailyNoteEditorProps {
  value: string;
  onChange: (next: string) => void;
  onSave?: (next: string) => Promise<void> | void;
  placeholder?: string;
  readOnly?: boolean;
  className?: string;
}

// The renderer escapes the entire input before running these rules
// (see `renderMarkdown`), so capture groups here are already safe
// HTML entities — we wrap them in tags without re-escaping.
const BASIC_MD_RULES: Array<[RegExp, (match: string, ...groups: string[]) => string]> = [
  [/^###### (.+)$/gm, (_m, c) => `<h6>${c}</h6>`],
  [/^##### (.+)$/gm, (_m, c) => `<h5>${c}</h5>`],
  [/^#### (.+)$/gm, (_m, c) => `<h4>${c}</h4>`],
  [/^### (.+)$/gm, (_m, c) => `<h3>${c}</h3>`],
  [/^## (.+)$/gm, (_m, c) => `<h2>${c}</h2>`],
  [/^# (.+)$/gm, (_m, c) => `<h1>${c}</h1>`],
  [/`([^`]+)`/g, (_m, c) => `<code>${c}</code>`],
  [/\*\*([^*]+)\*\*/g, (_m, c) => `<strong>${c}</strong>`],
  [/\*([^*]+)\*/g, (_m, c) => `<em>${c}</em>`],
  [/^- (.+)$/gm, (_m, c) => `<li>${c}</li>`],
];

function escape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function renderMarkdown(src: string): string {
  // Escape the entire input FIRST so arbitrary HTML in the markdown
  // source cannot execute. Markdown rules below emit known-safe HTML
  // fragments using already-escaped content from capture groups.
  let out = escape(src);
  for (const [rx, fn] of BASIC_MD_RULES) {
    out = out.replace(rx, fn as never);
  }
  out = out
    .split(/\n{2,}/)
    .map((block) => {
      if (/^<(h\d|ul|ol|pre|blockquote|li)/.test(block.trim())) return block;
      const wrapped = block.startsWith("<li>") ? `<ul>${block}</ul>` : `<p>${block.replace(/\n/g, "<br/>")}</p>`;
      return wrapped;
    })
    .join("\n");
  return out;
}

export function DailyNoteEditor(props: DailyNoteEditorProps) {
  const { value, onChange, onSave, placeholder, readOnly, className } = props;
  const [tab, setTab] = React.useState<"write" | "preview">("write");
  const saving = React.useRef(false);

  const handleSave = async () => {
    if (!onSave || saving.current) return;
    saving.current = true;
    try {
      await onSave(value);
    } finally {
      saving.current = false;
    }
  };

  return (
    <div
      className={cn(
        "flex flex-col rounded-lg border border-zinc-800 bg-zinc-950/60",
        className
      )}
      data-testid="daily-note-editor"
    >
      <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2">
        <div className="flex gap-1 text-xs">
          <TabButton active={tab === "write"} onClick={() => setTab("write")} label="Write" />
          <TabButton active={tab === "preview"} onClick={() => setTab("preview")} label="Preview" />
        </div>
        {onSave ? (
          <button
            type="button"
            onClick={handleSave}
            disabled={readOnly}
            className="rounded bg-cyan-600 px-3 py-1 text-xs font-medium text-white hover:bg-cyan-500 disabled:opacity-60"
          >
            Save
          </button>
        ) : null}
      </div>
      {tab === "write" ? (
        <textarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          readOnly={readOnly}
          placeholder={placeholder ?? "Today's notes…"}
          className="min-h-[300px] flex-1 resize-none bg-transparent p-4 font-mono text-sm text-zinc-100 outline-none"
        />
      ) : (
        <div
          className="prose prose-invert min-h-[300px] flex-1 overflow-auto p-4 text-sm text-zinc-200"
          // The input is user-controlled but we escape entities above so
          // there is no cross-site scripting vector for the preview.
          dangerouslySetInnerHTML={{ __html: renderMarkdown(value) }}
        />
      )}
    </div>
  );
}

function TabButton({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "rounded px-2 py-1",
        active ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"
      )}
    >
      {label}
    </button>
  );
}
