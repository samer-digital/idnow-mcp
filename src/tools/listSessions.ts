import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { TrustPlatform } from "../api/trustPlatform.js";
import { SESSION_STATUSES } from "../api/types.js";
import { statusFilterInvalid } from "../errors.js";
import { errorPayloadResult, errorResult, jsonResult } from "./results.js";

// One page of the newest sessions per flow — the sandbox lists newest-first
// (Stage 3 probe), so page 1 at the maximum limit always covers what the tool
// can return. A status filter searches only inside this window; the tool
// description says so.
const SESSIONS_PAGE_SIZE = 50;
const FIRST_PAGE = 1;
const LIMIT_MIN = 1;
const LIMIT_MAX = 50;
const DEFAULT_LIMIT = 10;

interface SessionRow {
  readonly session_id: string;
  readonly flow_id: string;
  readonly status: string | undefined;
  readonly subject_id: string | undefined;
  readonly created_at: string | undefined;
}

// Exported for the schema tests; see the note in createSession.ts.
export const LIST_SESSIONS_INPUT = {
  flow_id: z
    .string()
    .min(1)
    .optional()
    .describe("Only list sessions of this flow. Omit to search across all flows."),
  status: z
    .string()
    .optional()
    .describe(
      "Only return sessions with this status. One of: " +
        `${SESSION_STATUSES.join(", ")} (any letter case).`,
    ),
  limit: z
    .number()
    .int()
    .min(LIMIT_MIN)
    .max(LIMIT_MAX)
    .default(DEFAULT_LIMIT)
    .describe(`Maximum number of sessions to return (${LIMIT_MIN}-${LIMIT_MAX}).`),
};

export function registerListSessions(server: McpServer, platform: TrustPlatform): void {
  server.registerTool(
    "list_sessions",
    {
      title: "List verification sessions",
      description:
        "List existing verification sessions, most recent first. Searches the " +
        `${SESSIONS_PAGE_SIZE} most recent sessions of each flow. Returns each session's id, ` +
        "flow id, status, subject reference, and creation time, plus count (sessions " +
        "returned) and total (sessions existing across the queried flows, before status " +
        "filtering). Use get_session for full details on one session.",
      inputSchema: LIST_SESSIONS_INPUT,
      annotations: { readOnlyHint: true },
    },
    async ({ flow_id, status, limit }) => {
      // Checked before any network call. A z.enum would reject lowercase input
      // as a protocol error; this keeps the case-insensitive contract with a
      // clean, hinted result instead.
      if (
        status !== undefined &&
        !(SESSION_STATUSES as readonly string[]).includes(status.toUpperCase())
      ) {
        return errorPayloadResult("list_sessions", statusFilterInvalid(status, SESSION_STATUSES));
      }
      const statusFilter = status?.toUpperCase();
      try {
        const flowIds =
          flow_id !== undefined
            ? [flow_id]
            : (await platform.listFlows()).content.map((flow) => flow.id);

        // The API only lists per flow, so "all flows" means one request each.
        const pages = await Promise.all(
          flowIds.map(async (flowId) => ({
            flowId,
            listed: await platform.listSessions(flowId, {
              page: FIRST_PAGE,
              size: SESSIONS_PAGE_SIZE,
            }),
          })),
        );

        let total = 0;
        const sessions: SessionRow[] = [];
        for (const { flowId, listed } of pages) {
          total += listed.page?.totalElements ?? listed.content.length;
          for (const item of listed.content) {
            if (item.sessionId === undefined) continue; // an id-less row is unusable
            if (statusFilter !== undefined && item.sessionStatus?.toUpperCase() !== statusFilter) {
              continue;
            }
            sessions.push({
              session_id: item.sessionId,
              // Stamped from the flow we queried — authoritative even though
              // list items happen to carry a flowId of their own.
              flow_id: flowId,
              status: item.sessionStatus,
              subject_id: item.subjectId,
              created_at: item.createdAt,
            });
          }
        }

        // Newest first across flows; ISO-8601 UTC strings sort lexicographically.
        sessions.sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""));
        const limited = sessions.slice(0, limit);
        return jsonResult({ sessions: limited, count: limited.length, total });
      } catch (err) {
        return errorResult(
          "list_sessions",
          err,
          flow_id === undefined ? undefined : { resource: "Flow", id: flow_id },
        );
      }
    },
  );
}
