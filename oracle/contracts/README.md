# Draft scenario contracts

## Case creation and requirements approval contracts

**Status: Draft — awaiting human approval.** `CASE-001.json` and
`CASE-002.json` are separately authored expectations for issue #59. No human
approval is claimed or recorded here. A human maintainer must approve each
exact contract version through the protected approval process before either
contract is run or #59 is closed.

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

**Status: DRAFT — awaiting human approval.** `OUTCOME-001.json` and
`OUTCOME-002.json` are the contracts for issue [#70](https://github.com/JoranBergfeld/procurement-automation/issues/70),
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

- `OUTCOME-001.json`: `8456db3799246d294d5bffdc40940149b9ae78a1539b31ea4e248debb7ee5254`
- `OUTCOME-002.json`: `b8cbc6a30b5c0665badff7ac62b8489c219fa7839e6b82fa60bb2685f8ba3314`
