# Engineering notes

Log of corrections to AI-generated code. Entry format: what was generated →
what was wrong → the fix → commit ref.

## Stage 1 — flows response shape (2026-07-27)

- Generated: `scripts/smoke.ts` assumed list-flows returns either a bare array
  or `{ flows: [...] }` — both guesses; the docs never showed the response
  body.
- Wrong: the real API wraps collections in a pagination envelope — top-level
  `content` (the array) and `page`
  (`{ size, number, totalElements, totalPages }`, with `number` 1-based).
- Fix: smoke.ts now expects `{ content, page }` and prints the page object so
  Stage 2 list-sessions starts from the real pagination vocabulary; CLAUDE.md
  endpoint map + Verify-first updated in the same change.
- Verified in the same run (no correction needed): auth host first guess
  `https://auth.eu.platform.idnow.sx` answered 200; `client_secret_post`
  form-urlencoded accepted; `expires_in=86400`; flow fields `id` and `name`
  exactly as briefed.
- Commit ref: stage 1 commit (fill in hash at commit time).
