import { log } from "./log.js";

export interface Config {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly apiBase: string;
  readonly authBase: string;
  readonly environment: string;
}

const DEFAULT_API_BASE = "https://api.eu.platform.idnow.sx";
const DEFAULT_AUTH_BASE = "https://auth.eu.platform.idnow.sx";
const DEFAULT_ENVIRONMENT = "staging";

// Empty-or-whitespace counts as unset so `IDNOW_API_BASE=` doesn't defeat a default.
function readVar(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value === undefined || value === "" ? undefined : value;
}

function validatedBase(name: string, value: string, problems: string[]): string {
  const stripped = value.replace(/\/+$/, "");
  try {
    const url = new URL(stripped);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      problems.push(`${name} must be an http(s) URL, got "${stripped}".`);
    }
  } catch {
    problems.push(`${name} is not a valid URL: "${stripped}".`);
  }
  return stripped;
}

export function loadConfig(): Config {
  const problems: string[] = [];

  const clientId = readVar("IDNOW_CLIENT_ID");
  const clientSecret = readVar("IDNOW_CLIENT_SECRET");
  // Credential values are never echoed — only their absence is reported.
  if (clientId === undefined) problems.push("IDNOW_CLIENT_ID is missing.");
  if (clientSecret === undefined) problems.push("IDNOW_CLIENT_SECRET is missing.");

  const apiBase = validatedBase(
    "IDNOW_API_BASE",
    readVar("IDNOW_API_BASE") ?? DEFAULT_API_BASE,
    problems,
  );
  const authBase = validatedBase(
    "IDNOW_AUTH_BASE",
    readVar("IDNOW_AUTH_BASE") ?? DEFAULT_AUTH_BASE,
    problems,
  );
  const environment = readVar("IDNOW_ENV") ?? DEFAULT_ENVIRONMENT;

  if (problems.length > 0 || clientId === undefined || clientSecret === undefined) {
    for (const problem of problems) {
      log.error(`config: ${problem}`);
    }
    log.error("config: fix .env (see .env.example) and retry.");
    process.exit(1);
  }

  return { clientId, clientSecret, apiBase, authBase, environment };
}
