# Operator inbox — design (2026-12-19)

## Intent and the why

The night shift's human-in-the-loop is currently its most invisible part: escalations
live inside a markdown report the operator must remember to open, and answers are
hand-written files. The operator experience the product actually promises —
"you are the escalation target, not the babysitter" — needs a surface where the
report comes to the operator and answering feels like replying to a message, not
editing a file. Secondary intent: the interaction must be real, clonable software
(zero external accounts), because the project is a public hackathon artifact others
should be able to run.

## Goals

- `npm run inbox` starts a small local server (default port 7749, env `NIGHT_INBOX_PORT`).
- The page shows the latest morning report as a readable digest (mobile-first),
  with the *Needs your attention* bullets rendered as conversation cards.
- The operator answers inline; submitting appends a structured entry to
  `runs/human-response-<date>.md` — the public ledger stays the source of truth,
  same family of format as the existing hand-written responses.
- Answered-ness is derived, not stored: an escalation counts as answered when a
  human-response file quotes its text (first ~40 chars, fuzzy). No hidden state files.
- Zero-key honest degradation, consistent with the rest of the repo: missing or
  malformed reports render as honest empty states, never fabricated content.
- Tests at the repo's discipline (`ops/inbox-server.test.ts`, `node:test`).

## Non-goals

- Not an admin panel: no start/stop buttons, no config sliders. `npm run night`
  remains how shifts start.
- No push notifications in v1 (email bridge is a follow-up layer).
- No authentication: binds to localhost only; exposing it is the operator's own
  networking decision, documented as such.
- The loop does not read responses programmatically in v1 — the human still
  performs operational actions; the inbox makes the answering frictionless.

## Anti-goals

- Anything that makes the ledger a secondary artifact. If the web surface and the
  files disagree, the files win; the surface is a view.
- No fake interactivity: a reply that writes nothing is worse than no reply box.

## Constraints

- Strict TypeScript, node:test, no native libraries, no frameworks — raw node http,
  consistent with `ops/*`.
- Public repo: no secrets, no operator-identifying content hardcoded.
- The production chain runs from this working tree nightly: changes must be
  additive and tested before commit; the running process must not be disturbed.

## Approaches considered

1. **Telegram/WhatsApp bot** — push-native and familiar, but: WhatsApp has no free
   official bot API; Telegram needs operator account access (unavailable); both add
   an external dependency strangers would have to replicate. Rejected for v1;
   either can return later as a thin notify bridge.
2. **Static generated page** (like the evidence page) — read-only by nature; the
   reply is the whole point. Rejected.
3. **Small localhost server in the repo** (chosen) — self-contained, clonable,
   zero accounts, serves exactly the two things the operator does: read and answer.

## The how, decided

- `ops/inbox-server.ts`: raw `node:http`. GET / renders digest + escalation cards;
  POST /answer validates non-empty text and appends a structured entry to
  `runs/human-response-<today>.md`, quoting the escalation being answered.
- Parsing: morning report sections by stable headings; needs-attention bullets by
  markdown list items. Anything unparsable degrades to an honest empty state.
- UI: same visual language as the evidence page (dark terminal palette, mono type,
  panels), mobile-first single column.
- `npm run inbox` script in package.json; README gains a short operator-inbox
  subsection under "Run your own night shift".

## Left to the builder

- Exact visual composition and copy.
- Follow-up wave: email bridge (`ops/notify-email.ts`, `NIGHT_SMTP_URL`,
  nodemailer, digest at shift end), then footage capture and the v12 video rework.
