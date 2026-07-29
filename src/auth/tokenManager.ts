import {
  fromFetchFailure,
  isTimeoutFailure,
  tokenRequestFailed,
  tokenResponseInvalid,
} from "../errors.js";
import { log } from "../log.js";

export const TOKEN_EXPIRY_SKEW_MS = 60_000;
export const TOKEN_REQUEST_TIMEOUT_MS = 15_000;

// Narrow fetch seam: exactly what the manager calls, trivial to fake in tests.
export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface TokenManagerOptions {
  readonly fetchFn: FetchFn;
  readonly now: () => number;
  readonly authBase: string;
  readonly clientId: string;
  readonly clientSecret: string;
}

export interface TokenManager {
  getToken(): Promise<string>;
  invalidate(): void;
}

interface TokenResponse {
  readonly access_token: string;
  readonly expires_in: number;
}

function parseTokenResponse(body: unknown): TokenResponse | null {
  if (typeof body !== "object" || body === null) return null;
  const record = body as Record<string, unknown>;
  const accessToken = record["access_token"];
  const expiresIn = record["expires_in"];
  if (typeof accessToken !== "string" || accessToken === "") return null;
  // expires_in must be a positive number, or the cache would be born stale.
  if (typeof expiresIn !== "number" || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    return null;
  }
  return { access_token: accessToken, expires_in: expiresIn };
}

// Best-effort read of the RFC 6749 error fields; never exposes the raw body.
async function readOauthError(
  res: Response,
): Promise<{ error?: string; description?: string }> {
  const body: unknown = await res.json().catch(() => undefined);
  if (typeof body !== "object" || body === null) return {};
  const record = body as Record<string, unknown>;
  const error = record["error"];
  const description = record["error_description"];
  return {
    error: typeof error === "string" ? error : undefined,
    description: typeof description === "string" ? description : undefined,
  };
}

// The token response's body can be cut short by our own timeout signal; that
// is a transport failure like any other, not a token endpoint answering with a
// shape we can't use. Anything else unreadable stays a parse miss.
async function readTokenBody(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch (err) {
    if (isTimeoutFailure(err)) throw fromFetchFailure(err, TOKEN_REQUEST_TIMEOUT_MS);
    return undefined;
  }
}

export function createTokenManager(opts: TokenManagerOptions): TokenManager {
  let cached: { token: string; expiresAt: number } | null = null;
  let inflight: Promise<string> | null = null;

  async function refresh(): Promise<string> {
    const url = `${opts.authBase}/oidc/token`;
    let res: Response;
    try {
      res = await opts.fetchFn(url, {
        method: "POST",
        // Explicit header pins the exact documented value; letting fetch derive it
        // from URLSearchParams would append a charset suffix.
        headers: { "content-type": "application/x-www-form-urlencoded" },
        // URLSearchParams percent-encodes the credentials; never template-string
        // them into a body, and never put them in the URL (URLs get logged).
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: opts.clientId,
          client_secret: opts.clientSecret,
        }),
        signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      // An unreachable auth host is a connectivity fault, not a rejected
      // credential: it belongs in the error table's network/timeout rows, and
      // an untyped throw here would reach the model as "internal".
      throw fromFetchFailure(err, TOKEN_REQUEST_TIMEOUT_MS);
    }
    if (!res.ok) {
      const oauth = await readOauthError(res);
      throw tokenRequestFailed(res.status, oauth.error, oauth.description);
    }
    const parsed = parseTokenResponse(await readTokenBody(res));
    if (parsed === null) throw tokenResponseInvalid();
    // Written before the promise settles, so a getToken() racing with our
    // awaiters takes the fast path instead of starting a second refresh.
    cached = {
      token: parsed.access_token,
      expiresAt: opts.now() + parsed.expires_in * 1000,
    };
    log.info(`token refresh POST ${url} -> ${res.status} expires_in=${parsed.expires_in}s`);
    return parsed.access_token;
  }

  return {
    // Deliberately not async: with zero awaits the inflight check-and-assign is
    // one synchronous critical section, so two concurrent callers cannot both
    // start a refresh.
    getToken(): Promise<string> {
      if (cached !== null && opts.now() < cached.expiresAt - TOKEN_EXPIRY_SKEW_MS) {
        return Promise.resolve(cached.token);
      }
      if (inflight === null) {
        inflight = refresh().finally(() => {
          inflight = null;
        });
      }
      return inflight;
    },
    // Leaves any inflight refresh alone: a token fresh off the wire is newer
    // than the one that just failed, so its arrival repopulates the cache.
    invalidate(): void {
      cached = null;
    },
  };
}
