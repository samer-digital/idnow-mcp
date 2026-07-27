import { apiInvalidResponse } from "../errors.js";
import type { ApiClient } from "./client.js";
import type {
  CreatedSession,
  Flow,
  PageInfo,
  Paginated,
  Session,
  SessionSummary,
} from "./types.js";

// The only module that knows Trust Platform paths. The asymmetry is the
// documented API, not an accident: create/list sessions are flow-scoped,
// get-session is not (see CLAUDE.md endpoint map).

// Page selection for the sessions list. The wire param is `page` (1-based) —
// the envelope's own field is called `number`, but the sandbox IGNORES
// `?number=` as a query param (probed live in Stage 3; see ENGINEERING_NOTES).
export interface SessionPageQuery {
  readonly page?: number;
  readonly size?: number;
}

export interface TrustPlatform {
  listFlows(): Promise<Paginated<Flow>>;
  // `body` is required on purpose: every flow demands metadata.subjectId
  // (docs + live flow spec), so a default {} would always 400.
  createSession(
    flowId: string,
    body: Readonly<Record<string, unknown>>,
  ): Promise<CreatedSession>;
  // Pinned to the confirmed wire vocabulary (Stage 3): `page` + `size`.
  listSessions(flowId: string, query?: SessionPageQuery): Promise<Paginated<SessionSummary>>;
  getSession(sessionId: string): Promise<Session>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Keys-only summary: enough to record a surprise shape without dumping bodies.
function keysSummary(body: unknown): string {
  if (isRecord(body)) return `top-level keys: ${Object.keys(body).join(", ")}`;
  return `top-level type: ${Array.isArray(body) ? "array" : typeof body}`;
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

// Ids are strings today; tolerate a numeric id rather than fail the narrowing.
function idField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (typeof value === "string" && value !== "") return value;
  if (typeof value === "number") return String(value);
  return undefined;
}

function numberField(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parsePage(value: unknown): PageInfo | null {
  if (!isRecord(value)) return null;
  const size = numberField(value, "size");
  const number = numberField(value, "number");
  const totalElements = numberField(value, "totalElements");
  const totalPages = numberField(value, "totalPages");
  if (
    size === undefined ||
    number === undefined ||
    totalElements === undefined ||
    totalPages === undefined
  ) {
    return null;
  }
  return { size, number, totalElements, totalPages };
}

// Collections come wrapped in { content, page } — confirmed live for flows,
// expected for sessions. A miss throws with a keys-only summary so the smoke
// run records reality instead of guessing (CLAUDE.md rule 9).
function parseEnvelope(body: unknown, what: string): Paginated<Record<string, unknown>> {
  const envelopeError = (): never => {
    throw apiInvalidResponse(
      `${what}: expected a { content, page } envelope — ${keysSummary(body)}`,
    );
  };
  if (!isRecord(body)) return envelopeError();
  const contentRaw = body["content"];
  if (!Array.isArray(contentRaw)) return envelopeError();
  const content: readonly unknown[] = contentRaw;
  const items = content.map((item, index): Record<string, unknown> => {
    if (!isRecord(item)) {
      throw apiInvalidResponse(`${what}: content[${index}] is not an object`);
    }
    return item;
  });
  return { content: items, page: parsePage(body["page"]) };
}

// Create nests id/status under sessionContext (confirmed live); get-session
// and list items use flat top-level fields — one tolerant extractor covers
// all three shapes.
function extractSessionId(record: Record<string, unknown>): string | undefined {
  const context = record["sessionContext"];
  if (isRecord(context)) {
    const nested = idField(context, "sessionId");
    if (nested !== undefined) return nested;
  }
  return idField(record, "sessionId") ?? idField(record, "id");
}

function extractSessionStatus(record: Record<string, unknown>): string | undefined {
  const context = record["sessionContext"];
  if (isRecord(context)) {
    const nested = stringField(context, "sessionStatus");
    if (nested !== undefined) return nested;
  }
  return stringField(record, "sessionStatus");
}

export function createTrustPlatform(client: ApiClient, environment: string): TrustPlatform {
  const env = encodeURIComponent(environment);

  return {
    async listFlows(): Promise<Paginated<Flow>> {
      const envelope = parseEnvelope(await client.request(`/api/v1/flows/${env}`), "flows");
      const flows = envelope.content.map((record, index): Flow => {
        const id = idField(record, "id");
        const name = stringField(record, "name");
        if (id === undefined || name === undefined) {
          throw apiInvalidResponse(
            `flows: content[${index}] missing id/name — keys: ${Object.keys(record).join(", ")}`,
          );
        }
        return { id, name };
      });
      return { content: flows, page: envelope.page };
    },

    async createSession(flowId, body) {
      const parsed = await client.request(
        `/api/v1/flows/${encodeURIComponent(flowId)}/${env}/sessions`,
        { method: "POST", body },
      );
      if (!isRecord(parsed)) {
        throw apiInvalidResponse(`create-session: ${keysSummary(parsed)}`);
      }
      return {
        sessionId: extractSessionId(parsed),
        sessionStatus: extractSessionStatus(parsed),
        playerUrl: stringField(parsed, "playerUrl"),
        raw: parsed,
      };
    },

    async listSessions(flowId, query) {
      const params: Record<string, number> = {};
      if (query?.page !== undefined) params["page"] = query.page;
      if (query?.size !== undefined) params["size"] = query.size;
      const envelope = parseEnvelope(
        await client.request(`/api/v1/flows/${encodeURIComponent(flowId)}/${env}/sessions`, {
          query: params,
        }),
        "sessions",
      );
      const sessions = envelope.content.map(
        (record): SessionSummary => ({
          sessionId: extractSessionId(record),
          sessionStatus: extractSessionStatus(record),
          subjectId: stringField(record, "subjectId"),
          createdAt: stringField(record, "createdAt"),
        }),
      );
      return { content: sessions, page: envelope.page };
    },

    async getSession(sessionId) {
      // Deliberately NOT flow-scoped — the endpoint-map asymmetry.
      const parsed = await client.request(
        `/api/v1/${env}/sessions/${encodeURIComponent(sessionId)}`,
      );
      if (!isRecord(parsed)) {
        throw apiInvalidResponse(`get-session: ${keysSummary(parsed)}`);
      }
      return {
        sessionId: extractSessionId(parsed),
        sessionStatus: extractSessionStatus(parsed),
        outcome: stringField(parsed, "outcome"),
        subjectId: stringField(parsed, "subjectId"),
        createdAt: stringField(parsed, "createdAt"),
        updatedAt: stringField(parsed, "updatedAt"),
        raw: parsed,
      };
    },
  };
}
