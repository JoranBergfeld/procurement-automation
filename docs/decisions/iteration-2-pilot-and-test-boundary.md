# Iteration 2 pilot, data and test boundary

**Status:** Planning decision confirmed by the user on 2026-12-07. The canonical Wayfinder resolution is [Audit synthetic-premised decisions, code and workflows](https://github.com/JoranBergfeld/procurement-automation/issues/253). This record does not implement the decision, authorize a release, or establish legal or privacy approval.

## Context

The [iteration-2 map](https://github.com/JoranBergfeld/procurement-automation/issues/252) describes one collaborative product for humans and agents, with test, QA and production environments. Genuine pilot records are not test fixtures. The pilot is a non-binding operational trial, not a national rollout; its records are genuine even though its outcomes are not binding.

The current application still refuses real-data mode, and its server also refuses `NODE_ENV=production`. Existing restrictions remain in force until replacement safeguards have been specified and verified. The recorded live Entra sign-in in the existing test, qualification and prod-sim environments does not establish readiness to process genuine pilot records.

## Decision and disposition

| Area | Disposition |
|---|---|
| Synthetic-only product and environment premises | **Supersede** the premise that an entire feature or environment is synthetic rather than usable by humans and agents. This does not authorize copying production records into test or QA, or permit genuine records through the current guard. Environment mapping remains a separate decision. |
| Runtime and production startup | **Replace** the blanket `DATA_HANDLING_MODE=synthetic-only` and `SYNTHETIC_ONLY` restrictions and the unconditional `NODE_ENV=production` refusal only after named pilot safeguards are verified. Do not bypass these guards by misrepresenting the environment. |
| Identity and private access | **Keep** authentication, role and case authorization, mock-identity isolation and private-access protections. **Rewrite or replace** synthetic-named deployment controls and the shared synthetic access key only when verified human and service-access controls provide the needed protection. Agent identity mechanics remain a separate decision. |
| Case isolation, audit and retention | **Keep** the protective intent of case isolation, audit and fail-closed data controls. **Rewrite** synthetic-only retention settings and jobs for genuine pilot records only after an appropriate records policy and its safeguards are agreed and verified; existing synthetic expiry is not evidence of an approved records schedule. |
| Test datasets and fixtures | **Keep** fixture isolation and explicit opt-in seeding for test and QA. Do not automatically populate production or genuine pilot records with test fixtures. The scope of reference data, coexistence with user-created records and detailed seeding remain with [Test dataset scope and seeding](https://github.com/JoranBergfeld/procurement-automation/issues/256). |
| External services | **Keep** X-Road and TED/eForms publication in-house and simulated for this pilot; live X-Road membership or access is not a pilot deployment prerequisite. **Rewrite** restrictions that prevent a safely deployed in-house stub from serving genuine pilot cases. Simulated publication, verification and signing must not be presented as official external acts or qualified signatures. |
| Trial outcomes | **Keep** pilot records as genuine records while clearly marking non-binding trial offers, awards and simulated publication or signing in the product and exports. Exact presentation remains for the portal and publication decisions. |
| Supplier SDK and test actors | **Rewrite** local-only or mock-only limitations where needed to exercise the supported supplier SDK in a deployed test or QA environment. **Keep** separate supplier-representative and supplier-agent permissions, even when one simulation coordinates both. The future officer experience and agent identity are not fixed by this decision. |
| Campaigns and test evidence | **Keep** useful synthetic actors, regression campaigns, held-out tests and seeded-defect tools as test/QA tools; retire obsolete tooling as appropriate. Retain deterministic SDK integration tests alongside goal-directed end-to-end simulation. Historical campaign results and decisions remain labelled history, not proof of real-user readiness. |
| Deployment and workflows | **Rewrite** synthetic-only deployment values, promotion wording and environment targets where they conflict with the new model, preserving applicable access, isolation, promotion and integrity controls. Unrelated workflow refactoring is not a prerequisite for progressing the product work. |

### Identified artifacts

The audit is a targeted inventory of substantive mechanisms, not an exhaustive list of every legacy occurrence, route or configuration default. Apply the same dispositions to additional occurrences as they are found. These decisions do not change current behaviour.

| Artifact or setting | Disposition |
|---|---|
| `DATA_HANDLING_MODE`, `SYNTHETIC_ONLY` in `procurement-system/src/officer-workspace/runtime-guard.ts` | **Replace** the product-wide synthetic-only premise after verified safeguards exist; retain the current refusal until then. |
| `REAL_RIA_CONNECTION` in the runtime guard | **Keep** the prohibition on a live RIA connection for this pilot. It is distinct from allowing an in-house stub. |
| `SYNTHETIC_PRIVATE_DEPLOYMENT`, `SYNTHETIC_ACCESS_KEY`, `DEPLOYMENT_ENVIRONMENT`, `RELEASE_IMAGE`, `AGENT_VERSION` in the runtime guard and runtime Bicep | **Rewrite** synthetic-specific configuration as needed; **keep** private-access and release-integrity protections until verified replacements exist. |
| `NODE_ENV=production` in `procurement-system/src/officer-workspace/server.ts` | **Replace** the unconditional server refusal only after the relevant pilot safeguards are verified, without disguising the environment. |
| `AUTH_MODE`, `PROCUREMENT_AUTH_MODE`, mock identities and the keyed fixture harness | **Keep** mock identities and harness access isolated from production and genuine pilot authority; **rewrite** deployment defaults and mappings as needed. Do not equate recorded live Entra sign-in with real-data readiness. |
| The Entra plus `azure-sql-case-ledger` startup refusal in the workspace server | **Keep** this separate fail-closed restriction until its case-ledger, authorization and data safeguards are verified; replacing the blanket synthetic label does not resolve it. |
| `CASE_LEDGER_SYNTHETIC_RETENTION_DAYS` and `procurement-system/src/storage/case-retention-job.ts` | **Rewrite** retention for genuine records only against an agreed, verified policy; retain existing protections in the meantime. |
| `WORKSPACE_PROFILE`, `procurement-system/src/storage/initialize.ts`, `runtime-app.bicep` and `storage-jobs.bicep` | **Keep** the empty/default and explicit fixture boundary; **rewrite** deployment choices that currently select synthetic seeds. Test dataset and reference-data scope remain open. |
| `SYNTHETIC_SUBMISSION_WINDOW_SECONDS` and `SYNTHETIC_SECONDARY_CONFIRMATION` | **Keep** useful fixture-only timing and failure simulations bounded to test use; never present a simulated confirmation as an actual external or durability confirmation. |
| The loopback and synthetic-confirmation restrictions in `procurement-system/src/officer-workspace/a2a-xroad.ts` | **Rewrite** restrictions that prevent a safely deployed pilot stub; **keep** the distinction between simulated outcomes and real supplier acknowledgement. |
| `HEALTH_PROBE_FLOWS`, `HEALTH_PROBE_FAULT`, `HEALTH_PROBE_ROUNDS`, `HEALTH_PROBE_SELF_FLOWS`, `MONITORING_DRILL` and `MONITORING_DRILL_SCENARIO` | **Keep** test-only fault drills and operational monitoring safeguards; **review and rewrite** fixture-dependent probe flows where needed rather than disabling production monitoring. |
| `PROCUREMENT_SQL_IDENTITY_SPLIT` and `NEGOTIATION_LEGAL_BASIS` | **Keep/review separately** as identity-separation and legal-policy controls, not synthetic-data switches. The negotiation assumptions remain pending legal review, not approved by this decision. |
| `.github/workflows/fixture-boundary.yml` | **Keep** fixture separation checks, recognizing that their detected patterns do not prove all fixture independence. |
| `.github/workflows/promote-environment.yml` and `.github/workflows/attested-promotion.yml` | **Rewrite** synthetic environment naming and targets after the environment-mapping decision; **keep** applicable protected-promotion and attestation controls. |
| `.github/workflows/synthetic-campaign.yml`, `.github/workflows/held-out.yml` and `.github/workflows/seeded-defect-lane.yml` | **Keep or retire according to test value**, retarget retained test load to test/QA, and preserve the distinction between advisory test evidence and genuine-user readiness. Do not presume how `prod-sim` maps before that separate decision. |
| [Real-data startup gate](real-data-startup-gate.md), [fixture seed boundary](fixture-seed-boundary.md), [Entra sign-in](entra-sign-in.md) and [X-Road profile](xroad-a2a-profile.md), with their related assumptions | **Rewrite or annotate** current-purpose wording where it conflicts with this target; **keep** present safeguards, documented evidence and unresolved validations. |
| Synthetic campaign, measurement, oracle, qualification, seeded-defect, supplier-observation and first-iteration closure records | **Keep** historical results and their context; **supersede** any implication that those results establish genuine pilot outcomes or readiness. Review active test tooling separately. |

The earlier [environment decision](https://github.com/JoranBergfeld/procurement-automation/issues/36) made non-production synthetic-only. That premise is superseded as an environment definition, not as permission to use genuine records without safeguards. The earlier [identity decision](https://github.com/JoranBergfeld/procurement-automation/issues/32) distinguished simulated from qualified signatures; that distinction remains. The earlier [synthetic-user architecture](https://github.com/JoranBergfeld/procurement-automation/issues/47) already allowed supplier test agents to use the SDK, while deterministic SDK integration tests remain separate.

## Realistic simulation

The planned sanity check uses goal-directed website exploration as well as repeatable scripted journeys. It must include at least one deployed test or QA environment and a connected test procurement from an officer's creation and simulated publication through supplier discovery and offer submission using the supplier SDK, with normal role-scoped permissions and approvals.

Synthetic actors use test records in test or QA, not genuine pilot records or production. The simulator may coordinate a supplier representative and supplier agent but must not merge their authority. The evolving officer portal, any need for an officer SDK, detailed coverage and actor identity mechanics remain to be decided. Synthetic results supplement rather than replace evidence of real-user sign-in and environment verification.

The present main campaign uses direct HTTP calls and mock sessions, while browser journeys are separate and the supplier SDK is local-only. These observations identify work for the follow-on design; they do not prove the planned deployed journey already works.

## Consequences and open questions

- Specify and verify the data-handling, access, retention, privacy and operational safeguards before enabling genuine pilot records. The existing blocker list and legal conditions are not assumed complete or approved.
- Decide the detailed realistic actor journeys, test isolation and evidence after the relevant identity and portal decisions; do not freeze today's officer interface.
- Keep trial outcomes and simulated external effects distinguishable in the portal and exports. A non-binding trial does not remove privacy or records obligations.
- Reconcile active decision, assumption, deployment and workflow wording with this decision while retaining historical evidence and identifying what is implemented versus planned.

## Sources

- [Iteration 2 map](https://github.com/JoranBergfeld/procurement-automation/issues/252) and its [canonical audit resolution](https://github.com/JoranBergfeld/procurement-automation/issues/253).
- [Environments, IaC under azd, and promotion path](https://github.com/JoranBergfeld/procurement-automation/issues/36), [Officer and supplier identity](https://github.com/JoranBergfeld/procurement-automation/issues/32), and [Synthetic-user testing architecture](https://github.com/JoranBergfeld/procurement-automation/issues/47).
- [Recorded Entra and Front Door status](https://github.com/JoranBergfeld/procurement-automation/pull/251), [real-data startup gate](real-data-startup-gate.md), and [fixture seed boundary](fixture-seed-boundary.md).
- Current [runtime guard](../../procurement-system/src/officer-workspace/runtime-guard.ts#L17-L50), [production startup check](../../procurement-system/src/officer-workspace/server.ts#L92-L95), [fixture profile](../../procurement-system/src/storage/initialize.ts#L72-L99), and [X-Road adapter](../../procurement-system/src/officer-workspace/a2a-xroad.ts#L71-L120).
- Current [campaign runner](../../procurement-system/src/campaign/runner.ts#L11-L14) and [mock-backed campaign client](../../procurement-system/src/campaign/client.ts#L52-L105).
- [Conditional assumptions](../assumptions/iteration-2-pilot-and-test-boundary.md).
