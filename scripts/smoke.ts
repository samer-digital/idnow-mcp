// Stage 1 smoke: auth + list flows against the REAL sandbox.
// Talks to the API with a raw fetch on purpose — api/client.ts arrives in Stage 2.

import { createTokenManager } from "../src/auth/tokenManager.js";
import { loadConfig } from "../src/config.js";
import { AuthError } from "../src/errors.js";
import { log } from "../src/log.js";

const REQUEST_TIMEOUT_MS = 15_000;
const ERROR_BODY_MAX_CHARS = 300;
const DNS_FAILURE_CODES = new Set(["ENOTFOUND", "EAI_AGAIN"]);

interface ErrorParts {
  name: string;
  message: string;
  code: string | undefined;
}

function causeCode(err: Error): string | undefined {
  const cause: unknown = err.cause;
  if (typeof cause !== "object" || cause === null) return undefined;
  const code = (cause as Record<string, unknown>)["code"];
  return typeof code === "string" ? code : undefined;
}

// Catch variables are `unknown`; undici throws Errors, DOMExceptions, and
// TypeErrors with a `cause` carrying the syscall code — normalize them all.
function errorParts(err: unknown): ErrorParts {
  if (err instanceof Error) {
    return { name: err.name, message: err.message, code: causeCode(err) };
  }
  if (typeof err === "object" && err !== null) {
    const record = err as Record<string, unknown>;
    const name = record["name"];
    const message = record["message"];
    return {
      name: typeof name === "string" ? name : "UnknownError",
      message: typeof message === "string" ? message : String(err),
      code: undefined,
    };
  }
  return { name: "UnknownError", message: String(err), code: undefined };
}

function formatError(parts: ErrorParts): string {
  return `${parts.name}: ${parts.message}${parts.code === undefined ? "" : ` (${parts.code})`}`;
}

function fail(): never {
  log.error("smoke: FAIL");
  process.exit(1);
}

function failAuth(err: unknown): never {
  const parts = errorParts(err);
  log.error(`smoke: token acquisition failed — ${formatError(parts)}`);
  if (err instanceof AuthError && (err.status === 400 || err.status === 401)) {
    log.warn(
      "smoke: hint — check IDNOW_CLIENT_ID / IDNOW_CLIENT_SECRET (staging credentials). " +
        "If they are correct, the sandbox may require client_secret_basic; see CLAUDE.md Verify-first.",
    );
  } else if (
    (err instanceof AuthError && err.status === 404) ||
    (parts.code !== undefined && DNS_FAILURE_CODES.has(parts.code))
  ) {
    log.warn(
      "smoke: hint — auth host may be wrong. Set IDNOW_AUTH_BASE=https://auth.eu.platform.idnow.io " +
        "in .env, re-run, and record which host worked in ENGINEERING_NOTES.md.",
    );
  } else if (parts.name === "TimeoutError") {
    log.warn(`smoke: hint — request timed out after ${REQUEST_TIMEOUT_MS / 1000}s. Check connectivity.`);
  }
  fail();
}

function failFlowsRequest(url: string, err: unknown): never {
  const parts = errorParts(err);
  log.error(`smoke: GET ${url} failed — ${formatError(parts)}`);
  if (parts.name === "TimeoutError") {
    log.warn(`smoke: hint — request timed out after ${REQUEST_TIMEOUT_MS / 1000}s. Check connectivity.`);
  }
  fail();
}

interface ExtractedFlows {
  items: unknown[];
  page: Record<string, unknown> | null;
}

// Confirmed against the live sandbox: collections come wrapped in a pagination
// envelope — { content: [...], page: {...} }.
function extractFlows(body: unknown): ExtractedFlows | null {
  if (typeof body !== "object" || body === null) return null;
  const record = body as Record<string, unknown>;
  const content = record["content"];
  if (!Array.isArray(content)) return null;
  const page = record["page"];
  return {
    items: content,
    page: typeof page === "object" && page !== null ? (page as Record<string, unknown>) : null,
  };
}

const config = loadConfig();
log.info(
  `smoke: config apiBase=${config.apiBase} authBase=${config.authBase} ` +
    `env=${config.environment} clientId=set clientSecret=set`,
);

const tokenManager = createTokenManager({
  fetchFn: fetch,
  now: Date.now,
  authBase: config.authBase,
  clientId: config.clientId,
  clientSecret: config.clientSecret,
});

const token = await tokenManager.getToken().catch((err: unknown) => failAuth(err));
log.info("smoke: token acquired");

const flowsUrl = `${config.apiBase}/api/v1/flows/${config.environment}`;
const flowsRes = await fetch(flowsUrl, {
  headers: { authorization: `Bearer ${token}`, accept: "application/json" },
  signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
}).catch((err: unknown) => failFlowsRequest(flowsUrl, err));

log.info(`smoke: GET ${flowsUrl} -> ${flowsRes.status}`);
if (!flowsRes.ok) {
  const bodyText = await flowsRes.text().catch(() => "");
  log.error(`smoke: flows request rejected. Body starts: ${bodyText.slice(0, ERROR_BODY_MAX_CHARS)}`);
  if (flowsRes.status === 401) {
    log.warn("smoke: hint — token was issued but rejected by the API host. Check IDNOW_API_BASE.");
  }
  fail();
}

const flowsBody: unknown = await flowsRes.json().catch(() => undefined);
const extracted = extractFlows(flowsBody);
if (extracted === null) {
  // Keys only — enough to record the real shape without dumping the body.
  const summary =
    typeof flowsBody === "object" && flowsBody !== null
      ? `top-level keys: ${Object.keys(flowsBody).join(", ")}`
      : `top-level type: ${typeof flowsBody}`;
  log.error(`smoke: unexpected flows response shape (expected { content, page }) — ${summary}`);
  fail();
}

log.info(`smoke: flows count=${extracted.items.length} (envelope: content + page)`);
// The page vocabulary drives Stage 2's list-sessions pagination params.
if (extracted.page === null) {
  log.warn("smoke: flows response has no page object");
} else {
  log.info(`smoke: page ${JSON.stringify(extracted.page)}`);
}
if (extracted.items.length === 0) {
  log.warn("smoke: 0 flows returned — check IDNOW_ENV and the sandbox account setup.");
}
for (const item of extracted.items) {
  if (typeof item !== "object" || item === null) {
    log.warn(`smoke: flow entry is not an object (${typeof item})`);
    continue;
  }
  const record = item as Record<string, unknown>;
  const id = record["id"];
  const name = record["name"];
  const idText = typeof id === "string" || typeof id === "number" ? String(id) : "(no id field)";
  const nameText = typeof name === "string" ? name : "(no name field)";
  log.info(`smoke: flow id=${idText} name="${nameText}"`);
  if (idText === "(no id field)" || nameText === "(no name field)") {
    log.warn(
      `smoke: flow keys: ${Object.keys(record).join(", ")} — record the real field names for Stage 2 types.`,
    );
  }
}

log.info("smoke: OK — auth + list flows green");
