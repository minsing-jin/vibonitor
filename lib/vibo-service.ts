import { projectsById } from "@/data/projects";
import type { ActionItem, Challenge, Manifest, ProjectBriefing } from "@/types/manifest";
import type { Project } from "@/types/project";
import {
  getRecentActivity,
  getRepoFileContent,
  getWeeklyActivity,
  updateRepoFileContent,
  GitHubApiError
} from "@/utils/github";
import {
  computeProgressPercent,
  cryptoSafeId,
  parseActionItemsJson,
  parseChallengesJson,
  parseManifest,
  parseTodayTasks,
  stringifyManifest,
  tasksToTodayMarkdown
} from "@/lib/vibo-parsers";
import { summarizeProjectDay, summarizeTodayWork } from "@/utils/summarize";

export interface ProjectContext {
  project: Project;
  manifest: Manifest | null;
  actionItems: ActionItem[];
  challenges: Challenge[];
  todayText: string;
  nextAction: string;
  progressPercent: number | null;
  momentum7d: number;
  stale: boolean;
  recentCommits: number;
  recentMergedPrs: number;
  briefingToday: ProjectBriefing | null;
  errors: string[];
}

function writeEnabled(): boolean {
  return process.env.VIBO_WRITE_ENABLED === "true";
}

async function safeReadFile(project: Project, path: string): Promise<{ text: string; sha: string } | null> {
  try {
    const content = await getRepoFileContent(project.github.owner, project.github.repo, path);
    return { text: content.text, sha: content.sha };
  } catch (error) {
    if (error instanceof GitHubApiError && error.status === 404) return null;
    throw error;
  }
}

function toPatch(path: string, content: string): string {
  return `--- ${path}\n+++ ${path}\n${content}`;
}

export async function loadProjectContext(projectId: string): Promise<ProjectContext> {
  const project = projectsById[projectId];
  if (!project) {
    throw new Error(`Unknown project id: ${projectId}`);
  }

  const errors: string[] = [];

  const [manifestFile, todayFile, actionItemsFile, challengesFile, weekly, recent] = await Promise.all([
    safeReadFile(project, project.manifestPath),
    safeReadFile(project, project.todayPath),
    safeReadFile(project, project.actionItemsPath),
    safeReadFile(project, project.challengesPath),
    getWeeklyActivity(project.github.owner, project.github.repo).catch((e) => {
      errors.push(e instanceof Error ? e.message : "Failed to fetch weekly activity");
      return { since: "", until: "", commits: [], mergedPullRequests: [], momentumScore: 0, stale: true };
    }),
    getRecentActivity(project.github.owner, project.github.repo).catch((e) => {
      errors.push(e instanceof Error ? e.message : "Failed to fetch recent activity");
      return { since: "", commits: [], mergedPullRequests: [] };
    })
  ]);

  let manifest: Manifest | null = null;
  if (manifestFile) {
    try {
      manifest = parseManifest(manifestFile.text);
    } catch (e) {
      errors.push(e instanceof Error ? `manifest parse 실패: ${e.message}` : "manifest parse 실패");
    }
  }

  let actionItems: ActionItem[] = [];
  if (actionItemsFile) {
    try {
      actionItems = parseActionItemsJson(actionItemsFile.text);
    } catch {
      errors.push("action-items.json 파싱 실패");
    }
  } else if (todayFile) {
    actionItems = parseTodayTasks(todayFile.text);
  }

  let challenges: Challenge[] = [];
  if (challengesFile) {
    try {
      challenges = parseChallengesJson(challengesFile.text);
    } catch {
      errors.push("challenges.json 파싱 실패");
    }
  }

  const doneCount = manifest ? manifest.milestones.filter((item) => item.status === "done").length : 0;
  const totalCount = manifest?.milestones.length ?? 0;
  const progressPercent = computeProgressPercent(doneCount, totalCount);

  return {
    project,
    manifest,
    actionItems,
    challenges,
    todayText: todayFile?.text ?? "",
    nextAction: actionItems.find((item) => !item.done)?.text ?? "No open task",
    progressPercent,
    momentum7d: weekly.momentumScore,
    stale: weekly.stale,
    recentCommits: recent.commits.length,
    recentMergedPrs: recent.mergedPullRequests.length,
    briefingToday: null,
    errors
  };
}

export async function mutateProjectAction(input: {
  projectId: string;
  type:
    | "ADD_TODO"
    | "TOGGLE_TODO"
    | "DELETE_TODO"
    | "ADD_CHALLENGE"
    | "TOGGLE_CHALLENGE"
    | "TOGGLE_MILESTONE";
  payload?: Record<string, unknown>;
}): Promise<{ ok: boolean; mode: "write" | "patch"; patch?: string; message: string }> {
  const project = projectsById[input.projectId];
  if (!project) return { ok: false, mode: "patch", message: "Unknown project" };

  const now = new Date().toISOString();
  const doWrite = writeEnabled();

  if (input.type === "ADD_TODO" || input.type === "TOGGLE_TODO" || input.type === "DELETE_TODO") {
    const todayFile = await safeReadFile(project, project.todayPath);
    const current = todayFile ? parseTodayTasks(todayFile.text) : [];

    let next = current;
    if (input.type === "ADD_TODO") {
      const text = String(input.payload?.text ?? "").trim();
      if (!text) return { ok: false, mode: "patch", message: "text is required" };
      next = [{ id: cryptoSafeId(), text, done: false, createdAt: now, updatedAt: now }, ...current];
    }

    if (input.type === "TOGGLE_TODO") {
      const id = String(input.payload?.id ?? "");
      next = current.map((item) => (item.id === id ? { ...item, done: !item.done, updatedAt: now } : item));
    }

    if (input.type === "DELETE_TODO") {
      const id = String(input.payload?.id ?? "");
      next = current.filter((item) => item.id !== id);
    }

    const text = tasksToTodayMarkdown(next);
    if (!doWrite) {
      return {
        ok: true,
        mode: "patch",
        patch: toPatch(project.todayPath, text),
        message: "Write disabled. patch only."
      };
    }

    await updateRepoFileContent({
      owner: project.github.owner,
      repo: project.github.repo,
      path: project.todayPath,
      content: text,
      message: "chore(vibo): update today",
      sha: todayFile?.sha
    });
    return { ok: true, mode: "write", message: "today.md updated" };
  }

  if (input.type === "ADD_CHALLENGE" || input.type === "TOGGLE_CHALLENGE") {
    const challengeFile = await safeReadFile(project, project.challengesPath);
    const current = challengeFile ? parseChallengesJson(challengeFile.text) : [];
    let next = current;

    if (input.type === "ADD_CHALLENGE") {
      const title = String(input.payload?.title ?? "").trim();
      if (!title) return { ok: false, mode: "patch", message: "title is required" };
      next = [
        {
          id: cryptoSafeId(),
          title,
          description: String(input.payload?.description ?? ""),
          attempts: String(input.payload?.attempts ?? ""),
          status: "open",
          createdAt: now,
          updatedAt: now
        },
        ...current
      ];
    }

    if (input.type === "TOGGLE_CHALLENGE") {
      const id = String(input.payload?.id ?? "");
      next = current.map((item) =>
        item.id === id
          ? { ...item, status: item.status === "open" ? "resolved" : "open", updatedAt: now }
          : item
      );
    }

    const text = `${JSON.stringify(next, null, 2)}\n`;
    if (!doWrite) {
      return { ok: true, mode: "patch", patch: toPatch(project.challengesPath, text), message: "Write disabled. patch only." };
    }

    await updateRepoFileContent({
      owner: project.github.owner,
      repo: project.github.repo,
      path: project.challengesPath,
      content: text,
      message: "chore(vibo): update challenges",
      sha: challengeFile?.sha
    });
    return { ok: true, mode: "write", message: "challenges updated" };
  }

  if (input.type === "TOGGLE_MILESTONE") {
    const manifestFile = await safeReadFile(project, project.manifestPath);
    if (!manifestFile) return { ok: false, mode: "patch", message: "manifest file not found" };
    const manifest = parseManifest(manifestFile.text);
    const milestoneId = String(input.payload?.id ?? "");
    const next = {
      ...manifest,
      milestones: manifest.milestones.map((item) =>
        item.id === milestoneId ? { ...item, status: item.status === "done" ? "todo" : "done" } : item
      )
    };
    const content = stringifyManifest(next, project.manifestPath.endsWith(".json"));

    if (!doWrite) {
      return { ok: true, mode: "patch", patch: toPatch(project.manifestPath, content), message: "Write disabled. patch only." };
    }

    await updateRepoFileContent({
      owner: project.github.owner,
      repo: project.github.repo,
      path: project.manifestPath,
      content,
      message: "chore(vibo): update manifest milestone",
      sha: manifestFile.sha
    });

    return { ok: true, mode: "write", message: "manifest updated" };
  }

  return { ok: false, mode: "patch", message: "Unsupported action" };
}

export async function generateBriefing(projectId: string): Promise<{ lines: string[]; source: string }> {
  const context = await loadProjectContext(projectId);
  const recent = await getRecentActivity(context.project.github.owner, context.project.github.repo);
  const commits = recent.commits.map((c) => c.message);
  const prTitles = recent.mergedPullRequests.map((p) => p.title);

  const milestonesSummary = context.manifest
    ? context.manifest.milestones.map((m) => `${m.title}:${m.status}`).join(", ")
    : "";

  try {
    const lines = await summarizeProjectDay({
      todayText: context.todayText,
      commits,
      prTitles,
      currentFocus: context.manifest?.currentFocus ?? "",
      milestonesSummary
    });
    return { lines, source: "ai" };
  } catch {
    const lines = await summarizeTodayWork({ commits, prTitles });
    return { lines, source: "fallback" };
  }
}
