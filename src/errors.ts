// All error wording lives in this module — one place to change it.

export class AuthError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "AuthError";
    this.status = status;
  }
}

// Server-provided text comes off the wire; cap it so a hostile or broken
// response can't flood logs or tool results.
const OAUTH_FIELD_MAX_CHARS = 120;
const ERROR_DETAIL_MAX_CHARS = 300;

function clip(value: string, maxChars: number): string {
  return value.length > maxChars ? `${value.slice(0, maxChars)}…` : value;
}

// What the operator should actually check when the token leg fails. Only a
// credential-shaped rejection may blame the credentials: a 404 means the
// request reached the wrong host, and 429/5xx are the sandbox's problem, not
// the secret's. "" = the status says nothing actionable.
function tokenFailureGuidance(status: number | undefined): string {
  if (status === 400 || status === 401) {
    return "Check IDNOW_CLIENT_ID / IDNOW_CLIENT_SECRET (staging credentials).";
  }
  if (status === 404) return "The token endpoint was not found — check IDNOW_AUTH_BASE.";
  if (status === 429 || (status !== undefined && status >= 500)) {
    return "The sandbox's token endpoint is temporarily unavailable. Wait a moment and retry.";
  }
  return "";
}

export function tokenRequestFailed(
  status: number,
  oauthError?: string,
  oauthDescription?: string,
): AuthError {
  const detail = [oauthError, oauthDescription]
    .filter((value): value is string => value !== undefined)
    .map((value) => clip(value, OAUTH_FIELD_MAX_CHARS))
    .join(": ");
  const suffix = detail === "" ? "" : `, ${detail}`;
  const guidance = tokenFailureGuidance(status);
  return new AuthError(
    `Token request failed (HTTP ${status}${suffix}).${guidance === "" ? "" : ` ${guidance}`}`,
    status,
  );
}

export function tokenResponseInvalid(): AuthError {
  return new AuthError(
    "Token endpoint returned an unexpected response shape " +
      "(expected access_token and expires_in).",
  );
}

// ---------------------------------------------------------------------------
// ApiError: every failed API call, normalized in client.ts. Constructed from
// exactly three inputs — response status, response body text, and exception
// cause codes — so a bearer token can never end up inside one.

export type ApiErrorKind = "http" | "network" | "timeout" | "invalid_response";

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status: number | undefined;
  // Stable slug Stage 4's mapApiError keys on.
  readonly code: string;
  // Clipped, body/syscall-derived only.
  readonly detail: string | undefined;

  constructor(args: {
    kind: ApiErrorKind;
    code: string;
    message: string;
    status?: number;
    detail?: string;
  }) {
    super(args.message);
    this.name = "ApiError";
    this.kind = args.kind;
    this.code = args.code;
    this.status = args.status;
    this.detail = args.detail;
  }
}

function codeForStatus(status: number): string {
  if (status === 400 || status === 422) return "invalid_request";
  if (status === 401) return "auth_failed";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "server_error";
  return `http_${status}`;
}

export function apiHttpError(status: number, detail?: string): ApiError {
  const clipped =
    detail === undefined || detail === "" ? undefined : clip(detail, ERROR_DETAIL_MAX_CHARS);
  return new ApiError({
    kind: "http",
    status,
    code: codeForStatus(status),
    detail: clipped,
    message: `Trust Platform request failed (HTTP ${status})${
      clipped === undefined ? "" : `: ${clipped}`
    }.`,
  });
}

// Thrown by client.ts only after the single 401 retry has been spent, so a
// 401 ApiError escaping the client always means auth is genuinely broken.
export function apiAuthFailed(): ApiError {
  return new ApiError({
    kind: "http",
    status: 401,
    code: "auth_failed",
    message:
      "Authentication with the sandbox failed. " +
      "Check IDNOW_CLIENT_ID / IDNOW_CLIENT_SECRET (staging credentials).",
  });
}

// Undici wraps syscall failures in a TypeError whose `cause` carries the code
// (ENOTFOUND, ECONNREFUSED, …). No instanceof Error: AbortSignal.timeout
// rejects with a DOMException, which is not an Error subclass everywhere.
function causeCode(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const cause: unknown = (err as Record<string, unknown>)["cause"];
  if (typeof cause !== "object" || cause === null) return undefined;
  const code = (cause as Record<string, unknown>)["code"];
  return typeof code === "string" ? code : undefined;
}

function errorName(err: unknown): string {
  if (typeof err !== "object" || err === null) return "";
  const name = (err as Record<string, unknown>)["name"];
  return typeof name === "string" ? name : "";
}

// AbortSignal.timeout rejects with its reason — a DOMException named
// TimeoutError — and it rejects the body read the same way it rejects the
// fetch, since the timer keeps running after the headers land.
export function isTimeoutFailure(err: unknown): boolean {
  return errorName(err) === "TimeoutError";
}

export function fromFetchFailure(err: unknown, timeoutMs: number): ApiError {
  if (isTimeoutFailure(err)) {
    return new ApiError({
      kind: "timeout",
      code: "timeout",
      message: `Request to the sandbox timed out after ${timeoutMs / 1000}s.`,
    });
  }
  const code = causeCode(err);
  return new ApiError({
    kind: "network",
    code: "network",
    detail: code,
    message: `Could not reach the sandbox${code === undefined ? "" : ` (${code})`}. Check connectivity.`,
  });
}

export function apiInvalidResponse(summary?: string): ApiError {
  const clipped =
    summary === undefined || summary === "" ? undefined : clip(summary, ERROR_DETAIL_MAX_CHARS);
  return new ApiError({
    kind: "invalid_response",
    code: "invalid_response",
    detail: clipped,
    message: `Sandbox returned an unexpected response shape${
      clipped === undefined ? "" : ` — ${clipped}`
    }.`,
  });
}

// ---------------------------------------------------------------------------
// Tool-facing error payloads (Stage 3). Every failed tool call returns
// { error: { code, message, hint? } } as JSON text; mapApiError is the single
// translation from thrown errors to that payload — the CLAUDE.md error table,
// implemented once.

export interface ToolErrorPayload {
  readonly code: string;
  readonly message: string;
  readonly hint?: string;
}

export interface ToolErrorContext {
  // Fills "<Resource> '<id>' not found" so a 404 names the id the model sent.
  readonly resource?: "Flow" | "Session";
  readonly id?: string;
  // Extra guidance for 400/422 (create_session explains input data blocks).
  readonly invalidRequestHint?: string;
}

// Input rejected by the tool layer itself, before any network call.
export function statusFilterInvalid(given: string, valid: readonly string[]): ToolErrorPayload {
  return {
    code: "invalid_request",
    message: `Invalid request: "${clip(given, OAUTH_FIELD_MAX_CHARS)}" is not a session status.`,
    hint: `Valid values (any letter case): ${valid.join(", ")}.`,
  };
}

export function mapApiError(err: unknown, ctx: ToolErrorContext = {}): ToolErrorPayload {
  if (err instanceof AuthError) {
    // The token refresh inside this tool call failed; the AuthError message
    // may carry OAuth detail, but the model only needs the actionable part.
    // A busy or broken token endpoint is the same transient condition as on
    // the API leg, so it maps to the same rows — telling the model to check
    // the credentials there would send it after the wrong problem.
    const { status } = err;
    if (status === 429) {
      return {
        code: "rate_limited",
        message:
          "Rate limited by the sandbox while requesting an access token. Wait a moment and retry.",
      };
    }
    if (status !== undefined && status >= 500) {
      return {
        code: "server_error",
        message: `Trust Platform error (${status}) while requesting an access token. Try again.`,
      };
    }
    const guidance = tokenFailureGuidance(status);
    return {
      code: "auth_failed",
      message: `Authentication with the sandbox failed.${guidance === "" ? "" : ` ${guidance}`}`,
    };
  }
  if (err instanceof ApiError) {
    switch (err.code) {
      case "invalid_request": {
        const base: ToolErrorPayload = {
          code: err.code,
          message: `Invalid request: ${err.detail ?? "the sandbox rejected the request"}.`,
        };
        return ctx.invalidRequestHint === undefined
          ? base
          : { ...base, hint: ctx.invalidRequestHint };
      }
      case "not_found": {
        // The id echoed back came from the model and is as unbounded as any
        // server detail, so it gets the same clip.
        const id = ctx.id === undefined ? "unknown id" : clip(ctx.id, ERROR_DETAIL_MAX_CHARS);
        const subject = ctx.resource === undefined ? "Resource" : `${ctx.resource} '${id}'`;
        return {
          code: err.code,
          message: `${subject} not found. Use list_flows / list_sessions to find valid ids.`,
        };
      }
      case "forbidden":
        return {
          code: err.code,
          message: "This API client is not allowed to do that in this environment.",
        };
      case "rate_limited":
        return { code: err.code, message: "Rate limited by the sandbox. Wait a moment and retry." };
      case "server_error":
        return { code: err.code, message: `Trust Platform error (${err.status ?? 500}). Try again.` };
      default:
        // auth_failed / timeout / network / invalid_response (and any oddball
        // status): the factories above already wrote the table wording.
        return { code: err.code, message: err.message };
    }
  }
  // Not an ApiError/AuthError: a bug in this server, not a sandbox condition.
  // The raw detail goes to stderr (results.ts logs it), never to the model.
  return { code: "internal", message: "Unexpected error inside the MCP server. See server logs." };
}
