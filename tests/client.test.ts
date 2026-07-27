import { describe, expect, it } from "vitest";
import {
  API_BASE,
  apiCalls,
  asApiError,
  bodyOf,
  headerOf,
  jsonResponse,
  makeStack,
  rejectionOf,
  tokenCalls,
} from "./helpers.js";

const SESSIONS_PATH = "/api/v1/flows/flow-1/staging/sessions";

describe("client", () => {
  it("401 triggers invalidate, a fresh token, and one retry of the same request", async () => {
    let apiHits = 0;
    const { client, calls } = makeStack(() => {
      apiHits += 1;
      return apiHits === 1 ? new Response(null, { status: 401 }) : jsonResponse({ ok: true });
    });

    const body = { metadata: { subjectId: "s-1" } };
    await expect(client.request(SESSIONS_PATH, { method: "POST", body })).resolves.toEqual({
      ok: true,
    });

    const api = apiCalls(calls);
    expect(api).toHaveLength(2);
    // The SAME request went out twice: url, method, and a freshly serialized
    // body (a retry must never reuse a consumed stream).
    expect(api[0]?.url).toBe(`${API_BASE}${SESSIONS_PATH}`);
    expect(api[1]?.url).toBe(api[0]?.url);
    expect(api[0]?.init?.method).toBe("POST");
    expect(api[1]?.init?.method).toBe("POST");
    expect(bodyOf(api[0])).toBe(JSON.stringify(body));
    expect(bodyOf(api[1])).toBe(JSON.stringify(body));
    // The fresh-token proof: invalidate() forced a second token request and
    // the retry carried its result.
    expect(headerOf(api[0], "authorization")).toBe("Bearer tok-1");
    expect(headerOf(api[1], "authorization")).toBe("Bearer tok-2");
    expect(tokenCalls(calls)).toHaveLength(2);
  });

  it("second 401 becomes a clean auth_failed ApiError after exactly two attempts", async () => {
    const { client, calls } = makeStack(() => new Response(null, { status: 401 }));

    const err = asApiError(await rejectionOf(client.request("/api/v1/flows/staging")));

    expect(err.code).toBe("auth_failed");
    expect(err.status).toBe(401);
    expect(err.message).toBe(
      "Authentication with the sandbox failed. " +
        "Check IDNOW_CLIENT_ID / IDNOW_CLIENT_SECRET (staging credentials).",
    );
    expect(apiCalls(calls)).toHaveLength(2); // the single retry, never a third
    expect(tokenCalls(calls)).toHaveLength(2); // the retry did carry a fresh token
  });

  it("timeout rejection maps to a clean timeout ApiError without a retry", async () => {
    // What AbortSignal.timeout rejects with; the real 15s timer is never
    // armed here — the failure enters at the injected fetch seam.
    const { client, calls } = makeStack(() =>
      Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError")),
    );

    const err = asApiError(await rejectionOf(client.request("/api/v1/flows/staging")));

    expect(err.kind).toBe("timeout");
    expect(err.code).toBe("timeout");
    expect(err.message).toBe("Request to the sandbox timed out after 15s.");
    expect(apiCalls(calls)).toHaveLength(1); // fetch failures are never retried
  });

  it("non-JSON error body still produces a clean ApiError", async () => {
    const { client } = makeStack(
      () =>
        new Response("<html>Bad gateway</html>", {
          status: 502,
          headers: { "content-type": "text/html" },
        }),
    );

    const err = asApiError(await rejectionOf(client.request("/api/v1/flows/staging")));

    // No crash means the rejection is a mapped ApiError, not a SyntaxError
    // from JSON.parse; the raw text became the detail.
    expect(err.kind).toBe("http");
    expect(err.code).toBe("server_error");
    expect(err.status).toBe(502);
    expect(err.detail).toBe("<html>Bad gateway</html>");
    expect(err.message).toContain("HTTP 502");
  });
});
