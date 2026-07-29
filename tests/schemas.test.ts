import { describe, expect, it } from "vitest";
import { z } from "zod";
import { CREATE_SESSION_INPUT } from "../src/tools/createSession.js";
import { GET_SESSION_INPUT } from "../src/tools/getSession.js";
import { LIST_SESSIONS_INPUT } from "../src/tools/listSessions.js";

// The SDK wraps each tool's raw shape in z.object() and parses arguments before
// the handler runs — which is why the handler tests, which call handlers
// directly, cannot reach these constraints. These parse the same shapes the
// same way, so a loosened rule fails here instead of reaching the sandbox as a
// pointless 400 (or, for limit, a request for 10 000 sessions).

const createSession = z.object(CREATE_SESSION_INPUT);
const getSession = z.object(GET_SESSION_INPUT);
const listSessions = z.object(LIST_SESSIONS_INPUT);

describe("create_session input", () => {
  it("requires a non-empty flow_id", () => {
    expect(createSession.safeParse({ flow_id: "flow-1" }).success).toBe(true);
    expect(createSession.safeParse({ flow_id: "" }).success).toBe(false);
    expect(createSession.safeParse({}).success).toBe(false);
  });

  it("accepts an omitted subject_id but not an empty one", () => {
    expect(createSession.safeParse({ flow_id: "flow-1", subject_id: "case-42" }).success).toBe(true);
    // Omitted means "generate one"; empty would travel to the API as a blank
    // metadata.subjectId and come back a 400.
    expect(createSession.safeParse({ flow_id: "flow-1", subject_id: "" }).success).toBe(false);
  });
});

describe("get_session input", () => {
  it("requires a non-empty session_id", () => {
    expect(getSession.safeParse({ session_id: "sess-1" }).success).toBe(true);
    expect(getSession.safeParse({ session_id: "" }).success).toBe(false);
    expect(getSession.safeParse({}).success).toBe(false);
  });
});

describe("list_sessions input", () => {
  it("defaults limit to 10 when the model omits it", () => {
    const parsed = listSessions.safeParse({});
    expect(parsed.success).toBe(true);
    expect(parsed.data?.limit).toBe(10);
  });

  it("holds limit inside 1-50, integers only", () => {
    expect(listSessions.safeParse({ limit: 1 }).success).toBe(true);
    expect(listSessions.safeParse({ limit: 50 }).success).toBe(true);
    expect(listSessions.safeParse({ limit: 0 }).success).toBe(false);
    expect(listSessions.safeParse({ limit: 51 }).success).toBe(false);
    expect(listSessions.safeParse({ limit: 2.5 }).success).toBe(false);
  });

  it("takes an optional flow_id but never an empty one", () => {
    expect(listSessions.safeParse({ flow_id: "flow-1" }).success).toBe(true);
    expect(listSessions.safeParse({}).success).toBe(true);
    expect(listSessions.safeParse({ flow_id: "" }).success).toBe(false);
  });
});
