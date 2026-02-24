import yaml from "js-yaml";
import type { ActionItem, Challenge, Manifest } from "@/types/manifest";
import { ManifestSchema } from "@/types/manifest";

export function parseManifest(text: string): Manifest {
  const raw = text.trim().startsWith("{") ? JSON.parse(text) : yaml.load(text);
  return ManifestSchema.parse(raw ?? {});
}

export function stringifyManifest(manifest: Manifest, preferJson = false): string {
  if (preferJson) {
    return `${JSON.stringify(manifest, null, 2)}\n`;
  }
  return yaml.dump(manifest, { noRefs: true, lineWidth: 120 });
}

export function parseTodayTasks(text: string): ActionItem[] {
  const now = new Date().toISOString();
  const lines = text.split(/\r?\n/);
  const tasks: ActionItem[] = [];

  lines.forEach((line, index) => {
    const match = line.match(/^- \[( |x|X)]\s+(.*)$/);
    if (!match) return;
    const done = match[1].toLowerCase() === "x";
    const taskText = match[2].trim();
    tasks.push({
      id:
        `${taskText.toLowerCase().replace(/[^a-z0-9가-힣]+/g, "-").replace(/(^-|-$)/g, "")}-${index}` ||
        cryptoSafeId(),
      text: taskText,
      done,
      createdAt: now,
      updatedAt: now
    });
  });

  return tasks;
}

export function tasksToTodayMarkdown(tasks: ActionItem[]): string {
  const rows = tasks.map((task) => `- [${task.done ? "x" : " "}] ${task.text}`);
  return `${rows.join("\n")}\n`;
}

export function parseActionItemsJson(text: string): ActionItem[] {
  const raw = JSON.parse(text);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item) => item && typeof item.text === "string")
    .map((item) => ({
      id: String(item.id ?? cryptoSafeId()),
      text: String(item.text),
      done: Boolean(item.done),
      createdAt: String(item.createdAt ?? new Date().toISOString()),
      updatedAt: String(item.updatedAt ?? new Date().toISOString())
    }));
}

export function parseChallengesJson(text: string): Challenge[] {
  const raw = JSON.parse(text);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item) => item && typeof item.title === "string")
    .map((item) => ({
      id: String(item.id ?? cryptoSafeId()),
      title: String(item.title),
      description: String(item.description ?? ""),
      attempts: String(item.attempts ?? ""),
      status: item.status === "resolved" ? "resolved" : "open",
      createdAt: String(item.createdAt ?? new Date().toISOString()),
      updatedAt: String(item.updatedAt ?? new Date().toISOString())
    }));
}

export function computeProgressPercent(doneCount: number, totalCount: number): number | null {
  if (totalCount <= 0) return null;
  return Math.round((doneCount / totalCount) * 100);
}

export function cryptoSafeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
