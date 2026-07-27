// Wire shapes narrowed to the fields this project reads.
// Confirmed-live shapes (Flow, the pagination envelope) use required fields;
// unconfirmed ones stay `string | undefined` with a `raw` escape hatch until
// the Stage 2 smoke run shows the real bodies and Stage 3 pins the types.

export interface PageInfo {
  readonly size: number;
  // 1-based — confirmed live in Stage 1.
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

// Create-session response. The docs put the id at sessionContext.sessionId —
// unverified, so extraction is tolerant and `raw` keeps the whole parsed body
// for smoke's discovery prints. Stage 3 trims `raw` once fields are confirmed.
export interface CreatedSession {
  readonly sessionId: string | undefined;
  readonly sessionStatus: string | undefined;
  readonly playerUrl: string | undefined;
  readonly raw: Readonly<Record<string, unknown>>;
}

// Get-session response (the non-flow-scoped endpoint).
export interface Session {
  readonly sessionId: string | undefined;
  readonly sessionStatus: string | undefined;
  readonly outcome: string | undefined;
  readonly raw: Readonly<Record<string, unknown>>;
}
