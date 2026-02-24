# Vibonitoring (Vibo)

멀티 프로젝트 멀티태스킹을 위한 메타 대시보드입니다.

핵심 원칙:
- GitHub = telemetry(자동 증거)
- `.vibomonitor/*` = 프로젝트 컨텍스트(Source of Truth)
- Progress(마일스톤)와 Momentum(활동량) 분리
- 즉시 명령: Web Command Palette + CLI `vibo`

## Stack
- Next.js App Router + TypeScript + Tailwind
- shadcn 스타일 컴포넌트 (`components/ui/*`)
- CLI: TypeScript + commander

## 프로젝트 메타 파일 스펙
각 프로젝트 레포에서 기본 경로:
- `/.vibomonitor/manifest.yml` (또는 json)
- `/.vibomonitor/today.md`
- `/.vibomonitor/action-items.json` (optional)
- `/.vibomonitor/challenges.json` (optional)
- `/.vibomonitor/briefings/YYYY-MM-DD.md` (optional)

`manifest.yml` 최소 스키마:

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

## 프로젝트 선언 파일
루트 `vibo.config.json`을 Web/CLI 공통 소스로 사용합니다.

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
`.env.local`:

```bash
GITHUB_PAT=ghp_xxx
OPENAI_API_KEY=sk-xxx
VIBO_WRITE_ENABLED=false
VIBO_WEB_URL=http://localhost:3000
```

- `VIBO_WRITE_ENABLED=false`(기본): Web/CLI는 변경 패치 텍스트만 생성
- `VIBO_WRITE_ENABLED=true`: GitHub Contents API로 실제 파일 커밋
  - today 변경: `chore(vibo): update today`
  - manifest 변경: `chore(vibo): update manifest milestone`

## Web 사용
```bash
npm install
npm run dev
```

### 대시보드(`/`)
- 카드에 표시: NorthStar, CurrentFocus, Progress%, Momentum7d, Next Action, Stale
- 정렬: 최근 활발 / 진척 높은 / 업데이트 오래된
- 필터: active only

### 상세(`/project/[id]`)
- Today Tasks, Technical Challenges, Milestones, Daily Briefing
- `Generate summary` 버튼: GitHub 24h 커밋/머지 PR + today/focus를 기반으로 3줄 생성

### Command Palette
- 단축키: `Cmd+K` / `Ctrl+K`
- 액션:
  - Open Project
  - Set Focus Project(localStorage)
  - Add/Done Todo
  - Add Challenge
  - Mark Milestone Done(toggle)
  - Generate Briefing(클립보드 복사)
  - Open GitHub Repo/PRs/Issues

## CLI 사용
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

CLI 로컬 상태 저장:
- `.vibomonitor/state.json`
  - `lastFocusedProjectId`
  - `history`

## 구현 메모
- GitHub 토큰/OpenAI 키는 서버(또는 로컬 CLI env)에서만 사용
- Web write는 route handler(`app/api/vibo/*`)에서만 수행
- Progress = done milestones / total milestones
- Momentum7d = commits + 2 * merged PRs
