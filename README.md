# idnow-trust-mcp

An MCP (Model Context Protocol) server that lets an LLM agent drive the IDnow
Trust Platform sandbox: list verification flows, create sessions, list
sessions, and check a session's status. Runs over stdio with OAuth2
client-credentials auth against the staging environment.

## Requirements

- Node.js `^20.19` or `≥ 22.12` — the floor the dev toolchain actually enforces
  (Vite, pulled in by Vitest). The server itself only needs ≥ 20.6, for native
  `fetch` and `--env-file`.
- npm
- The two staging credentials from the assignment email

## Setup

```bash
npm install
cp .env.example .env   # paste IDNOW_CLIENT_ID and IDNOW_CLIENT_SECRET
npm run build
npm test               # offline — fetch is mocked
npm run smoke          # optional live check: auth → flows → create → get → list
```

Only the two credentials are required; `IDNOW_API_BASE`, `IDNOW_AUTH_BASE`, and
`IDNOW_ENV` default to the staging sandbox (see `.env.example`).

**Secrets.** The assignment allows hardcoding credentials — this is an identity
company, so they live in env vars on purpose; the specifics are under
[Security considerations](#security-considerations).

## Run

An MCP client normally spawns the server itself (next section). To run it
standalone: `npm start` (built) or `npm run dev` (tsx from source) — it speaks
MCP on stdio and waits for a client, so on its own it just sits there; logs go
to stderr.

## Connect a client

**Claude Code** — this repo ships a project-scope [`.mcp.json`](.mcp.json), so
from the repo root (after Setup):

```bash
claude        # approve the "idnow-trust" server when prompted, then /mcp to verify
```

To use it from any directory instead, register at user scope with absolute
paths:

```bash
claude mcp add --scope user idnow-trust -- node --env-file=/ABSOLUTE/PATH/TO/idnow-mcp/.env /ABSOLUTE/PATH/TO/idnow-mcp/dist/index.js
# later: claude mcp remove --scope user idnow-trust
```

**Claude Desktop** — add to `claude_desktop_config.json` (macOS:
`~/Library/Application Support/Claude/`, Windows: `%APPDATA%\Claude\`;
absolute paths, `node` must be on the app's PATH):

```json
{
  "mcpServers": {
    "idnow-trust": {
      "command": "node",
      "args": [
        "--env-file=/ABSOLUTE/PATH/TO/idnow-mcp/.env",
        "/ABSOLUTE/PATH/TO/idnow-mcp/dist/index.js"
      ]
    }
  }
}
```

**MCP Inspector** — `npm run inspect` opens the Inspector UI wired to the
server (via tsx, no build needed).

## Tools

| Tool | Input | Returns |
| ---- | ----- | ------- |
| `list_flows` | — | `{ flows: [{ id, name }], count }` |
| `create_session` | `flow_id` (required); `subject_id` (optional — your reference for the person or case being verified; auto-generated when omitted) | `{ session_id, status, player_url, flow_id, subject_id }` |
| `list_sessions` | `flow_id` (optional — omit to search all flows); `status` (optional — CREATED, RUNNING, EXPIRED, ERROR, ABORTED or COMPLETED, any letter case); `limit` (1–50, default 10) | `{ sessions: [{ session_id, flow_id, status, subject_id, created_at }], count, total }` |
| `get_session` | `session_id` (required) | `{ session_id, status, outcome, subject_id, created_at, updated_at }` |

`player_url` is the link the person being verified opens. `outcome` stays
`NO_OUTCOME` until the flow finishes. `list_sessions` returns newest first and
searches the 50 most recent sessions of each queried flow; `total` counts
sessions existing across those flows before status filtering.

## Design notes

- One-way layering: `tools → trustPlatform → client → tokenManager`. IO (fetch,
  env) is injected at the composition root (`src/index.ts`), so everything
  above it is tested without a network.
- Token handling: the access token is cached until 60 s before expiry;
  concurrent refreshes are single-flight (parallel tool calls share one token
  request); on a 401 the client invalidates the cache and retries exactly once
  — a second 401 becomes a clean auth error.
- Curated outputs: tools return small, flat JSON. The wire's `results` and
  `metadata` carry the verification data (PII) and are deliberately never
  extracted by any tool — the LLM gets the minimum surface it needs.
- Errors: handlers never throw across the MCP boundary. Every failure becomes
  `isError: true` with `{ error: { code, message, hint? } }`; all wording lives
  in `src/errors.ts` (table below). Inputs are validated by zod before any
  network call.
- Logging: stderr only — stdout carries the MCP JSON-RPC stream. No
  `console.log` anywhere; tokens and credentials never appear in logs or
  errors.
- `list_sessions` aggregation: the API only lists sessions per flow, so when
  `flow_id` is omitted the tool fans out one request per flow and merges. There
  is no server-side status query param — the status filter and the
  newest-first sort across flows are client-side.
- Bounded window (surfaced by the eval): `list_sessions` inspects only the
  newest 50 sessions per flow (page 1, size 50), so once a flow exceeds 50
  sessions — this account is at that boundary — older ones drop out of
  filtered results.

### Error taxonomy

| Code | When | The model sees |
| ---- | ---- | -------------- |
| `invalid_request` | 400/422 from the API; or a bad `status` value, rejected before any network call | "Invalid request: \<server detail\>." — `create_session` adds a hint that the flow defines required input data blocks |
| `auth_failed` | token request rejected, or a 401 that survives the single retry | "Authentication with the sandbox failed. Check IDNOW_CLIENT_ID / IDNOW_CLIENT_SECRET (staging credentials)." |
| `forbidden` | 403 | "This API client is not allowed to do that in this environment." |
| `not_found` | 404 | "Flow/Session '\<id\>' not found. Use list_flows / list_sessions to find valid ids." |
| `rate_limited` | 429 | "Rate limited by the sandbox. Wait a moment and retry." |
| `server_error` | 5xx | "Trust Platform error (\<status\>). Try again." |
| `timeout` / `network` | no response within 15 s / DNS, connection refused, … | "Request to the sandbox timed out after 15s." / "Could not reach the sandbox (\<code\>). Check connectivity." |
| `invalid_response` | 2xx body missing expected fields | "Sandbox returned an unexpected response shape — …" |
| `internal` | a bug in this server | a generic message; detail goes to stderr, never to the model |

## Security considerations

- **Credentials live in env vars, nowhere else.** `.env` is gitignored and no
  commit in the repo's history has ever touched it (only `.env.example` is
  tracked, without values). The repo stays private, or ships as a zip that
  includes `.env` for reviewer convenience.
- **Tokens never reach logs or tool output.** The access token exists only in
  the auth/client layer (`tokenManager`, `client`) — `src/tools/` and the API
  adapter never see it — and log lines record URL, status, and expiry, never
  the token itself. Enforced, not just intended: the regression test *"never
  leaks a bearer token from a 5xx body into the tool error text"*
  ([`tests/tools.test.ts`](tests/tools.test.ts)) plants a bearer token in a
  hostile 5xx body and fails if any of it reaches the model-visible error.
- **Least-privilege tool surface.** The Trust Platform's datablocks and files
  endpoints carry the verification data (PII) and are deliberately not exposed
  as tools. Even `get_session` drops the wire body's `results` and `metadata`
  fields — see the curation comment in its handler,
  [`src/tools/getSession.ts`](src/tools/getSession.ts) — and `list_sessions`
  items do the same, so the LLM gets the minimum surface it needs.
- **Dependency audit, parked deliberately.** `npm audit` reports
  GHSA-frvp-7c67-39w9 (moderate) — a path traversal in `@hono/node-server`'s
  `serve-static` on Windows, transitive via the MCP SDK's bundled HTTP
  transport. This server is stdio-only and never loads that transport; to be
  revisited on the next SDK upgrade rather than force-bumped now.

## Testing

`npm test` — 12 vitest tests, no network (the client takes an injected fetch):

- token manager: cached token reused inside the expiry skew; refreshed at the
  boundary; two concurrent `getToken()` calls share one token request;
  `invalidate()` forces a fresh request.
- client: 401 → invalidate + one retry → success; second 401 → clean
  `auth_failed`; timeout → clean error with no retry; a non-JSON error body
  still maps cleanly.
- tools: `create_session` curates the nested create response; `list_sessions`
  merges flows, sorts newest first, filters status case-insensitively and
  truncates at `limit`; an invalid status is rejected with zero fetch calls; a
  bearer token planted in a 5xx body never reaches the tool error text.

## Sandbox notes

- The credentials are a **shared sandbox account** — `list_sessions` reports
  ~47 accumulated sessions from everyone who has used them, not just this
  server.
- The account has one dummy flow, **"Test1"**. Nobody completes it, so fresh
  sessions sit at CREATED/RUNNING and later become EXPIRED. Statuses observed
  live: CREATED, RUNNING, EXPIRED, COMPLETED (the enum also defines ERROR and
  ABORTED).
- Creating a session requires `metadata.subjectId` (a 400 without it) — the
  server sends the tool's `subject_id`, or auto-generates
  `mcp-<yyyymmdd>-<6 hex>` when omitted.
- Get-session is **not** flow-scoped (`/api/v1/{env}/sessions/{id}`) while
  create/list are (`/api/v1/flows/{flowId}/{env}/sessions`) — a deliberate API
  asymmetry, followed as documented.
- Completing the player flow (on this dummy flow, selecting a method is the whole flow) drives the session to COMPLETED with outcome accepted. Unopened sessions move CREATED → RUNNING on the platform side shortly after creation and stay RUNNING until platform-side expiry (observed: still RUNNING after ~13h; sessions from 8 days earlier were EXPIRED).

## Deliverables

- [`TRANSCRIPT.md`](TRANSCRIPT.md) — the three assignment prompts run against
  the finished server from a fresh Claude Code session.
- [`EVAL.md`](EVAL.md) — schema eval: five pre-registered tool-selection and
  chaining cases run in fresh sessions; 5/5 pass on run 1.
- [`ENGINEERING_NOTES.md`](ENGINEERING_NOTES.md) — the log of corrections made
  to AI-generated code during the build.

## Production path

This server is deliberately sandbox-shaped; in production the shape changes in
known ways: webhooks instead of polling `get_session` for status; the
streamable HTTP transport instead of stdio; deployment on AWS via Terraform;
credentials from a secrets manager instead of a `.env` file; and an audit log
of every tool call.

Authentication, per leg: today the client ↔ server connection is a local stdio
pipe — no network endpoint, so the MCP authorization spec does not apply. The
server ↔ Trust Platform leg is OAuth2 client credentials: machine-to-machine,
no user, no browser, no authorization code — hence no PKCE, by design, and
that leg stays client credentials even in production (secret moved to a
secrets manager). What changes in a shared deployment is the first leg: the
server runs the streamable HTTP transport and becomes an OAuth 2.1 protected
resource per the MCP authorization spec — clients onboard via Dynamic Client
Registration instead of manual setup, each user's agent completes an
authorization-code + PKCE flow, and the server validates bearer tokens on
every request.

*Transparency: the core assignment was built within the 3–4 h timebox; the
schema eval, the security section, the CI pipeline, and these notes were added
afterwards as separate, clearly labeled commits.*
