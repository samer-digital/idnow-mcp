// Stage 2 smoke: the full journey against the REAL sandbox —
// auth → list flows → create ×2 → get → paginated list. All API traffic goes
// through trustPlatform → client → tokenManager; smoke owns no fetch calls.
// The flow id is discovered from list-flows at runtime, never hardcoded.

import { createApiClient } from "../src/api/client.js";
import { createTrustPlatform, extractSessionId } from "../src/api/trustPlatform.js";
import { createTokenManager } from "../src/auth/tokenManager.js";
import { loadConfig } from "../src/config.js";
import { ApiError, AuthError } from "../src/errors.js";
import { log } from "../src/log.js";

const STEP_COUNT = 7;
const FINAL_LIST_SIZE = 50;
const DNS_FAILURE_CODES = new Set(["ENOTFOUND", "EAI_AGAIN"]);

// Undici-style errors carry the syscall code on `cause`; DOMExceptions may not
// be Error subclasses, so nothing here relies on instanceof.
function causeCode(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const cause: unknown = (err as Record<string, unknown>)["cause"];
  if (typeof cause !== "object" || cause === null) return undefined;
  const code = (cause as Record<string, unknown>)["code"];
  return typeof code === "string" ? code : undefined;
}

function describeError(err: unknown): string {
  if (err instanceof ApiError) {
    const status = err.status === undefined ? "" : ` status=${err.status}`;
    const detail = err.detail === undefined ? "" : ` detail="${err.detail}"`;
    return `ApiError kind=${err.kind} code=${err.code}${status}${detail} — ${err.message}`;
  }
  if (err instanceof Error) {
    const code = causeCode(err);
    return `${err.name}: ${err.message}${code === undefined ? "" : ` (${code})`}`;
  }
  if (typeof err === "object" && err !== null) {
    const record = err as Record<string, unknown>;
    const name = typeof record["name"] === "string" ? record["name"] : "UnknownError";
    const message = typeof record["message"] === "string" ? record["message"] : String(err);
    return `${name}: ${message}`;
  }
  return `UnknownError: ${String(err)}`;
}

function fail(): never {
  log.error("smoke: FAIL");
  process.exit(1);
}

// Hints mirror Stage 1: bad creds, wrong auth host, connectivity.
function printHints(err: unknown): void {
  if (err instanceof AuthError) {
    if (err.status === 400 || err.status === 401) {
      log.warn(
        "smoke: hint — check IDNOW_CLIENT_ID / IDNOW_CLIENT_SECRET (staging credentials). " +
          "If they are correct, the sandbox may require client_secret_basic; see CLAUDE.md Verify-first.",
      );
    } else if (err.status === 404) {
      log.warn(
        "smoke: hint — auth host may be wrong. Set IDNOW_AUTH_BASE=https://auth.eu.platform.idnow.io " +
          "in .env, re-run, and record which host worked in ENGINEERING_NOTES.md.",
      );
    }
    return;
  }
  if (err instanceof ApiError && (err.kind === "timeout" || err.kind === "network")) {
    log.warn("smoke: hint — connectivity problem. Check network access to the sandbox hosts.");
    return;
  }
  const code = causeCode(err);
  if (code !== undefined && DNS_FAILURE_CODES.has(code)) {
    log.warn(
      "smoke: hint — DNS failure on the auth host. Try IDNOW_AUTH_BASE=https://auth.eu.platform.idnow.io " +
        "and record which host worked in ENGINEERING_NOTES.md.",
    );
  }
}

function failStep(stepNo: number, what: string, err: unknown): never {
  log.error(`smoke[${stepNo}/${STEP_COUNT}] ${what} failed — ${describeError(err)}`);
  printHints(err);
  fail();
}

function failCreate(stepNo: number, err: unknown): never {
  if (err instanceof ApiError && (err.status === 400 || err.status === 422)) {
    log.error(
      `smoke[${stepNo}/${STEP_COUNT}] create session rejected — ${describeError(err)}`,
    );
    log.warn(
      "smoke: hint — metadata.subjectId is required by every flow (docs + live flow spec). If it " +
        "was sent, fetch the flow's OpenAPI spec ('Get flow OpenAPI spec' in the API reference), " +
        "compare the required data blocks, and record the finding in ENGINEERING_NOTES.md.",
    );
    fail();
  }
  failStep(stepNo, "create session", err);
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
const client = createApiClient({ fetchFn: fetch, tokenManager, apiBase: config.apiBase });
const platform = createTrustPlatform(client, config.environment);

// --- 1/7: list flows, discover the flow id ---------------------------------

const flowsPage = await platform
  .listFlows()
  .catch((err: unknown) => failStep(1, "list flows", err));
const flow = flowsPage.content[0];
if (flow === undefined) {
  log.error(
    `smoke[1/${STEP_COUNT}] 0 flows returned — check IDNOW_ENV and the sandbox account setup.`,
  );
  fail();
}
const flowId = flow.id;
log.info(
  `smoke[1/${STEP_COUNT}] flows ok — count=${flowsPage.content.length} ` +
    `page=${JSON.stringify(flowsPage.page)} → using flow id=${flowId} name="${flow.name}"`,
);

// --- 2/7: create the first session ------------------------------------------
// {} was the brief's first guess and the sandbox rejected it: the live flow
// spec requires exactly metadata.subjectId (no input blocks for this dummy
// flow). JSON body per the docs' curl example — the spec advertises
// multipart/form-data, but the 400 for {} proved the server parses JSON.

const RUN_STAMP = Date.now().toString(36);
const subjectIdFor = (suffix: string): string => `smoke-${RUN_STAMP}-${suffix}`;

const firstSubjectId = subjectIdFor("a");
const first = await platform
  .createSession(flowId, { metadata: { subjectId: firstSubjectId } })
  .catch((err: unknown) => failCreate(2, err));
log.info(
  `smoke[2/${STEP_COUNT}] create ok — subjectId=${firstSubjectId} ` +
    `sessionId=${first.sessionId ?? "(missing)"} status=${first.sessionStatus ?? "(missing)"} ` +
    `playerUrl=${first.playerUrl ?? "(missing)"}`,
);

// Verify the docs' claim about where the id lives (sessionContext.sessionId).
const firstContext: unknown = first.raw["sessionContext"];
const idViaDocsPath =
  typeof firstContext === "object" &&
  firstContext !== null &&
  typeof (firstContext as Record<string, unknown>)["sessionId"] === "string";
log.info(
  `smoke: create id docs-path check — sessionContext.sessionId ${
    idViaDocsPath ? "present (docs confirmed)" : "ABSENT — record the real id location (rule 9)"
  }`,
);
if (first.sessionId === undefined || first.playerUrl === undefined) {
  log.warn(`smoke: create response top-level keys: ${Object.keys(first.raw).join(", ")}`);
}
const firstId = first.sessionId;
if (firstId === undefined) {
  log.error("smoke: no session id found in the create response — cannot continue the journey.");
  fail();
}

// --- 3/7: get the session via the NON-flow-scoped path ---------------------

const details = await platform
  .getSession(firstId)
  .catch((err: unknown) => failStep(3, "get session (non-flow-scoped path)", err));
log.info(
  `smoke[3/${STEP_COUNT}] get ok — status=${details.sessionStatus ?? "(missing)"} ` +
    `outcome=${details.outcome ?? "(none)"}`,
);
log.info(`smoke: get-session top-level keys: ${Object.keys(details.raw).join(", ")}`);
// Printed in full exactly once, on purpose: our own just-created test session
// on a dummy flow (no real user data), and Stage 3 needs the real field names
// to pick curated tool outputs.
log.info(`smoke: get-session full body:\n${JSON.stringify(details.raw, null, 2)}`);

// --- 4/7: create a second session so pagination probing is meaningful ------

const second = await platform
  .createSession(flowId, { metadata: { subjectId: subjectIdFor("b") } })
  .catch((err: unknown) => failCreate(4, err));
const secondId = second.sessionId;
if (secondId === undefined) {
  log.error("smoke: second create returned no session id.");
  fail();
}
log.info(`smoke[4/${STEP_COUNT}] second session created — sessionId=${secondId}`);

// --- 5/7 + 6/7: probe the pagination vocabulary ----------------------------

async function probeVocabulary(stepNo: number, param: "page" | "number"): Promise<boolean> {
  const result = await platform
    .listSessions(flowId, { [param]: 1, size: 1 })
    .catch((err: unknown) => failStep(stepNo, `list sessions ?${param}=1&size=1`, err));
  const honored =
    result.page !== null && result.page.size === 1 && result.content.length === 1;
  log.info(
    `smoke[${stepNo}/${STEP_COUNT}] probe ?${param}=1&size=1 → ` +
      `content.length=${result.content.length} page=${JSON.stringify(result.page)} honored=${honored}`,
  );
  return honored;
}

const pageHonored = await probeVocabulary(5, "page");
const numberHonored = await probeVocabulary(6, "number");

const vocabulary = numberHonored ? "number" : pageHonored ? "page" : null;
if (pageHonored && numberHonored) {
  log.info(
    "smoke: both param names honored — choosing number+size (matches the envelope's field names); page also works",
  );
} else if (vocabulary !== null) {
  log.info(`smoke: pagination vocabulary confirmed — ${vocabulary}+size`);
} else {
  log.warn(
    "smoke: NEITHER page nor number was honored — the page objects above are the evidence. " +
      "Consult the API reference and record the real params (rule 9). Final list falls back to no params.",
  );
}

// --- 7/7: full list must contain both created sessions ---------------------

const finalQuery = vocabulary === null ? undefined : { [vocabulary]: 1, size: FINAL_LIST_SIZE };
const finalList = await platform
  .listSessions(flowId, finalQuery)
  .catch((err: unknown) => failStep(7, "final list sessions", err));

const firstItem = finalList.content[0];
log.info(
  `smoke: session list item keys: ${
    firstItem === undefined ? "(empty list)" : Object.keys(firstItem).join(", ")
  }`,
);

const listedIds = new Set(
  finalList.content
    .map((item) => extractSessionId(item))
    .filter((value): value is string => value !== undefined),
);
for (const [label, id] of [
  ["first", firstId],
  ["second", secondId],
] as const) {
  if (listedIds.has(id)) {
    log.info(`smoke: ${label} created session present in list (${id})`);
  } else {
    const totalPages = finalList.page === null ? 1 : finalList.page.totalPages;
    const pagingNote =
      totalPages > 1 ? ` (totalPages=${totalPages} — it may sit on a later page)` : "";
    log.error(`smoke: ${label} created session ${id} NOT found in the list${pagingNote}`);
    fail();
  }
}
log.info(
  `smoke[7/${STEP_COUNT}] list ok — listed=${finalList.content.length} ` +
    `totalElements=${finalList.page === null ? "?" : finalList.page.totalElements}, ` +
    "both new sessions present",
);

// --- summary: the facts this stage must record (rule 9) --------------------

log.info("smoke: OK — auth → flows → create ×2 → get → list green");
log.info(
  `smoke: record in docs — pagination=${vocabulary === null ? "UNRESOLVED" : `${vocabulary}+size`}; ` +
    "create requires metadata.subjectId (JSON body accepted); " +
    `sessionContext.sessionId ${idViaDocsPath ? "confirmed" : "NOT the id location"}; ` +
    "get-session body printed above for Stage 3 curation",
);
