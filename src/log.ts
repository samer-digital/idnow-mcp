type Level = "INFO" | "WARN" | "ERROR";

// stdout carries the MCP JSON-RPC stream, so every log line goes to stderr.
function write(level: Level, message: string): void {
  process.stderr.write(`${new Date().toISOString()} ${level} ${message}\n`);
}

export const log = {
  info: (message: string): void => write("INFO", message),
  warn: (message: string): void => write("WARN", message),
  error: (message: string): void => write("ERROR", message),
};
