// Wire shapes narrowed to the fields this project reads.
// All confirmed live (Stage 1–3 smoke runs + probes): the pagination envelope,
// Flow, the nested create response, the flat get response, and the list items.
// `raw` on the session shapes feeds scripts/smoke.ts discovery prints only —
// tool code never reads it, so nothing un-curated can leak into a tool result.

export interface PageInfo {
  readonly size: number;
  // 1-based — confirmed live in Stage 1. `number` is the envelope's FIELD
  // name only; the query param that selects a page is `page` (Stage 3 probe).
  readonly number: number;
  readonly totalElements: number;
  readonly totalPages: number;
}

export interface Paginated<T> {
  readonly content: readonly T[];
  readonly page: PageInfo | null;
}

export interface Flow {
  readonly id: string;
  readonly name: string;
}

// Session status enum, from the flow's generated OpenAPI spec (Stage 2).
export const SESSION_STATUSES = [
  "CREATED",
  "RUNNING",
  "EXPIRED",
  "ERROR",
  "ABORTED",
  "COMPLETED",
] as const;

// Create-session response: id and status arrive nested under sessionContext —
// confirmed live in Stage 2 (asymmetric with the flat get-session body).
export interface CreatedSession {
  readonly sessionId: string | undefined;
  readonly sessionStatus: string | undefined;
  readonly playerUrl: string | undefined;
  readonly raw: Readonly<Record<string, unknown>>;
}

// Get-session response (the non-flow-scoped endpoint): FLAT body, confirmed
// live in Stage 2. `results` and `metadata` exist on the wire but are never
// extracted — they carry the verification data (PII), and the LLM-facing
// surface stays least-privilege.
export interface Session {
  readonly sessionId: string | undefined;
  readonly sessionStatus: string | undefined;
  readonly outcome: string | undefined;
  readonly subjectId: string | undefined;
  readonly createdAt: string | undefined;
  readonly updatedAt: string | undefined;
  readonly raw: Readonly<Record<string, unknown>>;
}

// One row of the flow-scoped session list, narrowed to what list_sessions
// surfaces. Items also carry flowId/startedAt/lastStep/results/metadata on the
// wire (Stage 3 probe) — flow_id is stamped from the queried flow instead, and
// results/metadata stay unexposed on purpose.
export interface SessionSummary {
  readonly sessionId: string | undefined;
  readonly sessionStatus: string | undefined;
  readonly subjectId: string | undefined;
  readonly createdAt: string | undefined;
}
