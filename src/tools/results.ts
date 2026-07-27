import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { mapApiError, type ToolErrorContext, type ToolErrorPayload } from "../errors.js";
import { log } from "../log.js";

// The only module that shapes tool results: success and failure both leave as
// one compact JSON text block — small, flat, machine-parseable. isError plus a
// mapped payload is the failure channel; handlers never throw across the MCP
// boundary (the SDK's own catch path would echo raw error text to the model).

export function jsonResult(payload: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(payload) }] };
}

// For errors the tool layer detects itself (bad input, before any network
// call) — the payload is prebuilt by an errors.ts factory.
export function errorPayloadResult(toolName: string, payload: ToolErrorPayload): CallToolResult {
  log.warn(`tool ${toolName}: ${payload.code} — ${payload.message}`);
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ error: payload }) }],
  };
}

// For caught exceptions: one mapping (errors.ts) turns anything thrown by the
// layers below into the error table's wording.
export function errorResult(
  toolName: string,
  err: unknown,
  ctx?: ToolErrorContext,
): CallToolResult {
  const payload = mapApiError(err, ctx);
  if (payload.code === "internal") {
    // A bug in this server, not a sandbox condition — detail to stderr only.
    log.error(`tool ${toolName}: unexpected error — ${String(err)}`);
  }
  return errorPayloadResult(toolName, payload);
}
