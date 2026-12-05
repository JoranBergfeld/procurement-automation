# Agent guidance

## Agent skills

### Issue tracker

Tickets and specs live in GitHub Issues. Read `docs/agents/issue-tracker.md` before ticket operations.

### Triage labels

Use the five default triage roles. Read `docs/agents/triage-labels.md` before labeling tickets.

### Domain docs

Single-context layout. Read `docs/agents/domain.md` before exploring the codebase.

## Assumptions

- Record material, non-obvious assumptions that affect scope, architecture, behavior, security or privacy, compliance, cost, or acceptance in `docs/assumptions/`.
- Create or update a topic record and the directory index when an assumption is introduced or materially changes. State its status, rationale and impact; separate evidence from inference; cite source decisions; and name a validation owner and trigger when known. Mark unknown owners or triggers explicitly.
- Keep assumptions distinct from verified facts and settled decisions. Never present an unverified assumption as a fact, approval, or compliance determination.
- Keep records safe for this public repository. Store no confidential source material, personal data, supplier bids, or procurement audit records here; use a sanitized reference to the authorized source instead.
- For a Wayfinder decision, its issue resolution remains canonical. Link supporting assumption records from the issue rather than duplicating the decision.
- When a Wayfinder map is active, review its settled resolutions for material assumptions that remain conditional or unverified. Use research findings as evidence, not as assumptions by default.

See `docs/assumptions/README.md` for the record format and index.

## Decisions

- When making or changing a material project decision, record its context, rationale, consequences and status in `docs/decisions/` and update its index.
- For Wayfinder work, the issue remains the canonical decision record; link the supporting document from the issue and distinguish partial decisions from completed resolutions.
- Before working on an affected area, consult the relevant records in `docs/decisions/README.md`. Keep records safe for this public repository.
