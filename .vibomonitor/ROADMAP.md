# Vibonitor — Non-goal Roadmap

This document mirrors `.vibomonitor/roadmap.yml` in a form suitable for
GitHub display. It captures every item explicitly excluded from the
MVP per the Ouroboros Seed (`.ouroboros/seed.yaml`, constraint
"Non-goals explicitly excluded from MVP"). Each entry is captured here
as the source of truth so deferred work is never lost, even though we
are offline-first and do not auto-file GitHub Issues for these items.

Legend for `complexity`: **S** (< 1 dev-week) · **M** (1–4 weeks) ·
**L** (1–3 months) · **XL** (3+ months).

## Mobile app (iOS + Android)

- **id:** `mobile-app-ios-android`
- **complexity:** XL
- **depends on:** `plugin-api-and-marketplace`

**Why defer:** MVP targets web + desktop runtime parity — the shared UI
bundle assumes a keyboard + pointer interaction model and a file-SSOT
layout that is native to full-size OSes. A mobile client needs a
different interaction story (touch-first, no filesystem), a different
sync tier (offline-capable), and its own PTY story (which mobile
platforms forbid). Shipping alongside desktop would cut MVP scope in
half.

**Likely unblocks:**

- On-the-go daily-note capture
- Push notifications for kanban state changes
- Mobile-only widgets (briefing of the day, next action)

## Plugin API + plugin marketplace

- **id:** `plugin-api-and-marketplace`
- **complexity:** XL
- **depends on:** *(none)*

**Why defer:** An MVP cannot stabilize a plugin surface before the core
product surface is itself stable. Publishing a plugin API before the
kanban, sync, and terminal contracts settle would either lock the core
into premature abstractions or force a hard break on every plugin when
the core evolves. Marketplace is a distribution concern requiring
identity, payments, and trust primitives out of scope for a personal-OS
MVP.

**Likely unblocks:**

- Community-authored agents (non-Claude) and runtimes
- Community kanban column schemas
- Third-party integrations packaged as plugins

## Jira / Linear / non-GitHub issue tracker integration

- **id:** `non-github-issue-trackers`
- **complexity:** L
- **depends on:** `plugin-api-and-marketplace`

**Why defer:** GitHub Issues is the MVP's sync partner because the Seed
picks a single integration (1 project node → 1 GitHub repo) and commits
to full-field round-tripping before broadening. Adding Jira or Linear
requires their own field maps (epics vs. milestones vs. labels), OAuth
flows, and conflict semantics that would fragment the 3-way merge story
we are still hardening.

**Likely unblocks:**

- Enterprise adoption for teams already on Jira/Linear
- Cross-tracker issue mirroring

## Real-time multi-user collaboration

- **id:** `real-time-multi-user-collaboration`
- **complexity:** XL
- **depends on:** *(none)*

**Why defer:** The product is framed as a personal OS — single-user,
local-first, file-SSOT. Real-time collaboration introduces CRDTs / OT,
presence, identity, and conflict semantics that dominate a product's
engineering budget once shipped. The Seed explicitly scopes MVP to
feel-level metrics for one user and defers quantitative multi-user
latency targets.

**Likely unblocks:**

- Pair-vibecoding sessions
- Team-shared daily notes + briefings

---

*Keep this file in sync with `.vibomonitor/roadmap.yml`. The YAML is
the machine-readable source of truth; this markdown is the
human-readable mirror displayed on GitHub.*
