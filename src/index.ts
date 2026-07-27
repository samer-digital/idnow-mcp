import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createApiClient } from "./api/client.js";
import { createTrustPlatform } from "./api/trustPlatform.js";
import { createTokenManager } from "./auth/tokenManager.js";
import { loadConfig } from "./config.js";
import { log } from "./log.js";
import { buildServer } from "./server.js";

// Composition root: the only place real IO (env, fetch, clock, stdio) is
// wired into the layers. Everything below this file takes its dependencies as
// arguments, so tests can swap them.

const config = loadConfig();

const tokenManager = createTokenManager({
  fetchFn: fetch,
  now: Date.now,
  authBase: config.authBase,
  clientId: config.clientId,
  clientSecret: config.clientSecret,
});
const client = createApiClient({ fetchFn: fetch, tokenManager, apiBase: config.apiBase });
const platform = createTrustPlatform(client, config.environment);

try {
  await buildServer(platform).connect(new StdioServerTransport());
  // Stdout belongs to the JSON-RPC stream; the startup note goes to stderr.
  log.info(`idnow-trust-mcp connected on stdio — api=${config.apiBase} env=${config.environment}`);
} catch (err) {
  log.error(
    `fatal: could not start the MCP server — ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
}
