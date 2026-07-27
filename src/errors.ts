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
  return new AuthError(
    `Token request failed (HTTP ${status}${suffix}). ` +
      "Check IDNOW_CLIENT_ID / IDNOW_CLIENT_SECRET (staging credentials).",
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

export function fromFetchFailure(err: unknown, timeoutMs: number): ApiError {
  if (errorName(err) === "TimeoutError") {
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
