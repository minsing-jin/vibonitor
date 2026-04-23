/**
 * GET /api/vibo/daily-note/aggregate?date=YYYY-MM-DD&projectId=...
 *
 * Build the readonly sections shown under the editor on the daily-
 * note page (AC 7). Data sources:
 *   - kanban_issues with `updated_at` in the last 24h, grouped by
 *     new status. We look at `updated_at` rather than a dedicated
 *     "move" log because the write path always stamps `updated_at`
 *     on a status change (see `kanban-issues.repository.ts`).
 *   - terminal_sessions whose `last_active_at` is in the same
 *     24h window. For each we surface `cwd` and the last 6 commands
 *     from `command_history`.
 *   - GitHub commits + merged PRs from `getRecentActivity()` — only
 *     when a `projectId` was passed AND it matches a configured
 *     project in `data/projects.ts` (the top-level legacy config).
 *
 * The briefing line generation is intentionally split into a
 * separate call from the client (see `/api/vibo/agent/briefing`) so
 * this aggregate endpoint stays cheap + cacheable.
 */

import { NextResponse } from "next/server";
import { getRepositoryRegistry } from "../../../../../lib/db/registry";

export const runtime = "nodejs";

interface DailyNoteKanbanMove {
  issueId: string;
  title: string;
  fromStatus: string;
  toStatus: string;
  at: string;
}

interface DailyNoteTerminalActivity {
  sessionId: string;
  title: string;
  cwd: string;
  lastActiveAt: string;
  recentCommands: string[];
}

interface DailyNoteGithubActivity {
  repoFullName: string;
  commits: Array<{ sha: string; message: string; author: string; at: string; url: string }>;
  mergedPullRequests: Array<{
    number: number;
    title: string;
    mergedAt: string;
    url: string;
    authorLogin: string;
  }>;
}

interface DailyNoteSections {
  date: string;
  kanbanMoves: DailyNoteKanbanMove[];
  terminalActivity: DailyNoteTerminalActivity[];
  githubActivity: DailyNoteGithubActivity | null;
}

function dayBounds(date: Date): { start: Date; end: Date } {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  const end = new Date(date);
  end.setHours(23, 59, 59, 999);
  return { start, end };
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const dateParam = url.searchParams.get("date");
  const projectId = url.searchParams.get("projectId") ?? undefined;
  const date = dateParam ? new Date(`${dateParam}T00:00:00Z`) : new Date();
  if (Number.isNaN(date.getTime())) {
    return NextResponse.json({ ok: false, message: "invalid date" }, { status: 400 });
  }

  const { start, end } = dayBounds(date);
  const sections: DailyNoteSections = {
    date: date.toISOString().slice(0, 10),
    kanbanMoves: [],
    terminalActivity: [],
    githubActivity: null,
  };

  try {
    const registry = await getRepositoryRegistry();

    // --- Kanban moves ---
    // We don't keep a move log yet; instead we treat every issue
    // whose updated_at falls in the day as a "move" and surface its
    // current status. This is a simplification the AC 7 spec
    // explicitly allows ("group by new status").
    const allIssues = await registry.kanbanIssues.list();
    for (const issue of allIssues) {
      const updated = new Date(issue.updated_at);
      if (updated >= start && updated <= end) {
        sections.kanbanMoves.push({
          issueId: issue.id,
          title: issue.title,
          fromStatus: "", // historical from-state not tracked yet
          toStatus: issue.status,
          at: issue.updated_at,
        });
      }
    }
    sections.kanbanMoves.sort((a, b) => (a.at < b.at ? 1 : -1));

    // --- Terminal activity ---
    const sessions = await registry.terminalSessions.list();
    for (const session of sessions) {
      const last = new Date(session.last_active_at);
      if (last >= start && last <= end) {
        sections.terminalActivity.push({
          sessionId: session.id,
          title: session.title,
          cwd: session.cwd,
          lastActiveAt: session.last_active_at,
          recentCommands: session.command_history.slice(-6),
        });
      }
    }
    sections.terminalActivity.sort((a, b) => (a.lastActiveAt < b.lastActiveAt ? 1 : -1));

    // --- GitHub activity ---
    if (projectId) {
      try {
        // Resolution order: appMeta `project:<id>:github` pointer
        // (written by POST /api/vibo/tree for sidebar-created projects)
        // first, then legacy `data/projects.ts` lookup. Dynamic imports
        // keep the non-project case cheap.
        const githubModule = (await import("@vibonitor/core/github")) as {
          getRecentActivity: (
            owner: string,
            repo: string
          ) => Promise<{
            since: string;
            commits: Array<{
              sha: string;
              message: string;
              authorName: string;
              authorDate: string;
              url: string;
            }>;
            mergedPullRequests: Array<{
              id: number;
              number: number;
              title: string;
              mergedAt: string;
              authorLogin: string;
              url: string;
            }>;
          }>;
        };

        let resolvedOwner: string | null = null;
        let resolvedRepo: string | null = null;

        try {
          const meta = await registry.appMeta.get(
            `project:${projectId}:github`
          );
          if (meta?.value) {
            const parsed = JSON.parse(meta.value) as unknown;
            if (
              parsed &&
              typeof parsed === "object" &&
              "owner" in parsed &&
              "repo" in parsed &&
              typeof (parsed as { owner: unknown }).owner === "string" &&
              typeof (parsed as { repo: unknown }).repo === "string"
            ) {
              resolvedOwner = (parsed as { owner: string }).owner;
              resolvedRepo = (parsed as { repo: string }).repo;
            }
          }
        } catch {
          // appMeta read or JSON.parse failed — fall through to legacy.
        }

        if (!resolvedOwner || !resolvedRepo) {
          const projectsModule = (await import(
            "@vibonitor/core/data/projects"
          )) as {
            projectsById?: Record<
              string,
              { github: { owner: string; repo: string } }
            >;
          };
          const project = projectsModule.projectsById?.[projectId];
          if (project) {
            resolvedOwner = project.github.owner;
            resolvedRepo = project.github.repo;
          }
        }

        if (resolvedOwner && resolvedRepo) {
          const recent = await githubModule.getRecentActivity(
            resolvedOwner,
            resolvedRepo
          );
          sections.githubActivity = {
            repoFullName: `${resolvedOwner}/${resolvedRepo}`,
            commits: recent.commits.map((c) => ({
              sha: c.sha,
              message: c.message,
              author: c.authorName,
              at: c.authorDate,
              url: c.url,
            })),
            mergedPullRequests: recent.mergedPullRequests.map((p) => ({
              number: p.number,
              title: p.title,
              mergedAt: p.mergedAt,
              url: p.url,
              authorLogin: p.authorLogin,
            })),
          };
        }
      } catch {
        // GitHub integration is optional — if the PAT isn't set or
        // neither appMeta nor `data/projects.ts` can resolve, we
        // silently ship an empty github section so the rest of the
        // page still renders.
        sections.githubActivity = null;
      }
    }

    return NextResponse.json({ ok: true, sections });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, message, sections }, { status: 500 });
  }
}
