# Human response — morning report nightshift 2026-12-18

Written by the human operator after reading the crew's own morning report.
This file is the other half of the handover: the report said what needed a
human; this is the human answering, in the same public ledger.

## What the report escalated, and the answers

### 1. "Please review the delegation limit settings" — done

`NIGHT_MAX_DELEGATIONS` raised 8 → 12 in the production environment
(machine-side env file, outside this repo). Not higher on purpose: the cap
exists so one night cannot burn the model budget on a single repetitive
fixation — which is exactly what night three looked like. Twelve keeps the
scarcity that forces triage to prioritize, while no longer stranding a
12-hour shift after the first few cycles.

### 2. "Manually trigger a cleanup of the coverage-gap" — done, and made permanent

Root cause read from the logs: coverage regeneration is an *operational*
task, but the scan surfaces it as a delegation candidate — so the crew kept
handing `npm run test:coverage` to a coding worker inside an isolated
worktree, where a regenerated artifact can never update the main checkout.
That is why every attempt failed no matter the model state. The loop was
structural, not a model failure.

Answered two ways:

- Ran `node ops/coverage-refresh.ts` directly in the production checkout —
  the artifact is fresh again (84% at time of writing).
- Installed a machine-side timer (`nightcrew-coverage.timer`, hourly) that
  refreshes the artifact in place, the same category of operational
  scaffolding as the night supervisor — disclosed here rather than hidden.

Expected effect: the scan digest stops emitting `coverage-gap` candidates,
and delegation budget stops dying in a worktree that cannot help.

### 3. The three [MAJOR] regex performance issues in `ops/event-stream.ts` — deliberately NOT fixed by hand

These belong to the crew. Fixing them by hand would be faster and would
also destroy the evidence the project exists to produce: a closed loop
where the machine finds, triages, delegates, verifies and merges its own
repairs. The delegation path is now unblocked; the issues are the crew's
to close tonight.

## What was deliberately not changed

- The merge guard. 31 refusals against 9 merges at last count is the
  system working, not failing.
- The probe logic, the triage prompts, the memory format. The night-three
  report is honored by changing the *operational* constraints it named —
  not by rewriting the crew's judgment for it.

— the human the report was written for
