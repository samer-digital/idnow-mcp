import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { TrustPlatform } from "../api/trustPlatform.js";
import { errorResult, jsonResult } from "./results.js";

export function registerListFlows(server: McpServer, platform: TrustPlatform): void {
  server.registerTool(
    "list_flows",
    {
      title: "List verification flows",
      description:
        "List the identity verification flows available to this account in the sandbox " +
        "(staging environment). Returns each flow's id and name. Call this first: you need " +
        "a flow id before you can create a session with create_session.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const { content } = await platform.listFlows();
        // Explicit field picks keep the output curated even if Flow grows.
        const flows = content.map(({ id, name }) => ({ id, name }));
        return jsonResult({ flows, count: flows.length });
      } catch (err) {
        return errorResult("list_flows", err);
      }
    },
  );
}
