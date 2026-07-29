import { describe, expect, it } from "vitest";
import { registerCreateSession } from "../src/tools/createSession.js";
import { registerListFlows } from "../src/tools/listFlows.js";
import { registerListSessions } from "../src/tools/listSessions.js";
import {
  API_BASE,
  apiCalls,
  bodyOf,
  captureTool,
  dnsFailure,
  envelope,
  jsonResponse,
  makeStack,
  tokenCalls,
  toolJson,
  toolText,
} from "./helpers.js";

// These tests run the real stack (tokenManager → client → trustPlatform →
// tool handler) over a routed fake fetch, so fixtures use the live wire
// shapes: create returns the nested sessionContext envelope, list returns
// flat items inside { content, page }.

describe("create_session", () => {
  it("curates the nested sessionContext response", async () => {
    const { platform, calls } = makeStack(() =>
      jsonResponse(
        {
          playerUrl: "https://player.test/s/abc",
          sessionContext: { sessionId: "sess-1", sessionStatus: "CREATED" },
          internalDebug: "must never reach the model",
        },
        201,
      ),
    );
    const handler = captureTool(registerCreateSession, platform);

    const result = await handler({ flow_id: "flow-1", subject_id: "case-42" });

    expect(result.isError).toBeUndefined();
    // One exact literal proves both halves: the nested ids were lifted, and
    // nothing beyond the five curated fields leaked through.
    expect(toolJson(result)).toEqual({
      session_id: "sess-1",
      status: "CREATED",
      player_url: "https://player.test/s/abc",
      flow_id: "flow-1",
      subject_id: "case-42",
    });
    const post = apiCalls(calls)[0];
    expect(post?.url).toBe(`${API_BASE}/api/v1/flows/flow-1/staging/sessions`);
    expect(bodyOf(post)).toBe(JSON.stringify({ metadata: { subjectId: "case-42" } }));
  });
});

describe("list_sessions", () => {
  const FLOWS_URL = `${API_BASE}/api/v1/flows/staging`;
  const sessionsUrl = (flowId: string): string =>
    `${API_BASE}/api/v1/flows/${flowId}/staging/sessions?page=1&size=50`;

  // Two flows, five sessions. Every claimed behavior is falsifiable: s-a2 is
  // second-newest but CREATED (appears if the filter breaks), s-a1 is RUNNING
  // but oldest (appears if the limit breaks), rows interleave flows (order
  // flips if the merge-sort breaks), and totalElements ≠ row counts (total is
  // wrong if it sums rows instead).
  function makeTwoFlowStack() {
    return makeStack((call) => {
      if (call.url === FLOWS_URL) {
        return jsonResponse(
          envelope([
            { id: "flow-a", name: "Flow A" },
            { id: "flow-b", name: "Flow B" },
          ]),
        );
      }
      if (call.url === sessionsUrl("flow-a")) {
        return jsonResponse(
          envelope(
            [
              { sessionId: "s-a1", sessionStatus: "RUNNING", subjectId: "u-a1", createdAt: "2026-07-25T10:00:00Z" },
              { sessionId: "s-a2", sessionStatus: "CREATED", subjectId: "u-a2", createdAt: "2026-07-27T09:00:00Z" },
              { sessionId: "s-a3", sessionStatus: "RUNNING", subjectId: "u-a3", createdAt: "2026-07-27T08:00:00Z" },
            ],
            3,
          ),
        );
      }
      if (call.url === sessionsUrl("flow-b")) {
        return jsonResponse(
          envelope(
            [
              { sessionId: "s-b1", sessionStatus: "RUNNING", subjectId: "u-b1", createdAt: "2026-07-26T12:00:00Z" },
              { sessionId: "s-b2", sessionStatus: "RUNNING", subjectId: "u-b2", createdAt: "2026-07-27T11:00:00Z" },
            ],
            57,
          ),
        );
      }
      throw new Error(`unexpected fetch: ${call.url}`);
    });
  }

  it("merges flows, sorts newest first, filters status case-insensitively, and truncates at limit", async () => {
    const { platform, calls } = makeTwoFlowStack();
    const handler = captureTool(registerListSessions, platform);

    // limit is passed explicitly because zod's .default(10) lives in the SDK
    // layer the shim bypasses; lowercase status exercises case-insensitivity.
    const result = await handler({ status: "running", limit: 3 });

    expect(result.isError).toBeUndefined();
    expect(toolJson(result)).toEqual({
      sessions: [
        { session_id: "s-b2", flow_id: "flow-b", status: "RUNNING", subject_id: "u-b2", created_at: "2026-07-27T11:00:00Z" },
        { session_id: "s-a3", flow_id: "flow-a", status: "RUNNING", subject_id: "u-a3", created_at: "2026-07-27T08:00:00Z" },
        { session_id: "s-b1", flow_id: "flow-b", status: "RUNNING", subject_id: "u-b1", created_at: "2026-07-26T12:00:00Z" },
      ],
      count: 3,
      total: 60, // page.totalElements summed before filtering (3 + 57)
    });
    // Wire pin for the Stage 3 finding: the page selector is page + size.
    expect(apiCalls(calls).map((call) => call.url)).toContain(sessionsUrl("flow-a"));
  });

  it("rejects an invalid status with an isError result and zero fetch calls", async () => {
    const { platform, calls } = makeStack(() => {
      throw new Error("no fetch expected");
    });
    const handler = captureTool(registerListSessions, platform);

    const result = await handler({ status: "banana", limit: 10 });

    expect(result.isError).toBe(true);
    expect(toolJson(result)).toEqual({
      error: {
        code: "invalid_request",
        message: 'Invalid request: "banana" is not a session status.',
        hint: "Valid values (any letter case): CREATED, RUNNING, EXPIRED, ERROR, ABORTED, COMPLETED.",
      },
    });
    expect(calls).toHaveLength(0); // not even a token request went out
  });
});

describe("auth leg failures", () => {
  // The token request is the one fetch a tool cannot see; these pin what the
  // model is told when it fails, since every wrong answer here sends the
  // caller after the wrong problem (or crashes out as "internal").
  const noApiCall = (): never => {
    throw new Error("the API leg must not be reached when the token request fails");
  };

  it("a 5xx from the token endpoint is reported as transient, never as bad credentials", async () => {
    const { platform, calls } = makeStack(noApiCall, () => new Response(null, { status: 503 }));
    const handler = captureTool(registerListFlows, platform);

    const result = await handler({});

    expect(result.isError).toBe(true);
    expect(toolJson(result)).toEqual({
      error: {
        code: "server_error",
        message: "Trust Platform error (503) while requesting an access token. Try again.",
      },
    });
    // The credentials are fine; saying otherwise would send the operator
    // rotating a working secret.
    expect(toolText(result)).not.toContain("IDNOW_CLIENT_SECRET");
    expect(tokenCalls(calls)).toHaveLength(1); // no retry loop on the auth leg
    expect(apiCalls(calls)).toHaveLength(0);
  });

  it("an unreachable auth host is reported as a network error, not an internal one", async () => {
    const { platform, calls } = makeStack(noApiCall, () => Promise.reject(dnsFailure()));
    const handler = captureTool(registerListFlows, platform);

    const result = await handler({});

    expect(result.isError).toBe(true);
    expect(toolJson(result)).toEqual({
      error: {
        code: "network",
        message: "Could not reach the sandbox (ENOTFOUND). Check connectivity.",
      },
    });
    expect(apiCalls(calls)).toHaveLength(0);
  });
});

describe("error mapping security", () => {
  it("never leaks a bearer token from a 5xx body into the tool error text", async () => {
    const LEAK = "Bearer sk-live-SECRET-TOKEN-DO-NOT-LEAK";
    const { platform } = makeStack(() =>
      jsonResponse({ message: `upstream rejected credential ${LEAK}` }, 503),
    );
    const handler = captureTool(registerListFlows, platform);

    const result = await handler({});

    // The token genuinely enters the ApiError — readErrorDetail picks the
    // message field, apiHttpError stores it as detail and embeds it in
    // err.message — and the server_error mapping must discard both. (The 400
    // branch echoes server detail by design, per the error table; the hostile
    // 5xx body is the regression guarded here.)
    expect(result.isError).toBe(true);
    expect(toolJson(result)).toEqual({
      error: { code: "server_error", message: "Trust Platform error (503). Try again." },
    });
    const text = toolText(result);
    expect(text).not.toContain("SECRET-TOKEN-DO-NOT-LEAK");
    expect(text).not.toContain("Bearer");
    expect(text).not.toContain("tok-1"); // our own access token stays out too
  });
});
