import { randomBytes } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { TrustPlatform } from "../api/trustPlatform.js";
import { apiInvalidResponse } from "../errors.js";
import { errorResult, jsonResult } from "./results.js";

const SUBJECT_ID_RANDOM_BYTES = 3; // 6 hex chars

// "mcp-20260727-a1b2c3" — unique enough for a sandbox demo, and readable in
// the platform dashboard so sessions created here are easy to spot.
function generateSubjectId(): string {
  const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  return `mcp-${date}-${randomBytes(SUBJECT_ID_RANDOM_BYTES).toString("hex")}`;
}

const CREATE_SESSION_400_HINT =
  "The flow defines which input data blocks a session must include. This server sends only " +
  "metadata.subjectId — all this assignment's flow requires; other flows may demand more.";

// The SDK parses input against this shape before a handler ever runs, so its
// constraints are only observable here — hence the export, which the schema
// tests parse directly.
export const CREATE_SESSION_INPUT = {
  flow_id: z.string().min(1).describe("Id of the flow to run. Get valid ids from list_flows."),
  subject_id: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Your own reference for the person or case being verified, e.g. a customer id. " +
        "If omitted, a unique reference is generated.",
    ),
};

export function registerCreateSession(server: McpServer, platform: TrustPlatform): void {
  server.registerTool(
    "create_session",
    {
      title: "Create verification session",
      description:
        "Create a new identity verification session for one flow. Returns the new session's " +
        "id, its status, and the player URL — the link the person being verified opens to " +
        "start the verification. To check on this session later, call get_session with the " +
        "returned session id.",
      inputSchema: CREATE_SESSION_INPUT,
    },
    async ({ flow_id, subject_id }) => {
      try {
        // The API requires metadata.subjectId on every flow (Stage 2 finding),
        // so an omitted subject_id gets a generated value instead of a 400.
        const subjectId = subject_id ?? generateSubjectId();
        const created = await platform.createSession(flow_id, { metadata: { subjectId } });
        if (created.sessionId === undefined) {
          throw apiInvalidResponse("create succeeded but no session id was returned");
        }
        return jsonResult({
          session_id: created.sessionId,
          status: created.sessionStatus,
          player_url: created.playerUrl,
          flow_id,
          subject_id: subjectId,
        });
      } catch (err) {
        return errorResult("create_session", err, {
          resource: "Flow",
          id: flow_id,
          invalidRequestHint: CREATE_SESSION_400_HINT,
        });
      }
    },
  );
}
