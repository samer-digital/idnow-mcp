import type { FetchFn, TokenManager } from "../auth/tokenManager.js";
import {
  apiAuthFailed,
  apiHttpError,
  apiInvalidResponse,
  fromFetchFailure,
  isTimeoutFailure,
} from "../errors.js";
import { log } from "../log.js";

export const REQUEST_TIMEOUT_MS = 15_000;
// One retry after a 401 (with a fresh token) — the only retry in the client.
const MAX_ATTEMPTS_PER_REQUEST = 2;

export type QueryParams = Readonly<Record<string, string | number>>;

export interface RequestOptions {
  readonly method?: "GET" | "POST";
  readonly query?: QueryParams;
  readonly body?: unknown;
}

export interface ApiClient {
  // Returns the parsed JSON body as `unknown`; trustPlatform.ts narrows it,
  // so no hidden casts happen here.
  request(path: string, opts?: RequestOptions): Promise<unknown>;
}

export interface ApiClientOptions {
  readonly fetchFn: FetchFn;
  readonly tokenManager: TokenManager;
  readonly apiBase: string;
}

function withQuery(path: string, query: QueryParams | undefined): string {
  if (query === undefined || Object.keys(query).length === 0) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) params.set(key, String(value));
  return `${path}?${params.toString()}`;
}

// Best-effort human detail from a failed response's body: a common message
// field if the body is JSON, else the raw text. Never throws and never touches
// headers; clipping happens in the errors.ts factory.
async function readErrorDetail(res: Response): Promise<string | undefined> {
  const text = await res.text().catch(() => "");
  if (text === "") return undefined;
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body === "object" && body !== null) {
      const record = body as Record<string, unknown>;
      for (const field of ["message", "error_description", "detail", "error"]) {
        const value = record[field];
        if (typeof value === "string" && value !== "") return value;
      }
    }
  } catch {
    // Not JSON — the raw text is the best detail available.
  }
  return text;
}

export function createApiClient(opts: ApiClientOptions): ApiClient {
  async function request(path: string, reqOpts: RequestOptions = {}): Promise<unknown> {
    const method = reqOpts.method ?? "GET";
    const pathWithQuery = withQuery(path, reqOpts.query);
    const url = `${opts.apiBase}${pathWithQuery}`;

    for (let attempt = 1; ; attempt += 1) {
      const token = await opts.tokenManager.getToken();
      let res: Response;
      try {
        res = await opts.fetchFn(url, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json",
            ...(reqOpts.body === undefined ? {} : { "content-type": "application/json" }),
          },
          // Serialized from the JS value on every attempt — a retry never
          // reuses a consumed stream.
          body: reqOpts.body === undefined ? undefined : JSON.stringify(reqOpts.body),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (err) {
        throw fromFetchFailure(err, REQUEST_TIMEOUT_MS);
      }

      log.info(`api: ${method} ${pathWithQuery} -> ${res.status}`);

      if (res.status === 401 && attempt < MAX_ATTEMPTS_PER_REQUEST) {
        // Token revoked or expired server-side: drop the cache, let getToken()
        // fetch a fresh one, and re-send this same request exactly once.
        log.warn(`api: 401 on ${method} ${pathWithQuery} — refreshing token and retrying once`);
        opts.tokenManager.invalidate();
        continue;
      }
      if (res.status === 401) throw apiAuthFailed();
      if (!res.ok) throw apiHttpError(res.status, await readErrorDetail(res));

      try {
        const body: unknown = await res.json();
        return body;
      } catch (err) {
        // Headers can arrive well before the body finishes: if our own timeout
        // fires mid-stream the read rejects, and that is a timeout, not a
        // sandbox that sent malformed JSON.
        if (isTimeoutFailure(err)) throw fromFetchFailure(err, REQUEST_TIMEOUT_MS);
        throw apiInvalidResponse("response body was not valid JSON");
      }
    }
  }

  return { request };
}
