import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { TrustPlatform } from "./api/trustPlatform.js";
import { registerCreateSession } from "./tools/createSession.js";
import { registerGetSession } from "./tools/getSession.js";
import { registerListFlows } from "./tools/listFlows.js";
import { registerListSessions } from "./tools/listSessions.js";

// Kept in sync with package.json by hand — reading the file at runtime buys
// nothing for a single-binary take-home.
const SERVER_VERSION = "0.1.0";

// Sent to the client on initialize; steers the model toward the tool chain
// the assignment scores.
const SERVER_INSTRUCTIONS =
  "Tools for the IDnow Trust Platform sandbox (staging environment). Typical chain: " +
  "list_flows to discover flow ids, create_session to start a verification and get the " +
  "player link, then get_session (one session by id) or list_sessions (recent sessions) " +
  "to check progress. Nobody completes the sandbox's dummy flow, so sessions usually " +
  "show CREATED or RUNNING (later EXPIRED) and outcome stays NO_OUTCOME.";

export function buildServer(platform: TrustPlatform): McpServer {
  const server = new McpServer(
    { name: "idnow-trust", version: SERVER_VERSION },
    { instructions: SERVER_INSTRUCTIONS },
  );
  registerListFlows(server, platform);
  registerCreateSession(server, platform);
  registerListSessions(server, platform);
  registerGetSession(server, platform);
  return server;
}
