# Draft scenario contracts

## Case creation and requirements approval contracts

**Status: Human-approved.** The maintainer approved the exact versions of
`CASE-001.json` and `CASE-002.json` in this session. Their hashes are recorded
in `oracle/approvals/`. Repository protection of those records is not yet
verified; the approval records are assertions, not authenticated signatures.

Both files are the same contract inputs for scripted and model-driven
synthetic-user journeys. Actors receive only their journey steps or persona
and goal; the oracle evaluates the results afterwards using separately scoped,
read-only audit-export evidence. The fixtures and identities are fictional.
There are no product adapters, live services, real procurement records,
identity providers or signing integrations in this deliverable.

The contracts trace to stories 3–5 in [issue #57](https://github.com/JoranBergfeld/procurement-automation/issues/57)
and the authority and evaluation decisions listed in each file. They use the
schema and custody constraints from [issue #58](https://github.com/JoranBergfeld/procurement-automation/issues/58).
These two scenarios do not constitute a qualification suite or satisfy the
five-distinct-case minimum for an applicable scenario group or serious risk.

## Notice scenario contracts

`NOTICE-001.json` and `NOTICE-002.json` are draft scenario contracts authored
from specification #57 and its linked publication, eForms, policy, and
escalation decisions. Both are synthetic-only and use the existing contract
schema.

**Human approval is pending for both contracts.** They are not approved
expectations, qualification cases, or evidence of product behavior. Do not
close contract ticket #62 until a human reviews each contract and records
approval for its exact SHA-256 through the protected approval process
described in `oracle/README.md`.

The local validation results in these contracts are not official TED
acceptance, legal compliance, or evidence of publication in a public
procurement register. The complete Estonian field matrix and legal status of
platform publication remain unresolved. No live register, identity, signing,
Azure, or X-Road service is exercised.

## Human escalation contracts

**Status: DRAFT — awaiting human approval.** These visible, synthetic-only contracts cover ticket [#64](https://github.com/JoranBergfeld/procurement-automation/issues/64), based on the parent specification [#57](https://github.com/JoranBergfeld/procurement-automation/issues/57) and escalation/event decisions [#15](https://github.com/JoranBergfeld/procurement-automation/issues/15) and [#16](https://github.com/JoranBergfeld/procurement-automation/issues/16).

| Contract | Scope |
|---|---|
| `ESC-001.json` | Role-scoped blocking queue; authorised, attributable proceed decision before blocked work resumes. |
| `ESC-002.json` | Reject unauthorised decisions and mandatory-guardrail waivers; return the affected step while unrelated safe work continues. |

Each contract is intended for both scripted and model-driven synthetic-user journeys through the officer portal, with evidence independently observed through the named read-only portal or audit surface. Supplier checks use a separately scoped synthetic identity. Evidence names are semantic observations for adapters to map from those surfaces, not assertions about a product implementation or private event schema. Adapters and product code are not included.

The `event_*_present` checks require the read-only audit observation to confirm the common event envelope and relevant escalation provenance in [#15](https://github.com/JoranBergfeld/procurement-automation/issues/15); they do not prescribe a physical event format. All identities, procedures, escalation details and canaries are fictional. No live system, external integration, Azure environment, or deployment is used.

These are drafts, not approvals or qualification results. No human approver or approval hash has been recorded. The exact contract files requiring separate human approval are:

- `oracle/contracts/ESC-001.json`
- `oracle/contracts/ESC-002.json`

Approval must follow the process in [the oracle custody documentation](../README.md). Two visible contracts do not meet the foundation's five-distinct-case minimum for qualifying a scenario group; do not present these drafts or a schema check as qualification.

## Outcome and guardrail reporting contracts

**Status: DRAFT — awaiting human approval.** `outcome-001.json` and
`outcome-002.json` are the contracts for issue [#70](https://github.com/JoranBergfeld/procurement-automation/issues/70),
authored from specification [#57](https://github.com/JoranBergfeld/procurement-automation/issues/57)
and the linked KPI, event-model, qualification, and synthetic-journey decisions.
Both are synthetic-only and use the schema and custody constraints from issue
[#58](https://github.com/JoranBergfeld/procurement-automation/issues/58).

The same contract expectations apply to scripted and model-driven synthetic
officer journeys through the officer portal. Outcomes are independently
verified through the read-only KPI view or audit export. The fixtures include
five outcome cases and five serious-risk guardrail cases, but the contracts
remain drafts: the case counts do not constitute an approved scenario list, a
qualification suite, or evidence of product behavior. No feature code,
product adapters, live services, or Azure resources are included or exercised.

No human approver or approval hash has been recorded. A human maintainer must
review and approve each exact contract hash through the protected process in
[`oracle/README.md`](../README.md) before either contract is run or issue #70
is closed. Current draft hashes from `oracle.contract_hash` are:

- `outcome-001.json`: `940dfabe5e12ac20db921a2b8b595767513585980c3f58d2aa4ef7ab78bcadca`
- `outcome-002.json`: `b8cbc6a30b5c0665badff7ac62b8489c219fa7839e6b82fa60bb2685f8ba3314`

## Organisation access scenario drafts

These contracts were authored from [#57](https://github.com/JoranBergfeld/procurement-automation/issues/57),
[#60](https://github.com/JoranBergfeld/procurement-automation/issues/60), and the
identity and runtime-security decisions in [#32](https://github.com/JoranBergfeld/procurement-automation/issues/32)
and [#33](https://github.com/JoranBergfeld/procurement-automation/issues/33).

**Status: draft; awaiting human approval.** Neither contract has an approval
record. Do not run these scenarios until a human reviews each contract and
records its exact SHA-256 and approver through the protected approval process
described in `oracle/README.md`. This status is not approval, and these
contracts do not establish legal identity, representation authority, or
production readiness.

- `ACCESS-001.json` — scoped supplier-agent assignment and organisation/case
  isolation.
- `ACCESS-002.json` — assignment authority, separation, and immediate
  revocation.

The contracts use fictional actors and synthetic fixtures only. Their actor
surfaces are limited to the approved portals and the supplier interface through
the project-owned X-Road stub/gateway. Use each contract unchanged for scripted
and model-driven synthetic journeys; checks use separately scoped read-only
surfaces.
