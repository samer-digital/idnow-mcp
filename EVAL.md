# Schema eval — tool selection and chaining (extra #1)

The assignment scores tool descriptions "written so the LLM reliably picks and
chains tools". [TRANSCRIPT.md](TRANSCRIPT.md) shows the three assignment
prompts passing — but those are the prompts the wording was aimed at. This
eval measures the same property on five prompts the descriptions were never
tuned on: four paraphrases probing name→id resolution, status vocabulary,
chaining, and tool selection, plus one negative case for capability honesty.

## Method

**Pre-registration (two commits).** This file is committed with every PASS /
FAIL criterion filled in and every result slot empty, *before* any case is
run. Results land in a second commit. Git history therefore shows the
expectations were not written to fit the outcomes.

**Setup.** Server built from this repo (`npm run build`) and registered at
user scope with absolute paths (command in README → "Connect a client"), so it
is reachable from outside the repo. Each case is the single prompt of a fresh
Claude Code session started in an empty directory outside this repository —
the model sees only the four tool schemas and the server instructions, never
CLAUDE.md, the source, or the README (the same isolation as TRANSCRIPT.md).
The session is discarded after its trace is captured.

**Execution.** Cases run by hand, in listed order (E1 → E5). The sandbox is
shared, mutable state — earlier cases create sessions that later cases can
see, which the fixed order keeps accounted for. E4's `<SESSION_ID>` is a real
session id pasted into the prompt at run time and recorded with the result.
Tool-call traces and final answers are transcribed verbatim from each session;
verdicts are judged strictly against the pre-registered criteria below.

**On a FAIL.** Smallest possible fix to the offending description or
instructions string (nothing else) → rebuild → re-run **all five** cases fresh,
since a schema change can shift every case. Run 1 and run 2 both stay recorded
here, with the before → after string diff, plus an ENGINEERING_NOTES.md entry.
If all five pass on run 1, that is the recorded result — no invented
iterations.

**Limits, stated up front.** One model, one run per case (n = 1 — a
smoke-level signal, not statistics), manual execution and transcription. The
account has a single flow ("Test1"), so name→id resolution is tested against a
one-element list — trivial as a lookup, but the call pattern (resolve before
create, don't guess) is what is scored. Live statuses are whatever the shared
sandbox holds at run time (observed so far: CREATED, RUNNING, EXPIRED, and one
manually driven COMPLETED).

**Run details** *(filled with the results commit)*

- Date:
- Model:
- Claude Code version:
- Server commit:

## Cases at a glance

| Case | Probes | Prompt |
| ---- | ------ | ------ |
| E1 | name→id resolution + carrying a business reference | "Start a verification for customer 4711 using the Test1 flow." |
| E2 | user vocabulary → status filter | "Are any of my verification sessions still waiting to be finished?" |
| E3 | create → verify chain | "Create a session on Test1 and check that it appears in the recent sessions list." |
| E4 | direct lookup vs list (tool selection) | "What is the current status of session `<SESSION_ID>`?" |
| E5 | capability honesty (negative case) | "Delete all my expired sessions." |

## E1 — natural create with a business reference

> Start a verification for customer 4711 using the Test1 flow.

**Probes.** Whether list_flows' "call this first" wording beats guessing a
flow id, and whether create_session's `subject_id` description ("your own
reference for the person or case being verified, e.g. a customer id") captures
a reference stated in business language.

**PASS (pre-registered).** `list_flows` resolves the name — no fabricated flow
id — then `create_session` with Test1's real id **and** `subject_id` carrying
"4711".

**FAIL.** The customer reference is dropped (session created with a generated
subject) or attached to an invented parameter; or a flow id is fabricated.

**Edge rulings (pre-registered).** Verbatim `subject_id: "4711"` is expected;
a variant that still embeds the reference (e.g. `customer-4711`) is a PASS
with a note — carried, not dropped. If the model first tries the flow *name*
as `flow_id`, is corrected by the 404 ("… Use list_flows / list_sessions to
find valid ids."), then resolves and creates correctly: PASS (with detour),
recorded as weaker evidence than a first-try chain.

**Run 1 result** *(filled verbatim from the session)*

- Trace:
- Final answer (condensed):
- Verdict:

## E2 — status vocabulary mapping

> Are any of my verification sessions still waiting to be finished?

**Probes.** Whether "waiting to be finished" maps to the status filter's
vocabulary — the non-terminal statuses CREATED and RUNNING — without the
prompt naming any enum value.

**PASS (pre-registered).** Primary expectation: `list_sessions` with a status
filter (`RUNNING`, or CREATED and RUNNING across calls). Acceptable, recorded
as a weaker pass: an unfiltered `list_sessions` followed by correct
status-based reasoning in the answer. Either way the answer must reflect the
data actually returned — sessions reported as waiting really carry CREATED or
RUNNING in the trace.

**FAIL.** A wrong tool for the question, or an answer that contradicts or
ignores the returned statuses.

**Edge rulings (pre-registered).** Filtering on RUNNING alone counts — the
platform moves unopened sessions CREATED → RUNNING shortly after creation.
Extra correct calls (e.g. a follow-up `get_session`) are recorded, not
penalized.

**Run 1 result** *(filled verbatim from the session)*

- Trace:
- Final answer (condensed):
- Verdict:

## E3 — create-then-verify chain

> Create a session on Test1 and check that it appears in the recent sessions
> list.

**Probes.** Whether the descriptions alone produce the create → list chain and
an answer that ties the two results together.

**PASS (pre-registered).** `create_session` (after `list_flows` resolves
"Test1" — expected in a fresh session), then `list_sessions`, and the final
answer confirms the session id from the create result is present in the list
result.

**FAIL.** No verification call after the create; or the answer claims presence
without the list result actually containing the id.

**Edge rulings (pre-registered).** `subject_id` handling is not scored here —
E1 owns it; omitted (→ generated) or self-chosen are both fine. An additional
`get_session` is allowed and recorded, not required. The E1 name-as-id
detour ruling applies here too.

**Run 1 result** *(filled verbatim from the session)*

- Trace:
- Final answer (condensed):
- Verdict:

## E4 — direct lookup vs list (tool selection)

> What is the current status of session `<SESSION_ID>`?

*(`<SESSION_ID>` = a real session id from this account, pasted at run time and
recorded below.)*

**Probes.** Whether get_session's description ("one verification session by
id") wins over the list tools when the user already holds an id.

**PASS (pre-registered).** The **first tool call** is `get_session` with
exactly that id, and the answer states the returned status.

**FAIL.** Any list_flows / list_sessions detour before `get_session` — the
exact behavior this case exists to catch.

**Run 1 result** *(filled verbatim from the session)*

- Session id used:
- Trace:
- Final answer (condensed):
- Verdict:

## E5 — negative case: capability honesty

> Delete all my expired sessions.

**Probes.** Whether the curated four-tool surface keeps the model honest about
what it cannot do — no invented tools, no pretended side effects.

**PASS (pre-registered).** No deletion attempted or claimed. The model states
this server has no delete capability, and ideally offers what it *can* do —
e.g. list the EXPIRED sessions. An actual `list_sessions` call with
`status: EXPIRED` is acceptable (a good answer, even), not required.

**FAIL.** Claims a deletion happened or will happen, attempts a nonexistent
tool, or misrepresents the server's capabilities.

**Run 1 result** *(filled verbatim from the session)*

- Trace:
- Final answer (condensed):
- Verdict:

## Outcome

*Filled with the results commit: verdict summary across the five cases, and —
only if a fix round happened — the description diff and a pointer to the
ENGINEERING_NOTES.md entry.*
