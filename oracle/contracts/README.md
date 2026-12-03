# Human escalation contracts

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
