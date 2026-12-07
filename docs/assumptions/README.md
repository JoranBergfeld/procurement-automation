# Assumptions

This directory records material, non-obvious assumptions used across the repository. It is a public repository: keep records safe to publish and refer to confidential evidence only through a sanitized pointer to its authorized storage.

Each topic record distinguishes assumptions from verified evidence and settled decisions. Include:

- status (for example, planning assumption, conditional, validated, rejected, or retired)
- the assumption and why it matters
- supporting evidence, uncertainty, and source decision links
- impact if it is false
- validation owner and trigger, or `Unknown`

For Wayfinder work, the issue resolution is the canonical decision; these files are supporting records linked from the issue.

## Current records

- [Iteration 2 pilot, data and test boundary](iteration-2-pilot-and-test-boundary.md) - conditional readiness, record handling, simulation and actor-fidelity assumptions; validation remains open before use of genuine pilot records.
- [Fixture seed boundary](fixture-seed-boundary.md) - conditional profile selection, first-time migration, legacy award scope, synthetic source registers as campaign inputs, an authoritative membership index and server-stamped recording time; validate before migration or promotion.
- [Product measurement context and SME declarations](product-measurement-context.md) - conditional self-declaration, case mapping and register-source assumptions require validation.
- [Resource naming migration](resource-naming-migration.md) - conditional; fresh-name availability, adopted topology and shared Foundry endpoint derivation require owner validation before a new scope or cutover.
- [Review-application register](review-application-register.md) - conditional coverage, evidence matching, outcome denominator and campaign case-mapping assumptions.
- [Agents-off comparison](agents-off-comparison.md) - randomisation lawfulness and feasibility assumed without legal review; workflow links as an interim case binding, contamination controls and comparability remain unverified.
- [Regional health model](regional-health-model.md) - conditional thresholds, flow dependencies, probe thresholds, read-only flow probes, undeployed components and interim human routing require validation.
- [Programme cost instrumentation](programme-costs.md) - conditional; allocation fairness, inference capture and call attribution, call-journal reconciliation per routing store, key erasure and migration ordering, the partition reconciliation lease, billing tags and complete cohorts require validation.
- [Cost tags and alerts](cost-tags-and-alerts.md) - conditional and unverified; billing allocation, subscription-wide anomaly email, resource-group cost-query scope, cost latency and collector deployment need validation.
- [Personal-data release](personal-data-release.md) - conditional assumptions in lieu of legal/DPIA review, not approval; partial synthetic audit controls and real-data technical gaps.
- [Case-scoped authorization](case-scoped-authorization.md) - conditional organisation, supplier authority, case-qualified offer identifiers, partitioned auditing, creation receipts, supplier-membership snapshots, shared agent-governance records and pause checks, officer duties, reviewer exceptions and deprovisioning assumptions require validation.
- [Real-data startup](real-data-startup.md) - conditional completeness of the startup-gate blocker list; legal conditions assumed in lieu of legal review, not approval.
- [Entra sign-in](entra-sign-in.md)
- [CI and SQL identity separation](ci-sql-identity-separation.md) - conditional; cross-group placement, role sufficiency, the data-environment approval and the rollout flag's conditional deployment await live validation.
- [Application alert thresholds and monitoring prerequisites](application-alert-thresholds.md) - conditional; Sandbox Entra ingestion validated in all three environments; post-deployment heartbeat grace and drill representativeness added; thresholds and noise await owner acceptance.
- [Regional monitoring](regional-monitoring.md) - conditional; standby failover, shared routing and per-region costs await validation.
- [Front Door origin](front-door-origin.md)
- [AI Act classification and logging](ai-act-classification.md) - assumed in lieu of legal/operational review; conservative high-risk planning, not approval.
- [Agent autonomy and meaningful oversight](agent-autonomy.md) - assumed in lieu of legal/operational review; human approval alone has not established effective oversight.
- [Business case and counterfactual](business-case-and-counterfactual.md)
- [Public-data no-agent baseline](public-data-no-agent-baseline.md) - conditional matching bands, quarter, post-reform publication proxy and the agreed-review-method gate; comparability remains unverified.
- [Successor platform sequencing](successor-platform-sequencing.md) - conditional sequencing premises; real-use approval and benefits remain unverified.
- [Campaign measurement](campaign-measurement.md)
- [Observed-effort monitoring](observed-effort-monitoring.md) - capture defaults off; synthetic active time is a limited signal; lawful basis and privacy notice are assumed in lieu of DPO/legal review, not approved; the administrative workspace close is the assumed buyer case-close prompt point for signed-in people (synthetic personas keep the simulated-signature stand-in); retryable partitioned key requests are locally tested, while marker retention, SQL and historical copies remain conditional.
- [Fabric KPI reporting](fabric-kpi-reporting.md)
- [eForms notice validation](eforms-notice-validation.md)
- [Foundry inference](foundry-inference.md) - conditional data boundary, served model and separate deployment quota assumptions.
- [Model successor](model-successor.md) - conditional; gpt-5.4-mini determinism with reasoning off, campaign coverage, name-based parameter rules, list-price cost and retained rollback await owner validation.
- [Shared synthetic resource deployment](shared-resource-deployment.md) - conditional preview/retirement permissions, fresh-name/provider/quota availability, group-scoped bootstrap access and complete coherent Create predictions matching the explicit reviewed-value contract; all require owner validation before live promotion.
- [Buyer clarification disclosure](buyer-clarification-disclosure.md) - conditional; human review, case authority and recipient eligibility need validation before non-synthetic use.
- [KPI measurement evidence](kpi-measurement-evidence.md)
- [Officer-side contract scenarios](officer-side-contract-scenarios.md)
- [Negotiation policy](negotiation-policy.md) - legal interpretations assumed in lieu of legal review (not legal approval) that permit the live #142 rules, plus conditional assumptions on recorded context, periods, disclosure and legacy migration.
- [Offer geo-confirmation](offer-geo-confirmation.md)
- [Regional recovery exercise](regional-recovery-exercise.md)
- [Procedure bands and negotiation share](procedure-bands-and-negotiation-share.md)
- [Qualification report: protected oracle results](qualification-protected-results.md)
- [Procurement records and retention](records-and-retention.md) - conditional #202 synthetic expiry interpretation pending ratification; declared backup window and disabled long-term retention assumed; legacy plaintext journal entries assumed synthetic-only; real cases assumed to require partitions; journal case RLS implemented (#239) assuming the runtime binds the right case and every held case has a `cases` row; geo-secondary erasure confirmation assumes commit-ordered replication and observable read-only role; authority schedule, holds, key custody and backup erasure remain unapproved.
- [X-Road service scope and registration](xroad-service.md)
- [X-Road A2A transport](xroad-a2a-transport.md) - conditional Security Server, intermediary failure, hosting, supplier trust and evidence assumptions; local stand-in only, unsigned fixtures isolated.
- [Supplier X-Road eligibility](supplier-xroad-eligibility.md)
- [Synthetic tender campaign](synthetic-tender-campaign.md)
- [System of record: ledger tables](system-of-record-ledger.md) - snapshot isolation, migration grants, global sequencing and load-test limits for #153; live verification and the agreed-peak load test pending.
- [Review evidence delivery](review-evidence-delivery.md) - conditional deadlines, disclosure and assigned-reviewer release authority assumed in lieu of legal review, not approval.
- [Security maintenance](security-maintenance.md)
- [Container base image and npm registry](container-base-and-registry.md)
- [Supplier-side campaign observations](supplier-side-campaign-observations.md)
- [Held-out independence and custody](held-out-independence.md)
- [AI judge for qualitative checks](ai-judge-qualitative-checks.md)
- [Seeded-defect lane](seeded-defect-lane.md)
- [Bilingual workspace accessibility checks](bilingual-workspace-accessibility.md)
- [Transparency campaign evidence](transparency-campaign-evidence.md)
- [Review and award contract tenders](review-award-contract-tenders.md)
- [SRE Agent](sre-agent.md)
- [First-iteration delegation](first-iteration-delegation.md)
