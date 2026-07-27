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
- Commit ref: stage 1 commit (fill in hash at commit time).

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
- Commit ref: stage 2 commit (fill in hash at commit time).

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
