import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createApiClient, type ApiClient } from "../src/api/client.js";
import { createTrustPlatform, type TrustPlatform } from "../src/api/trustPlatform.js";
import { createTokenManager, type FetchFn } from "../src/auth/tokenManager.js";
import { ApiError, AuthError } from "../src/errors.js";

// Shared test builders. The suite fakes exactly the two injected seams the
// composition root fills with real IO — fetchFn and now() — and nothing else:
// no module mocks, no fake timers, no network.

export const AUTH_BASE = "https://auth.test";
export const API_BASE = "https://api.test";
export const TOKEN_URL = `${AUTH_BASE}/oidc/token`;

export interface RecordedCall {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

export type Route = (call: RecordedCall) => Response | Promise<Response>;

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

// What undici actually rejects with when a host does not resolve: a TypeError
// carrying the syscall code on `cause` (shape verified against a real DNS
// miss). Nothing in the suite may assume an Error subclass beyond that.
export function dnsFailure(): TypeError {
  return Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error("getaddrinfo ENOTFOUND auth.test"), { code: "ENOTFOUND" }),
  });
}

export function tokenJson(token: string, expiresInSeconds = 3600): Response {
  return jsonResponse({
    access_token: token,
    expires_in: expiresInSeconds,
    token_type: "Bearer",
  });
}

// The { content, page } wire envelope. totalElements may exceed the rows
// provided, mirroring a first page of a larger collection.
export function envelope(
  content: readonly unknown[],
  totalElements = content.length,
): Record<string, unknown> {
  return {
    content,
    page: {
      size: 50,
      number: 1,
      totalElements,
      totalPages: Math.max(1, Math.ceil(totalElements / 50)),
    },
  };
}

// Records every call, then delegates to the test's route. Declared async so a
// route that throws synchronously becomes a rejection, like real fetch.
export function recordingFetch(route: Route): { fetchFn: FetchFn; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    const call: RecordedCall = { url, init };
    calls.push(call);
    return route(call);
  };
  return { fetchFn, calls };
}

export const apiCalls = (calls: readonly RecordedCall[]): RecordedCall[] =>
  calls.filter((call) => call.url.startsWith(API_BASE));

export const tokenCalls = (calls: readonly RecordedCall[]): RecordedCall[] =>
  calls.filter((call) => call.url.startsWith(AUTH_BASE));

// Headers normalizes every RequestInit["headers"] shape; accepting undefined
// lets `calls[i]` index reads stay clean under noUncheckedIndexedAccess.
export function headerOf(call: RecordedCall | undefined, name: string): string | undefined {
  return new Headers(call?.init?.headers).get(name) ?? undefined;
}

export function bodyOf(call: RecordedCall | undefined): string | undefined {
  const body = call?.init?.body;
  return body == null ? undefined : String(body);
}

export interface TestStack {
  readonly client: ApiClient;
  readonly platform: TrustPlatform;
  readonly calls: RecordedCall[];
}

// The real production pipeline over one recording fetch: the token endpoint is
// auto-served (tok-1, tok-2, …) so routes only describe API responses, and a
// "fresh token after invalidate" is observable in the authorization header.
// Pass tokenRoute to break the auth leg instead.
export function makeStack(route: Route, tokenRoute?: Route): TestStack {
  let minted = 0;
  const mintToken: Route = () => tokenJson(`tok-${(minted += 1)}`);
  const onToken = tokenRoute ?? mintToken;
  const { fetchFn, calls } = recordingFetch((call) =>
    call.url === TOKEN_URL ? onToken(call) : route(call),
  );
  const tokenManager = createTokenManager({
    fetchFn,
    now: () => 0,
    authBase: AUTH_BASE,
    clientId: "test-client-id",
    clientSecret: "test-client-secret",
  });
  const client = createApiClient({ fetchFn, tokenManager, apiBase: API_BASE });
  const platform = createTrustPlatform(client, "staging");
  return { client, platform, calls };
}

export type ToolHandler = (args: Record<string, unknown>) => Promise<CallToolResult>;

// The tools' entire contract with McpServer is one registerTool(name, config,
// cb) call whose return value they discard, so a one-method shim is the
// narrowest honest stand-in. The two casts below are the only ones in the
// suite: the SDK zod-parses input before invoking the callback, and these
// tests hand it already-parsed args (which is why limit/subject_id defaults
// must be passed explicitly), so the erased callback generic collapses to
// ToolHandler.
export function captureTool(
  register: (server: McpServer, platform: TrustPlatform) => void,
  platform: TrustPlatform,
): ToolHandler {
  let handler: ToolHandler | undefined;
  const shim = {
    registerTool: (_name: string, _config: unknown, cb: unknown): void => {
      handler = cb as ToolHandler;
    },
  };
  register(shim as unknown as McpServer, platform);
  if (handler === undefined) throw new Error("registerTool was never called");
  return handler;
}

// Every tool result leaves as a single text block of JSON (results.ts); these
// unwrap it with the undefined/type guards strict TS requires.
export function toolText(result: CallToolResult): string {
  const first = result.content[0];
  if (first === undefined || first.type !== "text") {
    throw new Error("expected a single text content block");
  }
  return first.text;
}

export function toolJson(result: CallToolResult): unknown {
  return JSON.parse(toolText(result)) as unknown;
}

// instanceof narrows for the compiler, unlike expect(...).toBeInstanceOf().
export function asApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  throw new Error(`expected an ApiError, got: ${String(err)}`);
}

export function asAuthError(err: unknown): AuthError {
  if (err instanceof AuthError) return err;
  throw new Error(`expected an AuthError, got: ${String(err)}`);
}

export function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("expected the promise to reject");
    },
    (err: unknown) => err,
  );
}
