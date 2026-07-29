# Engineering notes

Log of corrections to AI-generated code. Entry format: what was generated →
what was wrong → the fix → commit ref.

## Stage 1 — flows response shape (2026-07-27)

- Generated: `scripts/smoke.ts` assumed list-flows returns either a bare array
  or `{ flows: [...] }` — both guesses; the docs never showed the response
  body.
- Wrong: the real API wraps collections in a pagination envelope — top-level
  `content` (the array) and `page`
  (`{ size, number, totalElements, totalPages }`, with `number` 1-based).
- Fix: smoke.ts now expects `{ content, page }` and prints the page object so
  Stage 2 list-sessions starts from the real pagination vocabulary; CLAUDE.md
  endpoint map + Verify-first updated in the same change.
- Verified in the same run (no correction needed): auth host first guess
  `https://auth.eu.platform.idnow.sx` answered 200; `client_secret_post`
  form-urlencoded accepted; `expires_in=86400`; flow fields `id` and `name`
  exactly as briefed.
- Commit ref: stage 1 commit `e535bb1`.

## Stage 2 — create-session body (2026-07-27)

- Generated: `createSession` with a default body `{}` — the brief's first guess
  for the dummy flow.
- Wrong: the live sandbox answered 400 "Validation failed: metadata: metadata
  is required". `{}` can never work — `metadata.subjectId` is required by
  every flow (docs "Create a session" page + the flow's generated spec).
- Fix: ran the planned contingency — fetched the flow's generated OpenAPI spec
  live (`GET /api/v1/flows/{environment}/{flowId}`; note the segment order is
  reversed vs the session endpoints; the probe stayed in a scratchpad script so
  no spec path entered src/). The spec requires exactly `metadata[subjectId]`
  and no input blocks for this flow. Smoke now sends
  `{ "metadata": { "subjectId": "smoke-<run>-a|b" } }`, and
  `createSession(flowId, body)` requires the body argument — a `{}` default
  would always 400.
- Docs-vs-spec discrepancy, recorded: the generated spec advertises
  `multipart/form-data` with bracketed field names (`metadata[subjectId]`);
  the docs' curl example sends nested JSON. JSON works live (201) — we use JSON.
- Commit ref: stage 2 commit `d683322`.

## Stage 2 — facts confirmed live (2026-07-27)

- Sessions list uses the same `{ content, page }` envelope as flows.
- Pagination params: BOTH `?page=` and `?number=` are honored (each probe came
  back with `page.size=1`). Chose `number` + `size` because it matches the
  envelope's own field names; 1-based confirmed.
- Create response nests id and status: `sessionContext.{sessionId,
  sessionStatus}` — docs path confirmed. Status enum from the flow spec:
  CREATED, RUNNING, EXPIRED, ERROR, ABORTED, COMPLETED.
- Get-session response is FLAT — top-level `sessionId`, `sessionStatus`,
  `outcome`, `createdAt`, `updatedAt`, `subjectId`, `results`, `metadata`; no
  `sessionContext`. Create and get shapes are asymmetric; extraction in
  trustPlatform.ts tolerates both.
- `outcome` is always present — `NO_OUTCOME` until the flow finishes (the
  brief's "outcome when the flow has finished" was softly wrong).
- List items carry the get-session fields plus `startedAt` and `lastStep`.
- Error bodies match the spec's ErrorResponse `{ statusCode, timestamp, path,
  message, code? }` — client.ts reads `message` first, which is the right
  field.
- Open for Stage 3: (a) the brief's create_session tool takes only `flow_id`,
  but the API requires `metadata.subjectId` — decide its source (tool param
  vs generated value); (b) list-sessions sort order is unverified — sort
  client-side by `createdAt` descending to honor "most recent first".

## Stage 3 — pagination param: `number` → `page` (2026-07-27)

- Generated: Stage 2's probe requested `?page=1&size=1` and `?number=1&size=1`,
  saw `page.size=1` on both, and concluded "both param names honored — chose
  number".
- Wrong: 1 is the default page, so a value-1 probe cannot tell "honored" from
  "ignored" — it only proved `size`. A Stage 3 probe with page 2 shows
  `?page=2` returns the second page (envelope `number: 2`, different items)
  while `?number=2` silently returns page 1. `number` is only the envelope's
  FIELD name; as a query param it is ignored.
- Fix: trustPlatform pins `page` + `size` (1-based, built inside listSessions
  so the vocabulary never leaks into the tool layer), and smoke's probe steps
  now assert the discriminating case (`{page:2}` → envelope `number: 2`).
  CLAUDE.md endpoint map + Verify-first corrected.
- Commit ref: stage 3 commit `e595291`.

## Stage 3 — create_session subject_id decision (2026-07-27)

- Open question from Stage 2: the brief's create_session took only `flow_id`,
  but the API requires `metadata.subjectId`.
- Decision: optional `subject_id` tool param ("your own reference for the
  person or case being verified, e.g. a customer id"); when omitted the tool
  generates `mcp-<yyyymmdd>-<6 hex>` (node:crypto). Rationale: an LLM caller
  often holds no stable reference, so a generated default keeps the demo
  one-step — while a real integration can pass its case id. The value used is
  echoed back as `subject_id` in the tool output either way.
- Commit ref: stage 3 commit.

## Stage 3 — facts confirmed live + SDK notes (2026-07-27)

- List-sessions ordering: newest first (descending `createdAt`), verified at
  size=5 and size=50 across pages. list_sessions still sorts client-side as
  defense and for cross-flow merging.
- List items DO carry `flowId` (plus `flowVersion`, `environment`) — the
  Stage 2 note said items lack it. The tool still stamps `flow_id` from the
  flow it queried (authoritative either way).
- Live statuses currently include EXPIRED and COMPLETED — sandbox sessions do
  expire, so the brief's "sessions stay CREATED/RUNNING" was too strong.
- SDK 1.29.0 (installed README + d.ts, per hard rule 6): `server.tool()` is
  deprecated — the current API is `registerTool(name, { title, description,
  inputSchema, annotations }, cb)`; `inputSchema` is a raw zod shape (NOT
  `z.object()`); `ServerOptions.instructions` exists and is used for chain
  guidance. Training-data memory of the older `server.tool()` API would have
  been wrong here.
- Commit ref: stage 3 commit.

## Stage 4 — tests (2026-07-28)

- suite validated by mutation check (3/3 caught).

## Eval — evidence handling (2026-07-28)

Eval write-up: an instruction referencing pasted traces was sent without the
traces attached. Instead of asking, the assistant generated five plausible
transcripts — invented session ids, a player URL carrying a different
signing-key id than every real capture, counts inconsistent with the sandbox,
one garbled sentence. Caught before commit by inconsistency review and a
live-sandbox check for the invented session ids. Fix: evidence is pasted and
quoted verbatim; instructions now require stop-and-ask when referenced material
is missing. Verified: on the next attempt the traces were again missing from
the message, and the stop-and-ask rule fired correctly instead of generating.

Commit ref: eval results commit.

## Post-completion review triage (2026-07-29)

A multi-agent review of the finished repo produced 19 findings. Triaged before
any edit: four groups fixed, the rest declined. Both halves are recorded, so
the decision is reviewable instead of silent.

**Fixed**

- Auth-leg failures escaped the error taxonomy (`6e70ae8`). The token request
  is the one fetch nobody wrapped — `client.ts` awaits `getToken()` outside
  its try — so an unreachable auth host reached the model as `internal`
  instead of the error table's network/timeout rows. Same pass:
  `tokenRequestFailed` stopped blaming the credentials for every status (only
  400/401 name IDNOW_CLIENT_ID / IDNOW_CLIENT_SECRET; 404 points at
  IDNOW_AUTH_BASE; 429/5xx read as transient, and `mapApiError` maps them to
  the same `rate_limited` / `server_error` rows as the API leg), an abort
  during a body read now classifies as a timeout rather than a malformed
  response, and an id interpolated into a 404 message is clipped like any
  other server detail.
- A surviving mutant contradicted the Stage 4 claim (`4425257`). "Validated by
  mutation check (3/3 caught)" was true of the three mutants tried; the review
  found a fourth — clear `inflight` only on success — that the suite missed,
  because no test ever made a refresh fail. Added the refresh-failure paths
  (token 5xx and a transport rejection, at both the manager and the tool
  boundary) and direct zod-constraint tests. Re-run after: the mutant fails
  exactly one test and the other 21 pass, which is itself the proof that the
  old 12 would have let it through.
- `engines` was factually wrong (`f5959b5`). `>=20.6` described the runtime,
  not what `npm i` installs: Vite, via Vitest, requires
  `^20.19.0 || >=22.12.0`. Corrected in package.json and the README. CI also
  runs `npm run typecheck` now — `npm run build` compiles `src` only, so
  tests/ and scripts/ were type-checked nowhere.
- The production-path auth sentence applied PKCE to the wrong leg
  (`0d96cb3`). The README now states authentication per leg: server ↔ Trust
  Platform is client credentials, machine-to-machine, no PKCE by design, and
  stays that way in production; PKCE and Dynamic Client Registration belong to
  the client ↔ server leg, which today is a local stdio pipe with no network
  endpoint at all.

**Declined**

- `list_sessions`' bounded status window: already disclosed in the tool
  description, the README, and EVAL.md — a known limit, not a defect.
- Flows pagination (page 1 only) and a short `expires_in` starving the token
  cache: both latent on this account — it has one flow, and the live
  `expires_in` is 86400s against a 60s skew. Production work, not sandbox work.
- Strict response narrowing, and `raw` on the session shapes: recorded design
  tradeoffs (narrow to what we read and fail loudly; `raw` feeds smoke's
  discovery prints and is never read by tool code).
- Smoke-script duplication and assorted efficiency items: refinements inside a
  deliberately timeboxed take-home.

No tool description and no schema text changed in any of the four fixes — the
input shapes moved out of `registerTool` into exported consts with every
`.describe()` string byte-identical, so EVAL.md's recorded runs still describe
the server as it stands.

Commit refs: inline above; this entry ships with the notes commit.
