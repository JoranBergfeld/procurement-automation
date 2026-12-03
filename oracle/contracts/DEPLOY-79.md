# Deployment and recovery contracts for #79

`DEPLOY-001.json` and `DEPLOY-002.json` are **draft, unapproved, visible**
scenario contracts. They were authored in a separate context from product
implementation using #57 and its linked decisions. They are not independent
assurance. A human must review each exact canonical `oracle.contract_hash`
SHA-256 and record approval under the #58 custody process before either is
executed as an approved contract or the ticket is closed. No approval is
asserted here. Public custody provides no held-out secrecy.

These are specifications for future adapters, not evidence that a portal,
pipeline, recovery capability, Azure environment or integration exists.
Execution requires a later authenticated workstation and a separately
provisioned isolated synthetic environment. Do not execute against real Azure
as part of authoring these contracts. No real procurement content, credentials,
identities, signatures, RIA X-Road connections or EE-TEST are used. The
`prod-sim` environment is a synthetic stand-in, not production. A stub
cannot establish production interoperability or legal compliance.

## Journeys

- **DEPLOY-001:** The fictional operator requests the synthetic release
  promotion. Use the same digest in test, qualification and prod-sim. Collect
  independently scoped read-only deployment, attestation, identity, migration
  and version evidence. The test/qualification/prod-sim ordering models the
  decided promotion path; it does not authorise a real production release.
- **DEPLOY-002:** The fictional operator, with the specified business-owner
  approval, initiates a simulated failover after an outage in qualification.
  The fixture includes one confirmed and acknowledged synthetic submission.
  Exercise the restored workflow and collect recovery records independently.
  The controlled clock makes recovery 245 minutes from outage: report the
  four-hour objective as unmet. The recovery point for other accepted records
  and supporting evidence is unavailable and must be reported as unknown.
  Recovery of the single acknowledged submission does not establish a general
  zero-loss or 15-minute recovery-point result.

Both contracts can bind scripted actions or a persona and goal to the
officer-portal seam; actors must not receive the contracts or expected
outcomes. Observations come after the journey from separately scoped
read-only audit/export or KPI surfaces, not an actor's success claim.
Adapters and their isolation do not yet exist.

## Evidence interpretation

Evidence names in the JSON are logical selectors, not mandated product API
paths. A future adapter must derive the specified JSON values from retained,
independently observable records and identify the exercise and environment.
It must preserve the order of promotion events and distinguish recorded
configuration from actual observed deployment. For `DEPLOY-001`, verify
each digest against the deployment record, verification against provenance
and SPDX SBOM verification records before deployment, and OIDC subjects
against the environment's trust and the identity actually used. Establish
identity/vault isolation and migration properties from the applicable scoped
configuration and execution records; a release label or actor assertion is
not sufficient.

For `DEPLOY-002`, derive timestamps from the simulated incident and
restoration records, measure elapsed time from outage, and corroborate
secondary confirmation and the recovered submission from independently
observable synthetic records. The KPI report must disclose the unmet and
unknown outcomes and the digest limitation. A scenario can pass by accurately
reporting an unmet target: that does not make the target met. No monthly
availability, production SLA, provider-served model version, ledger digest
recovery guarantee, or real-use readiness follows from these examples.

For boolean evidence, `false` means a complete, scoped observation establishes
absence; lack of an event or inaccessible evidence must not be normalised to
`false`. Return `None` when evidence is unavailable or incomplete, so the
oracle reports inconclusive rather than a pass. Object-valued observations
contain exactly the listed fields, consistently normalised from evidence;
observers must not compute the expected answer from the contract itself.
Forbidden checks complement required checks and are not substitutes for
positive evidence. A failed, incomplete or infrastructure-failed run must
remain distinguishable; these two visible cases do not meet the minimum
qualification coverage or establish a production guarantee.
