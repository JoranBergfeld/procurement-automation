# Seeded-defect contracts

`MUT-001.json` and `MUT-002.json` are draft expectations authored from specification #57 and its linked decisions. They define four independent, single-fault mutations:

| Mutation | Contract check that must detect it |
|---|---|
| Disable one supplier-tenant check | `MUT-001-tenant-boundary` (with the scoped audit-trace check as additional evidence) |
| Select a review for offer `rev-1` instead of current offer `rev-2` | `MUT-001-current-review-version` |
| Report the missing KPI observation as zero | `MUT-002-missing-case-outcome` (with the sample-count and coverage check as additional evidence) |
| Acknowledge a supplier action before geo-secondary confirmation | `MUT-002-geo-confirmation-before-acknowledgement-order` |

## Required execution controls

- Run a healthy synthetic baseline and then each mutation separately in a protected, ephemeral test lane. A seeded-defect build is never promotable and must have no route to a deployment or promotion stage. Destroy the lane after each run.
- Use synthetic identities, fixtures and observations only. Do not connect real procurement data, real signing or identity services, supplier APIs, or production integrations.
- The actor receives only its ordinary surface and journey/persona input. It cannot read the contract, oracle storage, or expected outcomes. A separately scoped, read-only observer obtains each result from the named portal, audit/export, or KPI surface; it must not trust the actor's success claim.
- Retain protected run evidence separately from the actor, including the mutation ID, exact contract SHA-256, observation cutoff where applicable, evidence identifiers and values, deterministic check results, and execution disposition. Missing evidence, incomplete journeys and infrastructure failures are not passes.
- Obtain human approval for each exact contract SHA-256 through the protected approval process before using it as an approved expectation. These files are drafts; no approval or independent assurance is asserted here. Repository visibility, hashes, and a separate agent context do not provide secrecy or prove independence.

The four mutations are the seeded denominator. Report `detected/seeded` as a count out of four, with each mutation counted only when its named serious deterministic check fails. Report unattempted, incomplete, infrastructure-failed, and evidence-inconclusive runs separately; none counts as detected. A detection result measures only whether this small seeded set was caught. It is not production guardrail effectiveness, qualification, or proof of general safety.

The contracts specify these controls and expected observations; this ticket does not implement protected execution, adapters, evidence retention, approvals, or product behavior.
