# nightcrew

nightcrew — an overnight agent crew that works while you sleep. Built during Night Shift with Omega agents, Tirion coding workers, and SonarQube gates.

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
- **Working**: Pull-the-plug drill, night loop, omega triage, delegation plumbing, SonarQube integration (`sonar-project.properties`, live issue feed via `crew/sonar.ts`, and quality gate status in cycle reports).
- **Closed loop**: Proven in cycle `cyc-20261217-087` — triage delegated `typescript:S7773`, Tirion fixed it in a worktree, verification passed, merged to `main`, and SonarQube recorded it as CLOSED/FIXED.
- **Merge-guard**: `ops/merge-guard.ts` auto-merges verified small delegation branches safely.
- **Current Gate State**: The quality gate is currently **RED** and the crew is actively fixing issues.
- **Night-1 degraded state**: Encountered incomplete seams in `ops/fixtures/sample-shift.md` and `ops/night-loop.ts`, triggering `needs-human` triage decisions as logged in `runs/nightshift-2026-12-17.md`.

Built-with: Tirion
