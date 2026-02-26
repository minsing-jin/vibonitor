# Vibonitoring (Vibo)

A multi-project meta dashboard for fast context switching and execution.

Core principles:
- GitHub = telemetry (automated evidence)
- `.vibomonitor/*` = project context (source of truth)
- Separate Progress (milestones) from Momentum (activity)
- Instant commands via Web Command Palette + CLI `vibo`

## Stack
- Next.js App Router + TypeScript + Tailwind
- shadcn-style UI components (`components/ui/*`)
- CLI: TypeScript + commander

## Project Meta File Spec
Default paths in each project repository:
- `/.vibomonitor/manifest.yml` (or JSON)
- `/.vibomonitor/today.md`
- `/.vibomonitor/action-items.json` (optional)
- `/.vibomonitor/challenges.json` (optional)
- `/.vibomonitor/briefings/YYYY-MM-DD.md` (optional)

Minimum `manifest.yml` schema:

```yaml
version: 1
northStar: "..."
principles: ["..."]
currentFocus: "..."
successMetric: "..."
milestones:
  - id: mvp
    title: MVP release
    status: todo # todo | doing | done
    due: "2026-02-28"
    notes: "..."
```

## Project Registry
Use `vibo.config.json` at repository root as the shared source for both Web and CLI.

```json
{
  "projects": [
    {
      "id": "vibonitor",
      "name": "Vibonitor",
      "description": "...",
      "github": { "owner": "your-id", "repo": "vibonitor" },
      "manifestPath": ".vibomonitor/manifest.yml",
      "todayPath": ".vibomonitor/today.md",
      "actionItemsPath": ".vibomonitor/action-items.json",
      "challengesPath": ".vibomonitor/challenges.json"
    }
  ]
}
```

## Environment
Create `.env.local`:

```bash
GITHUB_PAT=ghp_xxx
OPENAI_API_KEY=sk-xxx
VIBO_WRITE_ENABLED=false
VIBO_WEB_URL=http://localhost:3000
```

- `VIBO_WRITE_ENABLED=false` (default): Web/CLI generate patch text only
- `VIBO_WRITE_ENABLED=true`: Web/CLI write to GitHub via Contents API
  - today updates: `chore(vibo): update today`
  - milestone updates: `chore(vibo): update manifest milestone`

## Web Usage
```bash
npm install
npm run dev
```

### Dashboard (`/`)
Each card shows:
- NorthStar
- CurrentFocus
- Progress %
- Momentum7d
- Next Action
- Stale state

Controls:
- Sort: most active / highest progress / most stale
- Filter: active only

### Project Detail (`/project/[id]`)
Includes:
- Today Tasks
- Technical Challenges
- Milestones
- Daily Briefing

Use **Generate summary** to produce a 3-line briefing from:
- recent GitHub commits / merged PRs
- today text
- current focus / milestones

### Command Palette
- Shortcut: `Cmd+K` / `Ctrl+K`
- Actions:
  - Open Project
  - Set Focus Project (localStorage)
  - Add/Done Todo
  - Add Challenge
  - Toggle Milestone Done
  - Generate Briefing (copy to clipboard)
  - Open GitHub Repo / PRs / Issues

## CLI Usage
Run via:
```bash
npm run vibo -- <command>
```

Examples:
```bash
npm run vibo -- ls
npm run vibo -- status vibonitor
npm run vibo -- focus vibonitor
npm run vibo -- todo add vibonitor "Fix command palette latency"
npm run vibo -- todo done vibonitor 1
npm run vibo -- todo rm vibonitor 2
npm run vibo -- ms done vibonitor mvp
npm run vibo -- brief vibonitor --copy
npm run vibo -- open vibonitor --target prs
npm run vibo -- watch --interval 8
```

CLI local state:
- `.vibomonitor/state.json`
  - `lastFocusedProjectId`
  - `history`

## Implementation Notes
- No token exposure in client bundles
- Web write operations only through route handlers (`app/api/vibo/*`)
- Progress = done milestones / total milestones
- Momentum7d = commits + 2 * merged PRs
