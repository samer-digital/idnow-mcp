import { describe, expect, it } from "vitest";
import { TOKEN_EXPIRY_SKEW_MS, createTokenManager } from "../src/auth/tokenManager.js";
import {
  AUTH_BASE,
  TOKEN_URL,
  asApiError,
  asAuthError,
  bodyOf,
  dnsFailure,
  headerOf,
  recordingFetch,
  rejectionOf,
  tokenJson,
} from "./helpers.js";

const EXPIRES_IN_S = 3600;
// A token minted at t=0 expires at 3_600_000, but the cache stops serving it
// one skew earlier — the last cached millisecond is REFRESH_BOUNDARY_MS - 1.
const REFRESH_BOUNDARY_MS = EXPIRES_IN_S * 1000 - TOKEN_EXPIRY_SKEW_MS;

function makeManager() {
  let t = 0;
  let minted = 0;
  const { fetchFn, calls } = recordingFetch(() => tokenJson(`tok-${(minted += 1)}`, EXPIRES_IN_S));
  const manager = createTokenManager({
    fetchFn,
    now: () => t,
    authBase: AUTH_BASE,
    clientId: "test-client-id",
    clientSecret: "test-client-secret",
  });
  return {
    manager,
    calls,
    setNow: (ms: number) => {
      t = ms;
    },
  };
}

describe("tokenManager", () => {
  it("reuses the cached token while now is inside the expiry skew", async () => {
    const { manager, calls, setNow } = makeManager();
    await expect(manager.getToken()).resolves.toBe("tok-1");

    // One-time pins on the only token request's wire shape.
    expect(calls[0]?.url).toBe(TOKEN_URL);
    expect(calls[0]?.init?.method).toBe("POST");
    expect(headerOf(calls[0], "content-type")).toBe("application/x-www-form-urlencoded");
    expect(bodyOf(calls[0])).toBe(
      "grant_type=client_credentials&client_id=test-client-id&client_secret=test-client-secret",
    );

    setNow(REFRESH_BOUNDARY_MS - 1);
    await expect(manager.getToken()).resolves.toBe("tok-1");
    expect(calls).toHaveLength(1);
  });

  it("requests a new token once now reaches the skew boundary", async () => {
    const { manager, calls, setNow } = makeManager();
    await expect(manager.getToken()).resolves.toBe("tok-1");

    setNow(REFRESH_BOUNDARY_MS); // first millisecond the strict < check fails
    await expect(manager.getToken()).resolves.toBe("tok-2");
    expect(calls).toHaveLength(2);
  });

  it("two concurrent getToken() calls share one token request", async () => {
    const { manager, calls } = makeManager();

    // No await between the calls: getToken() is synchronous up to the inflight
    // assignment, so the second call must join the first refresh.
    const [a, b] = await Promise.all([manager.getToken(), manager.getToken()]);

    expect(a).toBe("tok-1");
    expect(b).toBe("tok-1");
    expect(calls).toHaveLength(1);
  });

  it("a failed refresh is not left inflight: the next getToken() starts a new request", async () => {
    // First attempt fails, second succeeds. The clock never moves and nothing
    // is ever cached, so a second request can only mean the manager stopped
    // handing out the failed attempt.
    let attempts = 0;
    const { fetchFn, calls } = recordingFetch(() => {
      attempts += 1;
      return attempts === 1 ? new Response(null, { status: 503 }) : tokenJson("tok-2");
    });
    const manager = createTokenManager({
      fetchFn,
      now: () => 0,
      authBase: AUTH_BASE,
      clientId: "test-client-id",
      clientSecret: "test-client-secret",
    });

    const err = asAuthError(await rejectionOf(manager.getToken()));
    expect(err.status).toBe(503);
    expect(calls).toHaveLength(1);

    // Clearing `inflight` only on success would hand this caller the same
    // rejected promise forever — one dead token endpoint would poison every
    // later tool call in the process.
    await expect(manager.getToken()).resolves.toBe("tok-2");
    expect(calls).toHaveLength(2);
  });

  it("a transport failure on the auth host rejects with a typed network error", async () => {
    const { fetchFn } = recordingFetch(() => Promise.reject(dnsFailure()));
    const manager = createTokenManager({
      fetchFn,
      now: () => 0,
      authBase: AUTH_BASE,
      clientId: "test-client-id",
      clientSecret: "test-client-secret",
    });

    // Untyped, this escapes every catch on the way up and reaches the model as
    // "internal" — the auth leg is the one fetch the client does not wrap.
    const err = asApiError(await rejectionOf(manager.getToken()));

    expect(err.kind).toBe("network");
    expect(err.detail).toBe("ENOTFOUND");
    expect(err.message).toBe("Could not reach the sandbox (ENOTFOUND). Check connectivity.");
  });

  it("invalidate() forces a fresh token request before expiry", async () => {
    const { manager, calls } = makeManager();
    await expect(manager.getToken()).resolves.toBe("tok-1");
    // The clock never moves in this test, so a second request can only mean
    // invalidate() dropped the cache.
    await expect(manager.getToken()).resolves.toBe("tok-1");
    expect(calls).toHaveLength(1);

    manager.invalidate();
    await expect(manager.getToken()).resolves.toBe("tok-2");
    expect(calls).toHaveLength(2);
  });
});
