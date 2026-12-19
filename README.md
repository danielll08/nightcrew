# nightcrew

nightcrew fixes tech debt in its own codebase while the team is away — the same repository that operates the crew. Omega agents triage SonarQube findings and hand safe fixes to Tirion workers in isolated git worktrees. Nothing merges unless verification passes: the merge guard refuses more often than it merges — 31 refusals against 9 merges at last count and still growing, all public. SonarQube reports the quality gate independently on the scanned commit.

**Proof in one glance** — all links are real git objects, not screenshots of demos:
- **Self-healing**: the crew triaged a security hotspot in its own operations code, reasoned that earlier failures were *infrastructure, not the task*, retried, and merged the fix itself — [`76c0a2b`](https://github.com/danielll08/nightcrew/commit/76c0a2b8cc7f2844f7d13ed6ba3eebbc082dbbd6)
- **Pull-the-plug, live**: SIGKILL mid-delegation → supervisor restart in 15s → orphaned work recovered → merge guard *refused* the oversized diff three cycles in a row → human review merged after independent verification — [`929ffa9`](https://github.com/danielll08/nightcrew/commit/929ffa9)
- **The memory quote**, verbatim from the shift log: *"prior delegations failed due to infrastructure cli-failed rather than code verification failure"* — memory with semantics, not a log file

[Live evidence](https://danielll08.github.io/nightcrew/) — including **the organism**: a living replay of the SIGKILL night where every light is a real logged event (heartbeat loop, delegation motes, memory crystal, refusals bouncing at the merge membrane) · [Night-one run log](https://github.com/danielll08/nightcrew/blob/8b12fc5/runs/nightshift-2026-12-17.md#cycle-cyc-20261217-092--2026-12-17t045308156z) · [SonarQube Cloud](https://sonarcloud.io/summary/new_code?id=danielll08_nightcrew&branch=main) · [Morning report](runs/morning-report-2026-12-17.md)

[![Archived cycle 124: verification passed and merge commit 3cb1a46 recorded](docs/cycle-124-receipt.png)](https://github.com/danielll08/nightcrew/commit/3cb1a46f8ea739856acf74a84a242985774e65bc)

*Selected log lines from cycle 124, typeset for readability. Open the live evidence page and SonarQube Cloud for the latest status.*

## What it does
- **Unattended night shift loop**: Continuous automated operation cycles running safely overnight.
- **Omega agent triage**: Intelligent decision-making for work items using Omega core agents.
- **Delegation seam**: Safe delegation to headless coding CLI workers operating in isolated git worktrees.
- **Crash-safe design**: Exactly-once journal execution with robust crash recovery.
- **Honest morning reports**: Automated transparent reporting committed directly to the repo.
- **Observable autonomy**: `ops/event-stream.ts` parses the crew's logs into a typed event stream (delegations, memory reads/writes, merges, refusals, crashes, restarts — 1,206 events across three nights) with 100% line coverage, and `docs/organism.js` renders that stream as a living ecosystem — the creature on the evidence page. Both are zero-dependency and reusable for your own agents: `node ops/event-stream.ts your-shift-log.md --out events.jsonl`.

## Architecture
```
[Night Loop] → [Omega Triager] → [Delegation Seam]
                     ↓
               [Git Worktree] → [Verification / Sonar] → [Report]
                     (Supervisor restarts on crash; durable journal)
```

## Anatomy of one real cycle — verbatim

Not a diagram of what the crew *should* do — what it actually did, copied character-for-character from the public shift log (`runs/`, cycle `cyc-20261217-124`). Every line is inspectable in the git history of this repo.

**1. FIND — SonarQube opens an issue on the crew's own code**
```
- gate: ERROR
- open-issues: 20 — top:
  - [MINOR] typescript:S7773 ops/morning-report.ts:68 — Prefer `Number.parseInt` over `parseInt`.
```

**2. PLAN — the Omega triager reads the scan and decides** (machine-written JSON in the log)
```
triage: {"action": "delegate", "risk": "safe",
  "task": "Fix typescript:S7773 in ops/morning-report.ts:68 by replacing parseInt with Number.parseInt.",
  "reason": "The sonar section reports an open minor typescript issue at ops/morning-report.ts:68 that is safe and mechanical to fix."}
```

**3. BUILD — a Tirion worker is spawned into an isolated git worktree**
```
delegation: spawned - cli exit 0, branch night/cyc-20261217-124, +1 commits vs main
```

**4. VERIFY — tests and checks must pass, or the branch dies quietly**
```
verification: passed
```

**5. MERGE — the gate admits the work and the verdict is written to memory for the next agent**
```
merge: merged 3cb1a46f8ea739856acf74a84a242985774e65bc
```
```
## delegation memory
- cyc-20261217-124: merged — Fix typescript:S7773 in ops/morning-report.ts:68 ...
```

The same loop can also end in a refusal: oversized diff, failed verification, or an approval-gated risk — and the refusal, not the merge, is what makes the merges worth anything. 31 refusals are in the logs next to the 9 merges, each with the guard's reason.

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
