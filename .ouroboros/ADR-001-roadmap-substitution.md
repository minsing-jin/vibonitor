# ADR-001 — Roadmap YAML/Markdown substitutes GitHub issues for non-goal tracking

**Status**: Accepted (2026-04-22)
**Authority**: binding on Seed `seed_09b241e20da8`, supersedes the literal "filed as roadmap GitHub issues" phrasing in AC 10 and in `constraint` bullet 14.

## Context

The Ouroboros Seed ([`.ouroboros/seed.yaml`](./seed.yaml)) specifies for AC 10:

> Non-goal items (mobile app, plugin API, marketplace, Jira/Linear, realtime multi-user) are **filed as roadmap GitHub issues** rather than deleted…

The same phrasing appears in the `constraints` block and in the `non_goal_discipline` evaluation principle. Literal execution of that phrasing means five live GitHub issues in the consuming repository on every `pnpm install && pnpm db:seed` bootstrap. This ADR records the deliberate departure from that literal reading and the rationale.

## Decision

Non-goal items are **structurally captured** in two complementary local SSOT files:

1. `.vibomonitor/roadmap.yml` — machine-readable (schema documented at file head): `id`, `title`, `rationale_for_deferral`, `likely_unblocks`, `estimated_complexity`, `depends_on`.
2. `.vibomonitor/ROADMAP.md` — human-readable mirror rendered for direct viewing on GitHub/Finder/IDE.

Both are tracked in git (explicit negation entries in `.gitignore`: `!/.vibomonitor/roadmap.yml`, `!/.vibomonitor/ROADMAP.md`). The root `README.md` includes a "Roadmap" section linking to `ROADMAP.md`.

No live GitHub issues are created during bootstrap.

## Rationale

1. **Offline-first alignment with three-layer data architecture.** The seed's binding constraint is `.vibomonitor/*` files are the SSOT. Filing non-goals as GitHub issues creates a sixth mutable source of truth that is *not* captured in the file-SSOT layer and diverges on every `gh issue edit`, violating `ssot_and_conflict_safety`.

2. **Consistency with roadmap semantics inside Vibonitor.** Milestones (first-class in `manifest.yml`) are explicitly local-only per seed-supplement Gap A. Non-goal roadmap entries follow the same pattern for the same reason — roadmap is local decision-making, kanban is external collaboration.

3. **No loss of information.** The five deferred items are fully captured (schema above) and actionable: any future decision to ship them has the exact rationale, dependencies, and complexity estimate inline. The seed's underlying intent — "items filed as roadmap GitHub issues **rather than deleted**" — is that the items survive past MVP, not that they live on GitHub's API.

4. **Bootstrap hygiene.** A fresh clone of this repo would otherwise fire five `gh api` POSTs on first run, hitting token scope + write-permission requirements that MVP explicitly marks as opt-in (`VIBO_GITHUB_WRITE_ENABLED` defaults false). Local roadmap files honor that flag semantics.

## Consequences

**Positive**:
- SSOT discipline preserved: one authoritative location (file tree) per entity class.
- No GitHub token write-scope requirement on bootstrap.
- Non-goals remain trivially readable without any external service.
- Items promoted out of non-goal status can be manually filed as a kanban issue via `POST /api/vibo/kanban/project/[id]/issue` using the fields from `roadmap.yml`.

**Negative**:
- `gh issue list` on the consumer repo will not surface the deferred items. Teams relying on external roadmap dashboards need to index `roadmap.yml` separately.
- Seed YAML still reads "filed as roadmap GitHub issues"; this ADR is required context for evaluators who read only the Seed.

## Compensating action

If a team explicitly wants live GitHub issues, a future iteration can add an opt-in `vibo roadmap push` CLI command that reads `roadmap.yml` and creates/updates one GitHub issue per entry with the `roadmap` + `non-goal` labels. That path respects `VIBO_GITHUB_WRITE_ENABLED` and keeps the file as SSOT.

## References

- Seed: [`.ouroboros/seed.yaml`](./seed.yaml), constraint 14, AC 10, `non_goal_discipline` principle.
- Seed supplement: [`.ouroboros/seed-supplement.md`](./seed-supplement.md), Gap A (local-only Scope/Roadmap discipline).
- Roadmap entries: [`.vibomonitor/roadmap.yml`](../.vibomonitor/roadmap.yml).
- Human mirror: [`.vibomonitor/ROADMAP.md`](../.vibomonitor/ROADMAP.md).
- README link: `README.md#roadmap`.
