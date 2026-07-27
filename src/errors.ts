// All error wording lives in this module — one place to change it.

export class AuthError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "AuthError";
    this.status = status;
  }
}

// OAuth error fields come off the wire; cap them so a hostile or broken
// response can't flood logs or tool results.
const OAUTH_FIELD_MAX_CHARS = 120;

function clip(value: string): string {
  return value.length > OAUTH_FIELD_MAX_CHARS
    ? `${value.slice(0, OAUTH_FIELD_MAX_CHARS)}…`
    : value;
}

export function tokenRequestFailed(
  status: number,
  oauthError?: string,
  oauthDescription?: string,
): AuthError {
  const detail = [oauthError, oauthDescription]
    .filter((value): value is string => value !== undefined)
    .map(clip)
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
