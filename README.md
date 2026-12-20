# nightcrew

[![The live evidence page — regenerates itself every two hours from git history](assets/evidence-hero.png)](https://danielll08.github.io/nightcrew/)

nightcrew fixes tech debt in its own codebase while the team is away — the same repository that operates the crew. Omega agents triage SonarQube findings and hand safe fixes to Tirion workers in isolated git worktrees. Nothing merges unless verification passes: the merge guard refuses more often than it merges — 35 refusals against 18 merges at last count and still growing, all public. SonarQube reports the quality gate independently on the scanned commit.

**Proof in one glance** — all links are real git objects, not screenshots of demos:
- **Self-healing**: the crew triaged a security hotspot in its own operations code (cycle `cyc-20261218-172`), reasoned that earlier failures were *infrastructure, not the task*, retried, and merged the fix itself — [`76c0a2b`](https://github.com/danielll08/nightcrew/commit/76c0a2b8cc7f2844f7d13ed6ba3eebbc082dbbd6)
- **Pull-the-plug, live**: SIGKILL mid-delegation at 05:56:27 UTC ([supervisor log, public, to the second](runs/supervisor-night-1.md)) → restart in 15s → orphaned work recovered → merge guard *refused* the oversized diff three cycles in a row → human review merged after independent verification — [`929ffa9`](https://github.com/danielll08/nightcrew/commit/929ffa9)
- **The memory quote**, verbatim from the shift log: *"prior delegations failed due to infrastructure cli-failed rather than code verification failure"* — memory with semantics, not a log file

[Demo video — 3 minutes](https://youtu.be/q3uqHLH3a1U) · [Live evidence](https://danielll08.github.io/nightcrew/) — including **the organism**: a living replay of the SIGKILL night where every light is a real logged event (heartbeat loop, delegation motes, memory crystal, refusals bouncing at the merge membrane) · [Night-one run log](https://github.com/danielll08/nightcrew/blob/8b12fc5/runs/nightshift-2026-12-17.md#cycle-cyc-20261217-092--2026-12-17t045308156z) · [SonarQube Cloud](https://sonarcloud.io/summary/new_code?id=danielll08_nightcrew&branch=main) · [Morning report](runs/morning-report-2026-12-17.md)

[![Archived cycle 124: verification passed and merge commit 3cb1a46 recorded](docs/cycle-124-receipt.png)](https://github.com/danielll08/nightcrew/commit/3cb1a46f8ea739856acf74a84a242985774e65bc)

*Selected log lines from cycle 124, typeset for readability. Open the live evidence page and SonarQube Cloud for the latest status.*

## What it does
- **Unattended night shift loop**: Continuous automated operation cycles running safely overnight.
- **Omega agent triage**: Intelligent decision-making for work items using Omega core agents.
- **Delegation seam**: Safe delegation to headless coding CLI workers operating in isolated git worktrees.
- **Crash-safe design**: Exactly-once journal execution with robust crash recovery.
- **Honest morning reports**: Automated transparent reporting committed directly to the repo.
- **Observable autonomy**: `ops/event-stream.ts` parses the crew's logs into a typed event stream (delegations, memory reads/writes, merges, refusals, crashes, restarts — 2,980 events across the four nightshift ledgers, 2026-12-16 through 2026-12-19, as of 2026-12-20) with 100% line coverage, and `docs/organism.js` renders that stream as a living ecosystem — the creature on the evidence page. Both are zero-dependency and reusable for your own agents: `node ops/event-stream.ts your-shift-log.md --out events.jsonl`.

## Architecture
```
[Night Loop] → [Omega Triager] → [Delegation Seam]
                     ↓
               [Git Worktree] → [Verification / Sonar] → [Report]
                     (Supervisor restarts on crash; durable journal)
```

![The five stations of one real cycle — typeset artifacts](assets/cycle-anatomy.png)

## Anatomy of one real cycle — typeset excerpts

Not a diagram of what the crew *should* do — what it actually did, faithfully excerpted and typeset for readability from the public shift log (`runs/`, cycle `cyc-20261217-124`); excerpts are rewrapped, and truncated ones end with `...`. Every line is inspectable in the git history of this repo.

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

The same loop can also end in a refusal: oversized diff, failed verification, or an approval-gated risk — and the refusal, not the merge, is what makes the merges worth anything. 35 refusals are in the logs next to the 18 merges, each with the guard's reason.

## The crash-safety proof
`pull-the-plug` simulates an abrupt SIGKILL mid-workflow. The exactly-once journal via idempotency guard ensures zero duplicate operations.
Judge reproduction (fresh clone, Node ≥ 22.18):
```bash
git clone https://github.com/danielll08/nightcrew && cd nightcrew
npm install && node ops/pull-the-plug.ts
```
Expected journal shape: `k1`, `k2`, `CRASH`, `RESUME`, `k3`, `k4` (all counts exactly 1).

## Run your own night shift

The same loop that runs the production shifts is one command, and it works offline with zero API keys:

```bash
git clone https://github.com/danielll08/nightcrew && cd nightcrew
npm install
npm run night
```

With no keys configured, the loop runs in honest degradation: triage uses the offline `echo` model, SonarQube scans report `unavailable — sonar-unconfigured`, cycles still scan, log, commit and write their state — you watch the machinery turn before you hand it real work. To operate for real, set the env vars below (a model key and, for quality gating, a SonarQube token) and point the loop at the repository it should maintain.

**What operating it actually looks like, because the loop is not zero-touch:**

1. **You start the shift** — one command. Each cycle scans the repo, triages with the model, and either delegates a fix to an isolated worktree, waits, or escalates. Nothing merges unless verification passes.
2. **You read the morning report** — written into `runs/` by the crew itself, including what it could not do. Escalations are written in plain language because they are addressed to you.
3. **You answer in the same ledger** — adjust the limits (`NIGHT_MAX_DELEGATIONS`), fix what is operational, and deliberately leave the code issues to the crew. The operator inbox (`npm run inbox`) renders the report and its escalations as a chat surface at `127.0.0.1:7749` — each answer lands verbatim in `runs/human-response-<date>.md`, the public ledger; the page is only a view, the files are the truth. Answered-ness is derived from the ledger itself, never stored as hidden state — `grep` the ledger and the page agree. A real operator response — written after the third night's report — is public at [`runs/human-response-2026-12-19.md`](runs/human-response-2026-12-19.md): the report flagged three regex issues and a delegation cap; the human raised the cap and left the regexes untouched — *"these belong to the crew"* — and the crew merged fixes for all three itself the next night — the merges are in this repo's public history.
4. **The loop remembers** — delegation memory is written back into the log, so the next cycles reason over what already failed or merged. You are the escalation target, not the babysitter.

**The operator console** — `npm run inbox`, then open `http://127.0.0.1:7749`:

```bash
npm run inbox        # serves the morning report + escalations as a chat surface
```

The morning digest renders as the crew wrote it; each escalation is a message bubble with a reply box. Your answer is appended to `runs/human-response-<date>.md` — the same file you could edit by hand, written in the same public format — and the loop's regular cycle commit carries it into git as a public record; the inbox and the shift-complete email read it to mark escalations answered. Escalation answers are not part of the triage scan's input path: only the direction box below feeds future scans. Nothing is stored in the server: restart it, lose nothing, because there is nothing to lose. Binding is `127.0.0.1` by default; `NIGHT_INBOX_HOST`/`NIGHT_INBOX_PORT` override — binding beyond localhost means anyone who can reach the port can write into your ledger, which is your call to make.

The inbox is also where you point the night: the direction box at the top takes your own words — "lean on the remaining regex debt", whatever matters — and appends them to `runs/operator-direction-<date>.md`. The next scan reads direction files less than two days old into the triage digest as the section that *outranks every other signal*; the triager still chooses the concrete work and the guard still decides what merges. You set the lean, the crew picks the cuts — direction, not a task list, because a 60-line-diff crew cannot take large assignments no matter how they arrive.

One page, two sections, zero hidden state. **Overview** re-reads the nightshift ledgers on every load into the numbers of the nights: a figures row, a debt-burndown chart of sonar open issues (degraded scans excluded — a broken thermometer is not a measurement), the shape of each night in outcomes, the rhythm of the last shift one tick per cycle, and the activity feed — merges with their shas, refusals with their reasons, quota walls collapsed into honest `×18` rows. **Chat** is the human half: the direction box and the escalation threads, crew bubbles on the left, your answers on the right. Every chart is hand-drawn SVG computed from `runs/` — no chart library, no framework, no hidden state — and `grep` always agrees with what you see: a live status pill derives the shift's phase from ledger freshness alone, because there is no status file to drift out of sync. The morning report is composed by a model when one is available, with a deterministic fallback that opens by stating it was composed without model assistance; the console parses the report files tolerantly, because the ledger is immutable history and the reader is what adapts.

**Email notifications, optional** — when the shift completes, the loop can push one digest email (cycles, what happened, which escalations need you) so the report comes to you instead of waiting for you to look. Configure `NIGHT_SMTP_USER` + `NIGHT_SMTP_PASS` + `NIGHT_NOTIFY_TO` (a Gmail [app password](https://myaccount.google.com/apppasswords) works — no OAuth setup), or a full `NIGHT_SMTP_URL` for another provider. Unconfigured, the loop logs `notifications unconfigured` and carries on — silence is honest, not an error, the same degradation philosophy as the echo model. The email is the doorbell, not the conversation: replies still land in the ledger, by hand or through the inbox. One email per shift, never per escalation — scarcity applies to attention too.

**Operational warnings, honestly:**
- The loop **commits into the repository it runs in** (bookkeeping `night-run:` commits plus whatever the gate merges). Run it against a repository and branch you own, ideally a clone — never against a working tree with uncommitted work you care about.
- Delegation workers spawn the coding CLI named by `CODING_CLI` as a real process with real token spend on your configured endpoint. The night loop supplies no default: if `CODING_CLI` is unset, no worker process spawns and the cycle records `delegation: failed` (a separate legacy helper in `crew/tirion-subagent.ts` falls back to `echo`). Cap it with `NIGHT_MAX_DELEGATIONS` — scarcity is a design feature, not a limitation.
- The loop is a long-running process; production shifts here run it under a supervising script with automatic restart (machine-specific scaffolding, disclosed in Limitations). For a first shift, a terminal window and the echo model are enough.

## Reproduction — pinned versions
- **Node**: ≥ 22.18.0 (`engines` in package.json)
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
| `NIGHT_CYCLE_MINUTES` | `20` | Minutes per cycle |
| `NIGHT_SHIFT_HOURS` | `6.5` | Total shift duration |
| `NIGHT_MAX_DELEGATIONS` | `3` | Max delegations per shift |
| `CODING_CLI` | (unset) | Headless coding CLI command; no built-in default — unset spawns no worker and the cycle logs `delegation: failed` |
| `GEMINI_API_KEY` | (empty) | API key for Gemini (echo works offline with zero keys) |
| `GOOGLE_API_KEY` | (empty) | Alternate Gemini API key name, checked alongside `GEMINI_API_KEY` |
| `NIGHT_INBOX_PORT` | `7749` | Operator inbox port |
| `NIGHT_INBOX_HOST` | `127.0.0.1` | Operator inbox bind address |
| `NIGHT_SMTP_USER` / `NIGHT_SMTP_PASS` | (empty) | SMTP credentials for shift-complete digest email |
| `NIGHT_SMTP_HOST` | `smtp.gmail.com` | SMTP host for the credentials form |
| `NIGHT_SMTP_PORT` | `465` | SMTP port for the credentials form |
| `NIGHT_NOTIFY_TO` | (empty) | Digest recipient — usually yourself |
| `NIGHT_SMTP_URL` | (empty) | Alternative single-url form: `smtps://user:pass@host[:port]` |

`.env.example` also lists `SONAR_PROJECT_KEY`, `SONAR_ORG_KEY` and `TARGET_REPO`. The two `SONAR_*` names are consumed as GitHub Actions repository variables by the verify workflow (`vars.SONAR_ORG_KEY` / `vars.SONAR_PROJECT_KEY`), not by `core/`, `crew/` or `ops/` code; `TARGET_REPO` is not read anywhere and remains a reserved placeholder.

## Limitations — what's real and what isn't

- **The quality gate evaluates new code.** Legacy open issues (17 at last audit on 2026-12-20 — all MAJOR `typescript:S8786` code smells, 16 in `ops/event-stream.ts` and 1 in `ops/inbox-server.ts`; the overall gate is green) don't block merges — requiring a green overall gate before merging fixes would deadlock the crew against the very debt it exists to burn down. What is enforced per merge: tests pass in the worktree and the diff stays small enough to review. Main-branch CI then scans every merge with `qualitygate.wait=true` — if a merge degraded new-code quality, the verify pipeline goes red in public.
- **Memory is bespoke markdown, not `omega-memory`.** Both packages are installed; the crew deliberately uses prose memory files because the agents *reason over them in language* — the cycle 172 (`cyc-20261218-172`) self-heal (reading prior failures, classifying them as infrastructure-not-code) is the evidence that this choice carries weight. `omega-core` runs the triager and reporter agents and the drill workflow; production delegation calls the coding CLI directly (`safeSpawnSync`, `ops/night-loop.ts`) in a supervised worktree, with the merge guard deciding what merges. `omega-memory`/`omega-sdk` are currently unused.
- **The organism on the evidence page is a replay, not a live feed.** It replays the canonical SIGKILL night's 40 compressed events for the 2026-12-18 window stored in `docs/events.json`. The stats beside it (cycles, merges, gate) *are* live — regenerated from git history every two hours.
- **Verification is conservative by construction.** If a delegation's worktree lacks installed dependencies, verification counts as failed and the merge is refused. This produces honest refusals at the cost of some good work dying in the guard — visible in the refusal count.
- **Free-tier model quota is the binding operational constraint.** When the daily cap is hit, cycles continue but triage logs `unavailable` verbatim instead of fabricating decisions — the morning report of night three documents a quota-dead shift honestly rather than hiding it.
- **The night supervisor script (`night-supervisor.sh`) lives outside this repo** because it is machine-specific operational scaffolding; the crash/restart evidence it produced is in the public logs.
- **Not everything the crew attempted succeeded.** 35 refusals against 18 merges at last count — the ratio is the point: the gate is real.

## Where every credential lives

No secrets are committed anywhere in this repo's history. `SONAR_TOKEN`, model API keys and the target-repo configuration live only in local environment files on the operating machine (see `.env.example` for the shape). SonarCloud project configuration is in `sonar-project.properties` — it contains no secrets.

## Honest build disclosure
Product code authored by Tirion (headless coding agent) executing machine-written work orders during the hackathon window. The orchestrating machine wrote prompts and operational scripts (`night-supervisor.sh` lives outside this repo, disclosed). Crew-authored commits carry the `Built-with: Tirion` trailer; merge commits and some hand-written commits do not (391 of the 501 commits in this history carried it as of the 2026-12-20 audit — count with `git log --format=%B | grep -c '^Built-with: Tirion$'`). Triage ran on Gemini free tier; delegation workers ran deepseek-v4.1-flash through an OpenAI-compatible endpoint. No secrets are committed. MIT license.

## The evidence chain
The `runs/` folder contains cycle reports committed live during shifts (including failures) and morning reports (`runs/morning-report-*.md`). The log is the product's honesty surface.

## Recorded outcomes

- **Self-maintenance:** In [cycle 124](https://github.com/danielll08/nightcrew/blob/8b12fc5/runs/nightshift-2026-12-17.md#cycle-cyc-20261217-124--2026-12-17t130006845z), Tirion changed `ops/morning-report.ts` in the repository that runs the crew. The cycle records successful verification and [merge commit `3cb1a46`](https://github.com/danielll08/nightcrew/commit/3cb1a46f8ea739856acf74a84a242985774e65bc).
- **Unattended run:** Cycles 92–116 record 25 cycles over six hours. The run log includes failures and refusals alongside successful work.
- **Current eligibility evidence:** Use the SonarQube Cloud link above for the current main-branch gate. Historical passes describe their scanned revisions.

Built-with: Tirion
