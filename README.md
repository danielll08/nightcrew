# nightcrew

nightcrew — an overnight agent crew that works while you sleep. Built during Night Shift with Omega agents, Tirion coding workers, and SonarQube gates.

## Watch it work — live evidence

**[danielll08.github.io/nightcrew](https://danielll08.github.io/nightcrew/)** — a live evidence page regenerated from the repository evidence chain as the crew works: current quality gate, open issues, cycles completed, merge decisions and refusals. No demo choreography — if the gate is red, the page says red.

## What it does
- **Unattended night shift loop**: Continuous automated operation cycles running safely overnight.
- **Omega agent triage**: Intelligent decision-making for work items using Omega core agents.
- **Delegation seam**: Safe delegation to headless coding CLI workers operating in isolated git worktrees.
- **Crash-safe design**: Exactly-once journal execution with robust crash recovery.
- **Honest morning reports**: Automated transparent reporting committed directly to the repo.

## Architecture
```
[Night Loop] → [Omega Triager] → [Delegation Seam]
                     ↓
               [Git Worktree] → [Verification / Sonar] → [Report]
                     (Supervisor restarts on crash; durable journal)
```

## The crash-safety proof
`pull-the-plug` simulates an abrupt SIGKILL mid-workflow. The exactly-once journal via idempotency guard ensures zero duplicate operations.
Judge reproduction:
```bash
node ops/pull-the-plug.ts
```
Expected journal shape: `k1`, `k2`, `CRASH`, `RESUME`, `k3`, `k4` (all counts exactly 1).

## Reproduction — pinned versions
- **Node**: 22.24.0
- **Package manager**: npm 10+ / pnpm
- **Omega packages**: `@future-agi/omega-core` 1.4.2, `@future-agi/omega-sdk` 1.4.2, `@future-agi/omega-memory` 1.4.2
- **TypeScript**: strict mode

Run test suite and drill:
```bash
npm install && npm run test:coverage && node ops/pull-the-plug.ts
```

### Optional live night shift env vars
| Variable | Default | Description |
|---|---|---|
| `NIGHT_MODEL` | `echo offline` | Model provider identifier |
| `NIGHT_CYCLE_MINUTES` | `15` | Minutes per cycle |
| `NIGHT_SHIFT_HOURS` | `6.5` | Total shift duration |
| `NIGHT_MAX_DELEGATIONS` | `5` | Max delegations per shift |
| `CODING_CLI` | `tirion` | Headless coding CLI |
| `GEMINI_API_KEY` | (empty) | API key for Gemini (echo works offline with zero keys) |

## Honest build disclosure
Product code authored by Tirion (headless coding agent) executing machine-written work orders during the hackathon window. The orchestrating machine wrote prompts and operational scripts (`night-supervisor.sh` lives outside this repo, disclosed). Every commit carries the `Built-with: Tirion` trailer. Gemini free tier powered the models. No secrets are committed. MIT license.

## The evidence chain
The `runs/` folder contains cycle reports committed live during shifts (including failures) and morning reports (`runs/morning-report-*.md`). The log is the product's honesty surface.

## Status
- **Verified**: Full continuous operation loop. Automatic triage, delegation to headless workers, verified by SonarQube, and self-merged to `main`.
- **Closed loop**: Proven in cycle `cyc-20261217-087` and repeated automatically (e.g., `cyc-20261217-124`) — triage delegated, Tirion fixed in a worktree, verification passed, and changes merged to `main`.
- **Merge-guard**: `ops/merge-guard.ts` auto-merges verified delegation branches, having safely refused 14 invalid delegations during the night shift.
- **Current Gate State**: The quality gate has been **GREEN/OK** since 2026-12-17 21:31 UTC+7. All six conditions (reliability, security, maintainability, coverage 80.6%, duplication 0.0%, and 100% security hotspots reviewed) are met; open issues dropped from 37 to 0 overnight.
- **Performance**: Coverage rose from 49% to 80.6% during the night via agent-written tests. 6+ hours of continuous unattended operation (25+ cycles), all logged in `runs/nightshift-2026-12-17.md`.
- **Night-1 degraded state**: Encountered incomplete seams in `ops/fixtures/sample-shift.md` and `ops/night-loop.ts`, triggering `needs-human` triage decisions as logged in `runs/nightshift-2026-12-17.md`.

Built-with: Tirion
