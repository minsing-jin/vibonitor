# Seed Supplement — seed_09b241e20da8

This file supplements the immutable Seed generated on 2026-04-21 from interview session `interview_20260420_153555`. It captures three pieces of original user intent that were weakly represented or missing in the Seed YAML. Treat these as **binding constraints and acceptance criteria** on top of the Seed — any execution, evaluation, or evolution step MUST honor them.

## Gap A — Project scope / roadmap / direction management

**Original intent (user's opening turn, verbatim):**
> "이슈들과 프로젝트 전체 scope와 향후 로드맵과 방향성 추가"

**What the Seed already covers:** kanban board and kanban_issue (issue-level tracking).

**What the Seed misses:** "project scope", "roadmap", and "directional intent" are explicitly distinct from issue-level tracking. These are the North-Star layer that sits ABOVE issues and answers "why does this project exist and where is it going?".

**Reinforcement — additional constraints:**

- Preserve and evolve the existing `.vibomonitor/manifest.yml` schema: `northStar`, `principles`, `currentFocus`, `successMetric`, `milestones[]`. These fields become the project node's "header" surface.
- Each project node in the sidebar MUST expose a **Scope/Roadmap view** distinct from its kanban:
  - `northStar` (single-line vision statement)
  - `principles` (3-7 bullet constraints)
  - `currentFocus` (what we are working on right now)
  - `successMetric` (how we know we succeeded)
  - `milestones[]` (roadmap — ordered with status: todo / doing / done and optional `due`)
- Milestones are first-class citizens and separate from kanban issues. An issue may link to a milestone; a milestone is not itself an issue.
- The Scope/Roadmap view is NOT synced to GitHub Issues (it lives in manifest.yml only) — GitHub milestones are synced separately at the issue level.

**Additional ontology fields (supplementing `VibonitorWorkspace`):**

```yaml
- name: project_scope
  type: object
  description: "North-Star layer of a project node — northStar, principles, currentFocus, successMetric, derived from .vibomonitor/manifest.yml"
  required: true
- name: roadmap_milestone
  type: object
  description: "First-class milestone with id, title, status (todo|doing|done), due, notes — distinct from kanban_issue"
  required: true
```

**Additional acceptance criteria:**

- Each project node renders a Scope view with editable `northStar`, `principles`, `currentFocus`, `successMetric` fields persisted to `manifest.yml`
- Each project node renders a Roadmap view with ordered milestones (drag-reorder, status toggles) persisted to `manifest.yml`
- Milestones are visually and structurally distinct from kanban cards
- Editing scope/roadmap fields never touches GitHub Issues (scope lives locally; only issue-level milestone labels sync)

## Gap F — Motivation / problem statement

**Original intent (user's opening turn, verbatim):**
> "vibecoding할때 터미널은 너무 가독성이 떨어지고, context 스위칭하기가 너무 어려워서"

**What the Seed already covers:** a goal statement listing features.

**What the Seed misses:** the *problem* being solved. Success must be measured against solving it, not merely shipping the feature list.

**Reinforcement — success-principle addendum:**

- Add to `evaluation_principles`:
  ```yaml
  - name: readability_over_raw_terminal
    description: "Any view that replaces a raw-terminal workflow MUST be more readable and scannable than the terminal equivalent — measured qualitatively in user testing"
    weight: 0.85
  - name: context_switch_cost_reduction
    description: "Moving between project / issue / daily note / terminal MUST happen without losing mental context — no forced full-page reloads, no lost terminal state, no re-locating yourself in a tree"
    weight: 0.85
  ```

- Exit condition addendum: MVP is not complete until the user can perform a realistic multi-context session (edit scope → open kanban → open card terminal → write daily note → return to kanban) without manual re-navigation to recover state.

## Gap E — Agent model and effort

**New requirement from 2026-04-21 message, verbatim:**
> "오로보로스는 클로드 코드 사용하는건 모두 opus 4.7 max effort로 진행"

**Binding constraint — all Claude Code invocations by Ouroboros (any stage, any tier) MUST use:**

- Model: `claude-opus-4-7`
- Effort: max (maximum thinking / reasoning depth the runtime allows)
- No silent downgrade to Haiku or any other model

**Applied to Ouroboros config (`~/.ouroboros/config.yaml`, edited 2026-04-21):**
- `economics.default_tier: frontier` (was `frugal`)
- `economics.tiers.frugal.models[0].model: claude-opus-4-7` (was `claude-haiku-4-5-20251001`) — prevents silent downgrade
- `economics.downgrade_success_streak: 9999` (was 5) — blocks automatic downgrade
- `economics.escalation_threshold: 1` (was 2) — faster escalation
- `orchestrator.default_max_turns: 40` (was 10) — allow deeper work

**Additional acceptance criteria for the implementation:**

- Any in-app agent invocation for conflict resolution (3-way merge proposals) and issue-reconstruction discussions MUST target `claude-opus-4-7` with maximum effort
- Model choice is NOT user-configurable in MVP — it is locked to opus-4-7 max-effort by design
- Codex CLI integration retains its own model (non-Claude); only the "Claude Code" path is opus-4-7-locked

## Supplement Meta

- Supplements: `seed_09b241e20da8`
- Created: 2026-04-21
- Authority: binding on all downstream Ouroboros steps (run, evolve, evaluate, ralph, qa)
- Source of truth for gaps: original user interview + 2026-04-21 reinforcement message
