# Limits, clarification, negotiation and escalation

Synthetic mode only; [real mode](../../README.md#operating-modes) is under construction and refused at startup. Versioned limits, reviewed common answers, gated negotiation positions and human escalation are implemented; legal validation, owner ratification and production authority remain unresolved.

## Why this domain

A fast procurement action is not useful if it exceeds the buyer's authority,
changes published conditions or reveals information to the wrong supplier.
This domain makes those boundaries explicit before an action takes effect,
and gives blocked work a visible route to an authorised human.

The [procurement lifecycle specification](https://github.com/JoranBergfeld/procurement-automation/issues/57)
and [executable policy decision](https://github.com/JoranBergfeld/procurement-automation/issues/34)
require two policy layers, versioned evidence and deterministic checks.
The [escalation decision](https://github.com/JoranBergfeld/procurement-automation/issues/16)
requires a reasoned human decision without allowing mandatory guardrails to
be waived. These are product requirements, not claims that every part of the
intended policy administration is implemented.

Negotiation is particularly constrained. The current
[negotiation policy](../decisions/negotiation-policy.md) permits a narrow
synthetic path on documented assumptions, not established legality.
Its delegated implementation details await owner ratification. The
[legal research](../research/negotiation-legality.md) and
[earlier envelope research](../research/legal-envelope.md) are evidence inputs,
not executable permission or legal approval. The legality question remains
unvalidated even though [#56](https://github.com/JoranBergfeld/procurement-automation/issues/56)
is closed in the issue tracker.

## What this domain really is

Using the [shared glossary](../../GLOSSARY.md):

- **System-level limits** are central law/policy rules, not settings an
  officer may relax for one procurement.
- **Case limits** are officer-set restrictions that can only narrow the
  system-level limits. Each is supplier-visible or internal; publication
  locks the version, and a formal amendment creates another version.
- **Negotiation envelope** is the negotiation-specific part of the case
  limits. It does not mean every limit, and it does not establish that
  negotiation is lawful.
- **Human escalation** is a referral with a recorded reason and visible
  status, not a permission to bypass a failed check.
- **Audit record** preserves the applicable versions, actors, outcomes and
  reasons. A proposal is not an accepted offer or an award.

The implementation has separate stores and gates for general case limits,
negotiation envelopes and clarification disclosures. They are not one
unified policy engine. The general limit slice models total EUR value and
maximum negotiation adjustment; the newer negotiation gate instead evaluates
published price/commercial terms against explicit envelope bounds. It does
not derive permission from the older adjustment field.

Clarification answers a question using reviewed common text. Negotiation
proposes a structured change to an eligible commercial term. Neither buyer
agent can accept an offer or award a contract. Suppliers respond through
their own offer lifecycle, not a bilateral bargaining endpoint; see
[offers, review and award](offers-review-award.md).

Interfaces and case presentation belong to
[workspace and portals](workspace-and-portals.md); notice preparation belongs
to [requirements and notices](requirements-and-notices.md). This domain reads
officer-recorded publication facts rather than independently verifying them
against a notice or public register.

## Flow

```mermaid
flowchart TD
    Policy["Recorded system policy"] --> Limits["Officer publishes narrowed case limits"]
    Limits --> Action["Proposed consequential action"]
    Action --> Check{"Applicable versions and bounds pass"}
    Check -->|Yes| Record["Record permitted action and policy basis"]
    Check -->|No| Hold["Do not apply action"]
    Hold --> Escalate["Record attempt and human escalation"]
    Escalate --> Review["Shared reviewer queue"]
    Review --> Outcome["Return for changes or stop or transfer"]
```

For a non-mandatory manual escalation, an authorised reviewer can also
record `proceed`. Policy-guardrail escalations are mandatory and cannot use
that outcome to waive their check.

```mermaid
flowchart TD
    Question["Supplier question"] --> Clearance["Officer reviews exact common text"]
    Clearance --> Clarify["Clarification agent proposes reviewed text"]
    Facts["Locked procedure facts and envelope"] --> Permission{"Negotiation permission passes"}
    Permission -->|Yes| Negotiate["Negotiation agent proposes term and value"]
    Permission -->|No| Held["Held and escalated without inference"]
    Clarify --> Approval["Officer approves exact output"]
    Negotiate --> Approval
    Approval --> Recheck{"Current authority and policy still pass"}
    Recheck -->|Yes| Publish["Record identical message and eligible recipients"]
    Recheck -->|No| Block["No publication"]
    Publish --> Read["Supplier reads its correspondence"]
```

Negotiation approval also binds the rendered message hash. Manual
publication paths bypass model drafting, not the domain's publication gate.
"Distributed" and "sent" mean database records and recipient mappings here;
they do not prove a supplier read the message or an external network delivered it.

## Technical architecture

These modules run inside the Node HTTP officer workspace and use synchronous
SQLite statements through `DatabaseSync`. There is no dedicated Azure
negotiation service or escalation worker in this slice. Buyer drafting uses
the shared `InferenceClient`; model hosting and run lifecycle belong to
[agent runtime](agent-runtime.md), and Azure hosting belongs to
[deployment and operations](deployment-and-operations.md).

| Component | Code and responsibility |
|---|---|
| General case limits | [limits.ts](../../procurement-system/src/officer-workspace/limits.ts): configured policy lookup, publication, narrowing amendments, consequential-action checks and visibility filtering. |
| Reviewer limit evidence | [limits-review.ts](../../procurement-system/src/officer-workspace/limits-review.ts): read-only evidence for two synthetic limit cases and a fixed reviewer set; not a general reviewer administration interface. |
| Executable negotiation rules | [negotiation-rules.ts](../../procurement-system/src/officer-workspace/negotiation-rules.ts): procedure dispositions, value bands, date helpers, envelope validation and position bounds. |
| Negotiation state and publication | [negotiation.ts](../../procurement-system/src/officer-workspace/negotiation.ts): recorded facts, envelopes, policy gate, positions, correspondence and blocked attempts. |
| Reviewed disclosure | [clarifications.ts](../../procurement-system/src/officer-workspace/clarifications.ts): questions, exact-text clearances, common publication and recipient records. |
| Buyer agent definitions | [buyer-negotiation.ts](../../procurement-system/src/agents/buyer-negotiation.ts) and [buyer-clarification.ts](../../procurement-system/src/agents/buyer-clarification.ts): bounded inputs, structured outputs and application callbacks. |
| Officer agent review | [negotiation handler](../../procurement-system/src/officer-workspace/buyer-negotiation.ts) and [clarification handler](../../procurement-system/src/officer-workspace/buyer-clarification.ts): draft, approve/reject, apply and scenario-bound evidence operations. |
| Escalation workflow | [escalation.ts](../../procurement-system/src/officer-workspace/escalation.ts): role queue, state transitions, typed decisions, scoped workflow updates and append-only events. |
| Synthetic case bindings | [negotiation fixtures](../../procurement-system/src/campaign/fixtures/negotiation.ts): case membership, officer/auditor grants, example rule context and receipt aliases, outside the rule engine. |

The main stored records are:

- `system_limit_policies`, `case_limit_configuration`, `case_limit_versions`,
  `case_limit_actions` and `case_limit_attempts` for general limit evidence.
- `negotiation_policies`, `negotiation_case_facts`, `negotiation_envelopes`,
  `negotiation_closures`, positions, recipients and attempts for negotiation.
- `supplier_questions`, `clarification_disclosure_clearances`,
  `common_clarifications`, recipients and attempts for clarification.
- `agent_runs` and `agent_run_decisions` for proposal/approval evidence;
  `escalations`, `workflow_steps` and `case_events` for human referral.

Officer operations include `/limits/{case}/publish`, `/amendments` and
`/actions`; negotiation uses `/negotiation/{case}/procedure`, `/context`,
`/envelope`, `/positions` and `/close`. Agent review uses
`/cases/{case}/negotiation-agent` and `/clarification-agent`.
These handlers perform their own authority checks, whose mechanisms differ:
limits and clarification use case assignments; negotiation permits an
authorised creator or recorded officer grant; escalation roles are mapped
from synthetic identities. See [identity, access and privacy](identity-access-privacy.md)
for the wider boundary, not a claim of production-grade role administration.

Supplier and gateway reads return scoped messages, not envelope bounds or
another supplier's questions. The raw handlers include mock X-Road checks;
the signed product boundary is covered by
[supplier agents and X-Road](supplier-agents-and-xroad.md).
Auditor routes expose policy/version provenance and recipient mappings.
The correspondence trace explicitly reports `gateway_reads_recorded: false`.
Wider release and persistence guarantees belong to
[transparency and audit](transparency-and-audit.md) and
[ledger and evidence](ledger-and-evidence.md).

The [runtime guard](../../procurement-system/src/officer-workspace/runtime-guard.ts)
refuses `real-data` mode. This is a data-handling boundary distinct from
negotiation's assumed legal basis.

## Deep dives

### 1. A recorded version is the action's basis, not a request's permission

In [limits.ts](../../procurement-system/src/officer-workspace/limits.ts),
initial publication requires the configured policy and nonnegative
whole-number limits no greater than its ceilings. Supplier views expose
`maximum_total_value_eur`; `maximum_negotiation_adjustment_eur` stays internal.
An amendment needs the current version and a reason, cannot widen either
limit, and transactionally supersedes the old version.

The direct action route checks the submitted case version, disallows
mandatory-check override fields and permits only the supported value
commitment. It records source, effective date and case version, with
`legal_permission: not-established`. `checkAgentAction` separately checks an
agent's permitted actions and policy restrictions; supported negotiation
positions are delegated to the negotiation gate. Human approval does not
turn an out-of-scope agent action into an allowed action.

The policy-owner administration UI, full guided case-limit journey and
threshold-driven second approval described in
[#34](https://github.com/JoranBergfeld/procurement-automation/issues/34)
are not implemented by these handlers.
Focused [limit tests](../../procurement-system/tests/end-to-end/limits.test.mjs)
cover visibility, stale versions, overruns, narrowing and prohibited actions.

### 2. Negotiation and clarification have different content controls

The compiled negotiation rule version is `RHS-2026-11-v1`, with a supported
procedure-start window of 2026-11-01 through 2026-12-31. The gate verifies
stored rule JSON and metadata against that compiled version. Only an ordinary
simple procedure in the matching value band is conditionally supported;
open/restricted procedures and framework/DPS bargaining are prohibited, and
other procedures remain outside the documented assumptions.

The gate requires recorded publication conditions, buyer rules, published
terms, term definitions, calendar and deadline. Positions wait until the
deadline has passed. Price has buyer-set bounds, not a universal legal cap.
An envelope may contain multiple price/commercial terms; amendments can
remove terms or narrow bounds, but cannot add terms or change their meaning
or baseline. Closure records that final offers were invited and blocks
further positions; it is not an external invitation-delivery mechanism.

The model proposes a term and whole-number value, never supplier text.
`renderPositionMessage` uses recorded labels, units and baseline. Approval
binds both output and message hashes; application rechecks the current
envelope and rendered message. One transaction records the position and all
eligible recipient mappings. Compatibility aliases such as `SYS-001` are
receipts only; `governing_rules_version` identifies the actual rule version.

`NEGOTIATION_LEGAL_BASIS=documented-assumptions` is the default; `disabled`
or any unrecognised value blocks positions. Evidence records the basis,
`legal_review: pending` and `approval: null`. This implements the current
[decision](../decisions/negotiation-policy.md), superseding older "legal review
must happen first" wording without claiming approval. The
[assumptions record](../assumptions/negotiation-policy.md) retains unverified
term classification, eligibility, date counting and authority assumptions.
The separate seven-working-day standstill helper is not wired to award or
signature routes. The illustrative
[negotiation-share assumption](../assumptions/procedure-bands-and-negotiation-share.md)
does not determine eligibility; it belongs to
[measurement and business case](measurement-and-business-case.md).

Clarification instead requires the latest approved disclosure clearance for
one question and case-limits version, with exact text equality. A changed or
revoked clearance, revoked assignment or stale version blocks an approved
draft at publication. The model receives question text without supplier
metadata, offers or internal limits. The
[clarification decision](../decisions/buyer-clarification-agent.md) explicitly
treats reviewed text as a human assertion, not legal clearance or a
confidentiality classifier. An older pinned agent version is not silently
upgraded; an authorised checkpoint remains necessary.

[Rule tests](../../procurement-system/tests/end-to-end/negotiation-rules.test.mjs),
[negotiation-agent tests](../../procurement-system/tests/agent-runtime/buyer-negotiation.test.mjs)
and [clarification-agent tests](../../procurement-system/tests/agent-runtime/buyer-clarification.test.mjs)
exercise those boundaries. They do not establish legal validity or model
qualification; campaign contracts belong to
[scenario oracle and campaigns](scenario-oracle-and-campaigns.md).

### 3. An escalation records a block; it does not erase the guardrail

[escalation.ts](../../procurement-system/src/officer-workspace/escalation.ts)
uses `Open`, `Under review`, `Awaiting information` and `Resolved`.
Reviewers share a role-based queue with no individual owner. Items become
visibly overdue after 24 hours; no reminder, automatic transfer or automatic
resolution runs.

The manual eligibility flow marks eligibility review and dependent evaluation
blocked while leaving an administrative check available. Policy blocks
instead record their explicit scope, such as "proposed negotiation and
dependent work", and withhold the action in its domain handler. They do not
populate a general dependency graph or automatically change every workflow
step named by that descriptive scope.

Decisions require current mapped reviewer authority and `Under review`
status. `return` requires a named recipient and specified action; `transfer`
routes to the senior reviewer role and returns the item to `Open`.
Non-mandatory `proceed` resumes the scoped workflow only after recording the
decision. Mandatory guardrails reject `proceed`, including policy-generated
negotiation and disclosure blocks.

SQLite triggers forbid event updates/deletes, deletion of escalations,
changes to their raising record and changes after a final decision.
A later manual challenge links a new escalation to the prior resolved one.
The audit export claims append-only enforcement only when all required
triggers exist; this is local enforcement, not independent external custody.
[Append-only tests](../../procurement-system/tests/end-to-end/escalation-append-only.test.mjs)
and [procedure tests](../../procurement-system/tests/end-to-end/escalation-procedures.test.mjs)
cover immutable history and rejected decision evidence.
