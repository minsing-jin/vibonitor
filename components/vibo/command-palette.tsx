"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { projects } from "@/data/projects";

type CommandItem = {
  id: string;
  label: string;
  keywords: string;
  run: () => void | Promise<void>;
};

const FOCUS_KEY = "vibo.focusProjectId";

export function CommandPalette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [focusedProjectId, setFocusedProjectId] = useState<string>(projects[0]?.id ?? "");
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    const saved = localStorage.getItem(FOCUS_KEY);
    if (saved) setFocusedProjectId(saved);

    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((prev) => !prev);
      }
      if (event.key === "Escape") setOpen(false);
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const focusedProject = projects.find((item) => item.id === focusedProjectId) ?? projects[0];

  async function runMutation(type: string, payload?: Record<string, unknown>) {
    if (!focusedProject) return;
    const res = await fetch("/api/vibo/command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: focusedProject.id, type, payload })
    });
    const data = (await res.json()) as { ok: boolean; message: string; patch?: string; mode?: string };
    setFeedback(data.mode === "patch" && data.patch ? `${data.message} (patch generated)` : data.message);
  }

  const commands = useMemo<CommandItem[]>(() => {
    const items: CommandItem[] = [];

    for (const project of projects) {
      items.push({
        id: `open-${project.id}`,
        label: `Open Project: ${project.name}`,
        keywords: `open project ${project.id} ${project.name}`,
        run: () => {
          router.push(`/project/${project.id}`);
          setOpen(false);
        }
      });
      items.push({
        id: `focus-${project.id}`,
        label: `Set Focus Project: ${project.name}`,
        keywords: `focus set ${project.id} ${project.name}`,
        run: () => {
          localStorage.setItem(FOCUS_KEY, project.id);
          setFocusedProjectId(project.id);
          setFeedback(`Focus set: ${project.name}`);
          setOpen(false);
        }
      });
    }

    if (focusedProject) {
      const repoBase = `https://github.com/${focusedProject.github.owner}/${focusedProject.github.repo}`;
      items.push(
        {
          id: "todo-add",
          label: "Add Today Task",
          keywords: "todo task add",
          run: async () => {
            const text = window.prompt("Task text");
            if (!text) return;
            await runMutation("ADD_TODO", { text });
            setOpen(false);
          }
        },
        {
          id: "challenge-add",
          label: "Add Challenge",
          keywords: "challenge add blocker",
          run: async () => {
            const title = window.prompt("Challenge title");
            if (!title) return;
            const description = window.prompt("Description") ?? "";
            await runMutation("ADD_CHALLENGE", { title, description });
            setOpen(false);
          }
        },
        {
          id: "todo-done",
          label: "Mark Today Task Done (by id)",
          keywords: "todo done check",
          run: async () => {
            const id = window.prompt("Todo id");
            if (!id) return;
            await runMutation("TOGGLE_TODO", { id });
            setOpen(false);
          }
        },
        {
          id: "milestone-done",
          label: "Mark Milestone Done (toggle)",
          keywords: "milestone done",
          run: async () => {
            const id = window.prompt("Milestone id");
            if (!id) return;
            await runMutation("TOGGLE_MILESTONE", { id });
            setOpen(false);
          }
        },
        {
          id: "brief-generate",
          label: "Generate Briefing (3 lines)",
          keywords: "summary briefing generate",
          run: async () => {
            const res = await fetch("/api/vibo/brief", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ projectId: focusedProject.id })
            });
            const data = (await res.json()) as { ok: boolean; lines?: string[]; message?: string };
            if (!data.ok || !data.lines) {
              setFeedback(data.message ?? "브리핑 생성 실패");
              return;
            }
            await navigator.clipboard.writeText(data.lines.join("\n"));
            setFeedback("브리핑 생성 + 클립보드 복사 완료");
            setOpen(false);
          }
        },
        {
          id: "open-github-repo",
          label: "Open GitHub Repo",
          keywords: "github repo",
          run: () => window.open(repoBase, "_blank", "noopener,noreferrer")
        },
        {
          id: "open-github-prs",
          label: "Open GitHub PRs",
          keywords: "github pr pull request",
          run: () => window.open(`${repoBase}/pulls`, "_blank", "noopener,noreferrer")
        },
        {
          id: "open-github-issues",
          label: "Open GitHub Issues",
          keywords: "github issue",
          run: () => window.open(`${repoBase}/issues`, "_blank", "noopener,noreferrer")
        }
      );
    }

    return items;
  }, [focusedProject, router]);

  const filtered = commands.filter((item) => {
    if (!query.trim()) return true;
    const q = query.toLowerCase();
    return item.label.toLowerCase().includes(q) || item.keywords.toLowerCase().includes(q);
  });

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 hover:border-zinc-500"
      >
        Command Palette (⌘K)
      </button>

      {feedback ? <p className="mt-2 text-xs text-zinc-500">{feedback}</p> : null}

      {open ? (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-24" onClick={() => setOpen(false)}>
          <div className="w-full max-w-2xl rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search commands... (focus: ${focusedProject?.name ?? "none"})`}
              className="h-11 w-full border-b border-zinc-800 bg-zinc-900 px-4 text-sm text-zinc-100 outline-none"
            />
            <ul className="max-h-[420px] overflow-y-auto p-2">
              {filtered.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => void item.run()}
                    className="w-full rounded-md px-3 py-2 text-left text-sm text-zinc-200 hover:bg-zinc-800"
                  >
                    {item.label}
                  </button>
                </li>
              ))}
              {filtered.length === 0 ? <li className="px-3 py-4 text-sm text-zinc-500">No result</li> : null}
            </ul>
          </div>
        </div>
      ) : null}
    </>
  );
}
