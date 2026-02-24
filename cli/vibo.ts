#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { Command } from "commander";
import chalk from "chalk";
import Table from "cli-table3";
import dotenv from "dotenv";
import clipboard from "clipboardy";
import ora from "ora";
import yaml from "js-yaml";

dotenv.config({ path: ".env.local" });

type MilestoneStatus = "todo" | "doing" | "done";
interface Milestone { id: string; title: string; status: MilestoneStatus }
interface Manifest {
  version: 1;
  northStar: string;
  principles: string[];
  currentFocus: string;
  successMetric: string;
  milestones: Milestone[];
}
interface ProjectConfig {
  id: string;
  name: string;
  description: string;
  github: { owner: string; repo: string };
  manifestPath?: string;
  todayPath?: string;
}
interface Config { projects: ProjectConfig[] }
interface RepoFile { text: string; sha: string }

const WRITE_ENABLED = process.env.VIBO_WRITE_ENABLED === "true";
const STATE_PATH = path.resolve(process.cwd(), ".vibomonitor/state.json");

function readConfig(): Config {
  return JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "vibo.config.json"), "utf-8")) as Config;
}

function ensureState(): { lastFocusedProjectId: string | null; history: string[] } {
  if (!fs.existsSync(path.dirname(STATE_PATH))) fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  if (!fs.existsSync(STATE_PATH)) {
    const initial = { lastFocusedProjectId: null, history: [] as string[] };
    fs.writeFileSync(STATE_PATH, `${JSON.stringify(initial, null, 2)}\n`, "utf-8");
    return initial;
  }
  return JSON.parse(fs.readFileSync(STATE_PATH, "utf-8")) as { lastFocusedProjectId: string | null; history: string[] };
}

function saveState(state: { lastFocusedProjectId: string | null; history: string[] }) {
  fs.writeFileSync(STATE_PATH, `${JSON.stringify(state, null, 2)}\n`, "utf-8");
}

async function github<T>(endpoint: string, init?: RequestInit): Promise<T> {
  const token = process.env.GITHUB_PAT ?? process.env.GITHUB_TOKEN;
  if (!token) throw new Error("GITHUB_PAT is required");

  const res = await fetch(`https://api.github.com${endpoint}`, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init?.headers ?? {})
    }
  });
  if (!res.ok) throw new Error(`GitHub API failed (${res.status}): ${await res.text()}`);
  return (await res.json()) as T;
}

function findProject(id: string): ProjectConfig {
  const project = readConfig().projects.find((p) => p.id === id);
  if (!project) throw new Error(`Unknown id: ${id}`);
  return project;
}

async function readRepoFile(project: ProjectConfig, targetPath: string): Promise<RepoFile | null> {
  try {
    const res = await github<{ content: string; sha: string }>(`/repos/${project.github.owner}/${project.github.repo}/contents/${targetPath}`);
    return { text: Buffer.from(res.content.replace(/\n/g, ""), "base64").toString("utf-8"), sha: res.sha };
  } catch (error) {
    if (String(error).includes("404")) return null;
    throw error;
  }
}

async function writeRepoFile(project: ProjectConfig, targetPath: string, content: string, message: string, sha?: string) {
  const body: { message: string; content: string; sha?: string } = { message, content: Buffer.from(content, "utf-8").toString("base64") };
  if (sha) body.sha = sha;
  await github(`/repos/${project.github.owner}/${project.github.repo}/contents/${targetPath}`, { method: "PUT", body: JSON.stringify(body) });
}

function parseManifest(text: string): Manifest {
  return (text.trim().startsWith("{") ? JSON.parse(text) : yaml.load(text)) as Manifest;
}

function manifestToString(project: ProjectConfig, manifest: Manifest): string {
  if ((project.manifestPath ?? "").endsWith(".json")) return `${JSON.stringify(manifest, null, 2)}\n`;
  return yaml.dump(manifest, { noRefs: true });
}

function parseToday(text: string): Array<{ text: string; done: boolean }> {
  return text
    .split(/\r?\n/)
    .map((line) => line.match(/^- \[( |x|X)]\s+(.*)$/))
    .filter(Boolean)
    .map((m) => ({ text: (m as RegExpMatchArray)[2], done: (m as RegExpMatchArray)[1].toLowerCase() === "x" }));
}

function todayToString(items: Array<{ text: string; done: boolean }>): string {
  return `${items.map((item) => `- [${item.done ? "x" : " "}] ${item.text}`).join("\n")}\n`;
}

function progress(manifest: Manifest | null): number | null {
  if (!manifest || manifest.milestones.length === 0) return null;
  const done = manifest.milestones.filter((m) => m.status === "done").length;
  return Math.round((done / manifest.milestones.length) * 100);
}

async function weekly(project: ProjectConfig): Promise<{ momentum: number; stale: boolean; commits: number; prs: number }> {
  const since = new Date(Date.now() - 7 * 86400000).toISOString();
  const commits = await github<Array<{ sha: string }>>(`/repos/${project.github.owner}/${project.github.repo}/commits?since=${encodeURIComponent(since)}&per_page=100`);
  const pulls = await github<Array<{ merged_at: string | null }>>(`/repos/${project.github.owner}/${project.github.repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100`);
  const prs = pulls.filter((p) => p.merged_at && new Date(p.merged_at).getTime() >= new Date(since).getTime()).length;
  const momentum = commits.length + prs * 2;
  return { momentum, stale: momentum === 0, commits: commits.length, prs };
}

async function renderList(): Promise<void> {
  const cfg = readConfig();
  const state = ensureState();
  const rows = await Promise.all(
    cfg.projects.map(async (project) => {
      const manifestFile = await readRepoFile(project, project.manifestPath ?? ".vibomonitor/manifest.yml");
      const todayFile = await readRepoFile(project, project.todayPath ?? ".vibomonitor/today.md");
      const manifest = manifestFile ? parseManifest(manifestFile.text) : null;
      const wk = await weekly(project);
      const tasks = todayFile ? parseToday(todayFile.text) : [];
      return {
        id: project.id,
        name: project.name,
        progress: progress(manifest) ?? "N/A",
        momentum: wk.momentum,
        nextAction: tasks.find((t) => !t.done)?.text ?? "-",
        stale: wk.stale ? "yes" : "no",
        active: state.lastFocusedProjectId === project.id ? "*" : ""
      };
    })
  );

  const table = new Table({ head: ["ID", "Name", "Progress%", "Momentum7d", "NextAction", "Stale", "Active"] });
  rows.forEach((r) => table.push([r.id, r.name, typeof r.progress === "number" ? `${r.progress}%` : r.progress, r.momentum, r.nextAction, r.stale, r.active]));
  console.log(table.toString());
}

const program = new Command();
program.name("vibo").description("Vibo workstation CLI");

program.command("ls").action(async () => {
  const spin = ora("Loading projects...").start();
  await renderList();
  spin.stop();
});

program.command("status <id>").action(async (id: string) => {
  const project = findProject(id);
  const [manifestFile, todayFile, wk] = await Promise.all([
    readRepoFile(project, project.manifestPath ?? ".vibomonitor/manifest.yml"),
    readRepoFile(project, project.todayPath ?? ".vibomonitor/today.md"),
    weekly(project)
  ]);

  const manifest = manifestFile ? parseManifest(manifestFile.text) : null;
  console.log(chalk.cyan(`${project.name} (${project.id})`));
  console.log(`NorthStar: ${manifest?.northStar ?? "-"}`);
  console.log(`CurrentFocus: ${manifest?.currentFocus ?? "-"}`);
  console.log(`SuccessMetric: ${manifest?.successMetric ?? "-"}`);
  console.log(`Momentum7d: ${wk.momentum} (commit ${wk.commits}, PR ${wk.prs})`);

  if (manifest) {
    const table = new Table({ head: ["id", "title", "status"] });
    manifest.milestones.forEach((ms) => table.push([ms.id, ms.title, ms.status]));
    console.log(table.toString());
  }

  console.log(chalk.gray("\nToday preview:"));
  console.log((todayFile?.text ?? "").split(/\r?\n/).slice(0, 8).join("\n") || "(empty)");
});

program.command("focus <id>").action((id: string) => {
  const state = ensureState();
  state.lastFocusedProjectId = id;
  state.history = [...state.history, `focus ${id}`].slice(-20);
  saveState(state);
  console.log(`Focused: ${id}`);
});

const todo = program.command("todo");

todo.command("add <id> <text>").action(async (id: string, text: string) => {
  const project = findProject(id);
  const targetPath = project.todayPath ?? ".vibomonitor/today.md";
  const currentFile = await readRepoFile(project, targetPath);
  const output = todayToString([{ text, done: false }, ...(currentFile ? parseToday(currentFile.text) : [])]);

  if (!WRITE_ENABLED) {
    console.log(chalk.yellow("Write disabled. Paste this content to today.md:"));
    console.log(output);
    return;
  }
  await writeRepoFile(project, targetPath, output, "chore(vibo): update today", currentFile?.sha);
  console.log(chalk.green("todo added"));
});

todo.command("done <id> <index>").action(async (id: string, indexRaw: string) => {
  const project = findProject(id);
  const targetPath = project.todayPath ?? ".vibomonitor/today.md";
  const currentFile = await readRepoFile(project, targetPath);
  if (!currentFile) throw new Error("today file missing");

  const idx = Number(indexRaw) - 1;
  const tasks = parseToday(currentFile.text);
  if (idx < 0 || idx >= tasks.length) throw new Error("index out of range");
  tasks[idx].done = true;
  const output = todayToString(tasks);

  if (!WRITE_ENABLED) {
    console.log(chalk.yellow("Write disabled. Paste this content to today.md:"));
    console.log(output);
    return;
  }
  await writeRepoFile(project, targetPath, output, "chore(vibo): update today", currentFile.sha);
  console.log(chalk.green("todo updated"));
});

todo.command("rm <id> <index>").action(async (id: string, indexRaw: string) => {
  const project = findProject(id);
  const targetPath = project.todayPath ?? ".vibomonitor/today.md";
  const currentFile = await readRepoFile(project, targetPath);
  if (!currentFile) throw new Error("today file missing");

  const idx = Number(indexRaw) - 1;
  const tasks = parseToday(currentFile.text);
  if (idx < 0 || idx >= tasks.length) throw new Error("index out of range");
  tasks.splice(idx, 1);
  const output = todayToString(tasks);

  if (!WRITE_ENABLED) {
    console.log(chalk.yellow("Write disabled. Paste this content to today.md:"));
    console.log(output);
    return;
  }
  await writeRepoFile(project, targetPath, output, "chore(vibo): update today", currentFile.sha);
  console.log(chalk.green("todo removed"));
});

const ms = program.command("ms");
ms.command("done <id> <milestoneId>").action(async (id: string, milestoneId: string) => {
  const project = findProject(id);
  const targetPath = project.manifestPath ?? ".vibomonitor/manifest.yml";
  const current = await readRepoFile(project, targetPath);
  if (!current) throw new Error("manifest file missing");

  const manifest = parseManifest(current.text);
  manifest.milestones = manifest.milestones.map((item) =>
    item.id === milestoneId ? { ...item, status: item.status === "done" ? "todo" : "done" } : item
  );
  const output = manifestToString(project, manifest);

  if (!WRITE_ENABLED) {
    console.log(chalk.yellow("Write disabled. Paste this manifest content:"));
    console.log(output);
    return;
  }
  await writeRepoFile(project, targetPath, output, "chore(vibo): update manifest milestone", current.sha);
  console.log(chalk.green("milestone toggled"));
});

program.command("brief <id>").option("--copy", "copy to clipboard").action(async (id: string, options: { copy?: boolean }) => {
  findProject(id);
  const res = await fetch(`${process.env.VIBO_WEB_URL ?? "http://localhost:3000"}/api/vibo/brief`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId: id })
  });
  const data = (await res.json()) as { ok: boolean; lines?: string[]; message?: string };
  if (!data.ok || !data.lines) throw new Error(data.message ?? "brief generation failed");

  const text = data.lines.join("\n");
  console.log(text);
  if (options.copy) {
    await clipboard.write(text);
    console.log(chalk.gray("copied to clipboard"));
  }
});

program.command("open <id>").option("--target <target>", "dashboard|repo|prs|issues", "dashboard").action((id: string, opts: { target: string }) => {
  const project = findProject(id);
  const webUrl = process.env.VIBO_WEB_URL ?? "http://localhost:3000";
  const repoBase = `https://github.com/${project.github.owner}/${project.github.repo}`;

  const targetUrl =
    opts.target === "repo"
      ? repoBase
      : opts.target === "prs"
        ? `${repoBase}/pulls`
        : opts.target === "issues"
          ? `${repoBase}/issues`
          : `${webUrl}/project/${id}`;

  console.log(targetUrl);
});

program.command("watch").option("--interval <sec>", "seconds", "8").action(async (opts: { interval: string }) => {
  const intervalMs = Math.max(3, Number(opts.interval)) * 1000;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    process.stdout.write("\x1Bc");
    await renderList();
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
});

program.parseAsync(process.argv).catch((error) => {
  console.error(chalk.red(error instanceof Error ? error.message : String(error)));
  process.exit(1);
});
