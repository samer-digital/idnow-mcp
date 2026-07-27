# CLAUDE.md — IDnow Trust Platform MCP Server (take-home)

Take-home for IDnow (IT Integration Engineer). Build an MCP server that lets an LLM
agent use the IDnow Trust Platform sandbox: list flows, create sessions, list
sessions, get one session. OAuth2 client-credentials with token caching. Timebox
3–4 hours. Scored on: MCP correctness, tool schema quality, auth & endpoint
mapping, robustness, code quality, and my judgment about AI-generated code.

I (Samer) review and commit every stage myself. I must understand every line —
the interviewer may walk through the code with me live.

## Hard rules — never break these

1. **stdio transport: never write to stdout.** stdout carries the MCP JSON-RPC
   stream. All logging goes to **stderr** via `src/log.ts`. No `console.log` anywhere.
2. **Never log or echo secrets.** No client secret, no access token, not even in
   error messages or debug output. Redact.
3. **Tool handlers never throw across the MCP boundary.** Every failure becomes a
   clean result with `isError: true` and a short, actionable message.
4. **Curated outputs.** Tools return small, flat JSON with only the fields the
   LLM needs. Never dump raw API responses.
5. **Small modules, TypeScript strict, no dependency creep.** Allowed deps:
   `@modelcontextprotocol/sdk`, `zod`. Dev: `typescript`, `tsx`, `vitest`,
   `@types/node`. Nothing else without asking me.
6. **MCP SDK API has changed between versions.** Read the README of the
   *installed* SDK version (`node_modules/@modelcontextprotocol/sdk/README.md`)
   before writing server code. Do not trust training-data memory of the API.
7. **After each stage: stop, summarize the diff, and wait for me** to review,
   test, and commit. Small commits with honest messages.
8. **ENGINEERING_NOTES.md:** every time I correct something you generated, append
   an entry: what was generated → what was wrong → the fix → commit ref. Keep it
   factual. This feeds the follow-up interview.
9. **Sandbox reality beats this document.** When a real API response contradicts
   the brief, stop, tell me, we fix the brief together, then continue. If a
   session ends mid-stage, append a 3-line status note at the bottom of this
   file so the next session can pick up cleanly.

## Stack

Node ≥ 20 (native fetch), TypeScript strict, official MCP TypeScript SDK, zod for
tool input schemas, vitest for tests, tsx for dev. Transport: stdio.
Config from environment variables (`node --env-file=.env` in npm scripts).

Env vars: `IDNOW_CLIENT_ID`, `IDNOW_CLIENT_SECRET`,
`IDNOW_API_BASE` (default `https://api.eu.platform.idnow.sx`),
`IDNOW_AUTH_BASE` (default `https://auth.eu.platform.idnow.sx` — separate host
from the API; see Verify-first), `IDNOW_ENV` (default `staging`).
`.env` is gitignored; `.env.example` is committed.

## Code style (what "clean" means here)

- The layering IS the architecture: tools → trustPlatform → client →
  tokenManager. Dependencies point one way only. IO (fetch, env) lives at the
  edges and is injected, so everything above it is testable without a network.
- Named constants, no magic numbers: `TOKEN_EXPIRY_SKEW_MS`,
  `REQUEST_TIMEOUT_MS`, etc.
- All strings the LLM or reviewer reads (tool descriptions, errors, hints) are
  English. Error wording is built only in `errors.ts` — one place to change it.
  Endpoint paths live only in `api/trustPlatform.ts` — hardcoding them in that
  one module is correct; scattering them is not.
- Comments explain *why*, never *what*. No `any`. Functions short enough to
  read without scrolling.
- No design-pattern decoration. The patterns already in this layout are enough,
  and I must be able to name them in the walkthrough: dependency injection
  (fetch fn + token manager passed in), an adapter around the REST API
  (`trustPlatform.ts`), one shared token manager built in the composition root
  (`index.ts`), and single-flight promise reuse in the token manager.

## Endpoint map (sandbox)

Confirmed from https://docs.eu.platform.idnow.sx/docs/integration/quickstart and
the API reference:

| Purpose        | Endpoint |
| -------------- | -------- |
| Token          | `POST {AUTH_BASE}/oidc/token` — OAuth2 client credentials |
| List flows     | `GET {API_BASE}/api/v1/flows/{environment}` → `{ content: Flow[], page }` envelope; flow fields include `id`, `name` |
| Create session | `POST {API_BASE}/api/v1/flows/{flowId}/{environment}/sessions` — JSON body, `{ "metadata": { "subjectId": "…" } }` required (confirmed live) → 201 with `playerUrl` and `sessionContext.{sessionId, sessionStatus}`; status starts `CREATED` (enum: CREATED/RUNNING/EXPIRED/ERROR/ABORTED/COMPLETED) |
| List sessions  | `GET {API_BASE}/api/v1/flows/{flowId}/{environment}/sessions` → same `{ content, page }` envelope (confirmed live), **per flow**; query params `page` + `size`, 1-based — `?number=` is IGNORED (`number` is only the envelope's field name; Stage 3 probe); newest first; items = get-session fields plus `startedAt`, `lastStep`, `flowId`, `flowVersion`, `environment` |
| Get session    | `GET {API_BASE}/api/v1/{environment}/sessions/{sessionId}` → FLAT body (no `sessionContext`): `sessionId`, `sessionStatus`, `outcome` (`NO_OUTCOME` until the flow finishes), `createdAt`, `updatedAt`, `subjectId`, `results`, `metadata` |

`{environment}` = `staging` for this assignment. API calls use
`Authorization: Bearer <token>`.

**Known asymmetry — do not "fix" it:** create and list are flow-scoped under
`/flows/{flowId}/...`; get-session is NOT (`/api/v1/{environment}/sessions/{id}`).
Follow the docs, not symmetry.

### Verify-first (Stage 1, against the real sandbox, before any MCP code)

- **AUTH_BASE — RESOLVED (docs Authenticate page, checked in browser):** auth
  and API are two separate hosts. Sandbox auth base:
  `https://auth.eu.platform.idnow.sx` (docs show the production `.io` pair; the
  quickstart maps `.io` → `.sx` for sandbox). If the token call fails there
  with a DNS error or 404, fall back to `https://auth.eu.platform.idnow.io`
  and record which host worked in ENGINEERING_NOTES.md.
- **Token request encoding — RESOLVED (docs):** `client_secret_post` —
  `application/x-www-form-urlencoded` body
  (`grant_type=client_credentials&client_id=…&client_secret=…`). Response:
  `{ access_token, expires_in (example: 86400), token_type: "Bearer" }`, no
  `refresh_token` (refreshing = requesting a new token). `client_secret_basic`
  is a fallback only if the sandbox rejects the form body — not implemented
  preemptively.
- **List-flows response shape — RESOLVED (live sandbox):** pagination envelope
  `{ content: [ { id, name, … } ], page: { size, number, totalElements,
  totalPages } }`. First page came back with `number: 1` — page numbering
  looks 1-based.
- **Create-session payload — RESOLVED (live sandbox + flow spec):** `{}` is
  rejected (400 "metadata is required"). Every flow requires
  `metadata.subjectId` (the caller's internal reference for the person being
  verified); this dummy flow needs nothing else. The generated flow spec
  advertises `multipart/form-data` with bracketed names, but the docs' nested
  JSON body works live (201) — we send JSON. Flow spec endpoint, verified
  live: `GET {API_BASE}/api/v1/flows/{environment}/{flowId}` — segment order
  reversed vs the session endpoints; used for discovery only, not exposed in
  src/. Stage 3 open decision: where create_session gets `subjectId` (tool
  param vs generated) — see ENGINEERING_NOTES.md.
- **List-sessions pagination — RESOLVED (live sandbox; CORRECTED in Stage 3):**
  the real selector is `page` + `size`, 1-based. Stage 2 concluded "both
  honored" from probes that used value 1 — indistinguishable from the default.
  A page-2 probe shows `?page=2` returns the second page (envelope `number: 2`)
  while `?number=2` silently returns page 1: `?number=` is ignored. Ordering
  is newest-first (descending `createdAt`), verified across pages.

## Module layout

```
src/
  index.ts            # entry: build server, connect stdio transport
  server.ts           # McpServer wiring, registers the 4 tools
  config.ts           # read + validate env, exit(1) with stderr message if missing
  log.ts              # tiny stderr logger: time, level, message
  auth/tokenManager.ts# token cache, single-flight refresh, invalidate()
  api/client.ts       # fetch wrapper: bearer auth, 15s timeout, error normalization, one retry on 401
  api/trustPlatform.ts# listFlows / createSession / listSessions / getSession
  api/types.ts        # Flow, Session, curated output types
  tools/              # one file per tool: schema + handler + output shaping
  errors.ts           # ApiError + mapping to tool error results
scripts/smoke.ts      # auth → flows → create → get → list against real sandbox
tests/                # vitest
```

Rule: `tools/*` never calls `fetch` directly and never sees the token. Layering:
tools → trustPlatform → client → tokenManager.

## Token manager spec

- `getToken()`: return cached token while `now < expiresAt − 60s` (safety skew).
- Single-flight: if a refresh is already running, concurrent callers await the
  same promise. Two parallel tool calls must cause exactly one token request.
- On refresh: store `access_token` and `expiresAt = now + expires_in * 1000`.
- `invalidate()`: drop the cached token. `client.ts` calls it when an API call
  returns 401, then retries that call **once**. Second 401 → clean auth error.
- Auth failures surface as a typed error with a safe message (no secrets).

## Error handling spec

One `mapApiError()` used by every tool. Result shape on failure:
`{ isError: true, content: [{ type: "text", text: JSON.stringify({ error: { code, message, hint? } }) }] }`.

| Case | Message style |
| ---- | ------------- |
| 400 / 422 | "Invalid request: <server detail>." create_session hint: the flow defines required input data blocks; this server sends only `metadata.subjectId` (all this flow needs — other flows may demand more). |
| 401 after retry | "Authentication with the sandbox failed. Check IDNOW_CLIENT_ID / IDNOW_CLIENT_SECRET (staging credentials)." |
| 403 | "This API client is not allowed to do that in this environment." |
| 404 | "<Resource> '<id>' not found. Use list_flows / list_sessions to find valid ids." |
| 429 | "Rate limited by the sandbox. Wait a moment and retry." |
| 5xx | "Trust Platform error (<status>). Try again." |
| network / timeout | "Could not reach the sandbox (<code>). Check connectivity." |

Also validate inputs with zod before any network call.

## The 4 tools (draft — I will edit wording myself)

Every parameter gets `.describe()`. Descriptions tell the model when to use the
tool, what comes back, and what to call next (the assignment scores chaining).

**list_flows** — no params.
Description: "List the identity verification flows available to this account in
the sandbox (staging environment). Returns each flow's id and name. Call this
first: you need a flow id before you can create a session."
Output: `{ flows: [{ id, name }], count }`.

**create_session** — `{ flow_id: string }` ("Id of the flow to run. Get valid
ids from list_flows.").
Description: "Create a new identity verification session for one flow. Returns
the new session's id, its status, and the player URL — the link a person opens
to start the verification. To check on this session later, call get_session
with the returned session id."
Output: `{ session_id, status, player_url, flow_id }`.

**list_sessions** — `{ flow_id?: string, status?: string, limit?: number (1–50, default 10) }`.
`flow_id`: "Only list sessions of this flow. Omit to search across all flows."
`status`: "Only return sessions with this status, for example CREATED or RUNNING."
Description: "List existing verification sessions, most recent first. Returns
id, flow id, and status for each. Use get_session for full details on one
session."
Implementation: the API lists sessions per flow. If `flow_id` is omitted, fetch
flows first and aggregate across them. If the API has no status query param,
filter by status client-side. Say so in the README design notes.
Output: `{ sessions: [{ session_id, flow_id, status }], count }`.

**get_session** — `{ session_id: string }` ("The session id, from
create_session or list_sessions.").
Description: "Get the full details and current status of one verification
session by id. Returns status, outcome when the flow has finished, and
timestamps."
Output: curated `{ session_id, status, outcome?, created_at?, … }` — pick the
useful fields from a real response, drop the rest.

## Build stages

Per stage: start in plan mode (Shift+Tab), agree the plan with me, then execute.
Commit after each stage.

- **Stage 0 (10 min)** — scaffold: package.json (scripts: dev, build, start,
  test, smoke, inspect), tsconfig strict, vitest config, .gitignore,
  .env.example, README stub, empty ENGINEERING_NOTES.md.
- **Stage 1 (35 min)** — config, log, tokenManager, and `scripts/smoke.ts` doing
  auth + list flows against the REAL sandbox. Run it. Resolve all Verify-first
  items here. Nothing else proceeds until smoke is green.
- **Stage 2 (30 min)** — api/client, api/types, api/trustPlatform. Extend smoke:
  create → get → list a session. Run against sandbox.
- **Stage 3 (55 min)** — MCP server + 4 tools per the spec above. Verify with
  MCP Inspector: `npx @modelcontextprotocol/inspector npx tsx src/index.ts`.
- **Stage 4 (40 min)** — error mapping polish (401-retry-once path, 404 hints,
  timeout), then tests (list below).
- **Stage 5 (45 min)** — register in Claude Code, run the 3 demo prompts, save
  TRANSCRIPT.md; write README; finish ENGINEERING_NOTES.md.

## Tests (vitest, ~8–10, mock fetch by injection — client accepts a fetch fn)

- tokenManager: cached token reused before expiry; refreshed after expiry (fake
  timers); two concurrent `getToken()` → one token request; `invalidate()` forces
  a new request.
- client: 401 → invalidate + one retry → success; 401 twice → clean auth error;
  timeout → clean network error; non-JSON error body doesn't crash mapping.
- tools: create_session shapes output correctly from a mocked API response;
  list_sessions client-side status filter; bad input rejected by zod before any
  network call.

## Demo & transcript (deliverable)

1. `claude mcp add idnow-trust -e IDNOW_CLIENT_ID=… -e IDNOW_CLIENT_SECRET=… -- node <abs-path>/dist/index.js`
   (verify with `claude mcp list`, then `/mcp` inside the session).
2. Run exactly the three assignment prompts in a fresh Claude Code session:
   flows → create session for the flow (get the link) → list recent sessions +
   status of the one just created.
3. Save the conversation as `TRANSCRIPT.md` (copy or export). It must show the
   model chaining create_session → get_session/list_sessions on its own.

## README outline

What it is (2 sentences) → Requirements (Node ≥20) → Setup (cp .env.example
.env, paste the two credentials from the assignment email, npm i, npm run
build) → Run → Connect a client (Claude Code command, Claude Desktop JSON
snippet, MCP Inspector one-liner) → Tools table → Design notes (≤10 lines:
token cache + single-flight + 401 retry; curated outputs; error taxonomy;
stderr-only logging; why list_sessions aggregates across flows) → Testing →
Sandbox notes (dummy flow means sessions stay CREATED/RUNNING; get-session path
is not flow-scoped) → link to TRANSCRIPT.md and ENGINEERING_NOTES.md.

Secrets stance for the README: the assignment allows hardcoding, but this is an
identity company — credentials live in env vars on purpose. Repo stays private
(or ships as a zip that includes `.env` for reviewer convenience).

## Definition of done (core — every box before any extras)

- [ ] `npm run smoke` green against the real sandbox (auth → flows → create → get → list)
- [ ] Server connects from Claude Code; all 4 tools visible under `/mcp` and callable
- [ ] The 3 assignment prompts pass in a fresh session, with the model chaining
      create_session → get_session / list_sessions on its own
- [ ] Token proven cached, single-flight, and refreshed-once-on-401 by tests
- [ ] Every case in the error table returns a clean `isError` result — nothing
      crashes the server
- [ ] `npm test` green; README complete; TRANSCRIPT.md saved;
      ENGINEERING_NOTES.md honest

## Beyond the assignment (only after every box above is checked)

Keep these as separate, clearly labeled commits. In priority order — each is
small, and each maps to the role, not to feature count:

1. **Schema eval (~30 min, the showpiece).** The rubric's hardest line is
   "descriptions written so the LLM reliably picks and chains tools" — prove it
   instead of claiming it. In fresh sessions, run 4–5 paraphrases of the three
   prompts ("start a verification", "what happened to that session I made?",
   "any sessions still running?"). Record the tool-call sequence for each in
   `EVAL.md`. If a paraphrase breaks the chain, fix the description and keep the
   before → after in the file.
2. **Security considerations (~10 min).** Short README section: secrets in env
   and never logged; tokens redacted from errors and logs; and one deliberate
   line — the datablocks and files endpoints carry the PII and are intentionally
   NOT exposed as tools, so the LLM gets the minimum surface it needs (least
   privilege).
3. **`.gitlab-ci.yml` (~10 min).** node:20 image, `npm ci && npm test && npm run
   build`. IDnow runs GitLab CI; meet them on their stack.
4. **Production path (~5 min, prose in README).** Webhooks instead of polling
   for status; streamable HTTP transport secured the way the MCP authorization
   spec describes — OAuth 2.1 with PKCE, plus Dynamic Client Registration so
   clients can onboard without manual setup; AWS via Terraform; secrets from a
   secrets manager; audit log of every tool call.

Be transparent in the README: core built within the timebox, extras added
afterwards as clearly separated commits.

## Out of scope — do not build

No webhooks, no datablocks/files/step/actions endpoints, no database, no HTTP
transport, no retry loops beyond the single 401 retry, no extra tools beyond
the four (a `get_flow_spec` tool may be discussed in the README as a natural
next step, not built). Respect the timebox.
