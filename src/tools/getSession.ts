import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { TrustPlatform } from "../api/trustPlatform.js";
import { errorResult, jsonResult } from "./results.js";

// Exported for the schema tests; see the note in createSession.ts.
export const GET_SESSION_INPUT = {
  session_id: z
    .string()
    .min(1)
    .describe("The session id, from create_session or list_sessions."),
};

export function registerGetSession(server: McpServer, platform: TrustPlatform): void {
  server.registerTool(
    "get_session",
    {
      title: "Get session details",
      description:
        "Get the current status and details of one verification session by id. Returns " +
        "status, outcome (NO_OUTCOME until the flow has finished), the caller's subject " +
        "reference, and created/updated timestamps.",
      inputSchema: GET_SESSION_INPUT,
      annotations: { readOnlyHint: true },
    },
    async ({ session_id }) => {
      try {
        const session = await platform.getSession(session_id);
        // Deliberate least-privilege curation: the wire body also carries
        // `results` and `metadata` (the verification data / PII) — the LLM
        // only needs the progress fields, so those never leave this server.
        return jsonResult({
          session_id: session.sessionId ?? session_id,
          status: session.sessionStatus,
          outcome: session.outcome,
          subject_id: session.subjectId,
          created_at: session.createdAt,
          updated_at: session.updatedAt,
        });
      } catch (err) {
        return errorResult("get_session", err, { resource: "Session", id: session_id });
      }
    },
  );
}
