# nightcrew

nightcrew fixes tech debt in its own codebase while the team is away. Omega agents triage SonarQube findings and hand safe fixes to Tirion in isolated git worktrees. Worktree tests and merge checks can refuse a change. SonarQube reports the quality gate separately on the scanned commit.

[Live evidence](https://danielll08.github.io/nightcrew/) · [Six-hour run log](https://github.com/danielll08/nightcrew/blob/8b12fc5/runs/nightshift-2026-12-17.md#cycle-cyc-20261217-092--2026-12-17t045308156z) · [SonarQube Cloud](https://sonarcloud.io/summary/new_code?id=danielll08_nightcrew&branch=main) · [Morning report](runs/morning-report-2026-12-17.md)

[![Archived cycle 124: verification passed and merge commit 3cb1a46 recorded](docs/cycle-124-receipt.png)](https://github.com/danielll08/nightcrew/commit/3cb1a46f8ea739856acf74a84a242985774e65bc)

*Selected log lines from cycle 124, typeset for readability. Open the live evidence page and SonarQube Cloud for the latest status.*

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

## Recorded outcomes

- **Self-maintenance:** In [cycle 124](https://github.com/danielll08/nightcrew/blob/8b12fc5/runs/nightshift-2026-12-17.md#cycle-cyc-20261217-124--2026-12-17t130006845z), Tirion changed `ops/morning-report.ts` in the repository that runs the crew. The cycle records successful verification and [merge commit `3cb1a46`](https://github.com/danielll08/nightcrew/commit/3cb1a46f8ea739856acf74a84a242985774e65bc).
- **Unattended run:** Cycles 92–116 record 25 cycles over six hours. The run log includes failures and refusals alongside successful work.
- **Current eligibility evidence:** Use the SonarQube Cloud link above for the current main-branch gate. Historical passes describe their scanned revisions.

Built-with: Tirion
