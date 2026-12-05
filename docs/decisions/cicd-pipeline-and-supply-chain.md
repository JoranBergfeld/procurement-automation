# CI/CD pipeline identity, access control, and supply-chain security

Decision record for [CI/CD pipeline identity, access control, and supply-chain security](https://github.com/JoranBergfeld/procurement-automation/issues/37). It records design decisions only; nothing here has been implemented or verified.

Builds on [Agent qualification: scenario coverage and numerical reliability criteria](https://github.com/JoranBergfeld/procurement-automation/issues/27) (advisory results, product-owner decisions, administrator overrides), [Runtime security controls against hostile supplier agents and Citadel gateway mapping](https://github.com/JoranBergfeld/procurement-automation/issues/33) (deployment is an SDLC step, not a procurement approval), [Azure deployment envelope: regions, inference deployment and residency evidence](https://github.com/JoranBergfeld/procurement-automation/issues/24) (Premium container registry) and [SQL Ledger schema evolution and migration under geo-replication](https://github.com/JoranBergfeld/procurement-automation/issues/38).

## Platform

- GitHub Actions under the current personal GitHub account. EU data residency is consciously not used now; a later migration to an EU-resident GitHub Enterprise Cloud account is assumed.
- GitHub Packages holds only the supplier SDK packages (distribution details per [Open supplier SDK: distribution, versioning, and conformance](https://github.com/JoranBergfeld/procurement-automation/issues/35)).
- Pipelines and runners never read procurement content, in any environment. Qualification evaluations and synthetic-user tests use synthetic data only.
- Everything that changes system behaviour lives in this repository and ships through the pipeline: code, prompts, policies, model-deployment selection, infrastructure code and database migrations. No manual portal changes in production; an emergency change requires a system administrator with a recorded reason and is reconciled into code afterwards.

## Profiles: solo now, target later

| Control | Solo-development profile (now) | Target profile |
|---|---|---|
| Merge review | No required human review; automatic Copilot code review (advisory) | At least one reviewer other than the author; code owners for pipeline definitions, policies, prompts and infrastructure; security owner for pipeline changes |
| Production approval | Self-approval with a recorded reason | Approver other than the initiator; if qualification flagged the release, the agent's product owner or a system administrator override with a reason linked to the results |
| Pipeline evidence | GitHub retention of 30 days; no export | Per-release evidence bundle (approvals, overrides, qualification results, attestations, SBOMs, scans) exported to immutable storage, retained per the records schedule |
| Runners | GitHub-hosted only | Private-networked runners |
| Registry network | Public endpoint restricted to the pipeline identity | Private-only registry |
| Test expectations | Separately authored in another agent context and approved by the maintainer; not independent assurance | Authored and approved by someone other than the implementer; independent assurance approves qualification settings with the product owner per #27 |

Switch to the target profile when a second maintainer joins or before any real procurement data is processed, whichever comes first. Administrator bypass is logged in both profiles.

## Merge checks

- Blocking: CodeQL code scanning, dependency review, secret-scanning push protection.
- Advisory: Copilot code review (requested automatically through a ruleset), Dependabot updates.

## Identity

- OIDC federation to Azure; no stored cloud secrets.
- One managed identity per environment, trusted only from `repo:JoranBergfeld/procurement-automation:environment:<env>`.
- A separate per-environment migration identity with schema-change rights only; runtime identities have no DDL rights.
- Third-party actions pinned to full commit SHAs.

## Registry and supply chain

- A single Premium Azure Container Registry: no admin user, no anonymous pull, push only by the pipeline identity through Entra ID. Container Apps pull over the private endpoint.
- Every image and package gets a GitHub artifact attestation for build provenance and an SPDX SBOM attestation, built by a reusable workflow, aiming for SLSA Build Level 3.
- Attestations are verified before deployment; deployment is by digest only, never by tag. Defender for Containers scans the registry.
- A critical vulnerability with an available fix blocks deployment unless a system administrator overrides with a recorded reason. Other findings are advisory.
- Rationale for one registry rather than GitHub Packages plus a mirror: NIST SP 800-190, NIST SSDF and SLSA require access control, integrity, provenance and immutable references, not a particular number of registries. These controls come from the pipeline and registry access control (KISS/YAGNI).

## Database migrations

Migrations ship inside the system image, using the migration framework that fits the chosen language (Flyway, EF Core, Alembic or similar). The pipeline starts a one-off Container Apps job inside the VNet as the migration identity, applies additive changes on the primary only and waits for geo-replication before continuing, per the SQL Ledger schema evolution decision. No migrations at application startup.

## Repository structure

```
docs/                          # decisions, adr, assumptions, case study (repo-wide)
GLOSSARY.md
.github/                       # workflows, rulesets, CODEOWNERS, Copilot review config, dependabot
procurement-system/
  azure.yaml
  infrastructure/              # IaC (language per "Environments, IaC under azd, and promotion path")
  src/<domain>/                # code only, organised by business domain
  policies/                    # executable statutory rules and negotiation envelopes, shared by all domains
  database/migrations/
  seed/                        # non-policy reference data (synthetic only)
  tests/
    unit/<domain>/
    integration/
    end-to-end/
    evaluations/<agent>/       # qualification scenarios and expected outcomes
    synthetic-users/
sdk/
  src/
  tests/                       # unit and conformance
  samples/
```

Provisional domains: `tendering`, `supplier-interaction`, `offer-evaluation`, `negotiation`, `award`, `human-escalation`, `measurement`, `gateways`, `x-road`, `officer-workspace`. Boundaries may be refined by the web UI and policy-representation decisions; the principle (domain, not technical layer) is fixed. The policy file format follows [Executable policy representation for statutory rules and negotiation envelopes](https://github.com/JoranBergfeld/procurement-automation/issues/34).

## Workflow triggers

| Workflow | Trigger | Purpose |
|---|---|---|
| `system-pr.yml` | PR to `main`, paths `procurement-system/**` | Build, lint, unit and integration tests, infrastructure validation |
| `sdk-pr.yml` | PR to `main`, paths `sdk/**` | Build, unit and conformance tests |
| `codeql.yml` | PR, push to `main`, weekly | Code scanning (merge-blocking) |
| `dependency-review.yml` | PR | Block vulnerable new dependencies |
| `system-release.yml` | Push to `main`, paths `procurement-system/**`; manual | Build, attest, push by digest, migration job, deploy through environments with qualification evaluations; production approval |
| `sdk-release.yml` | Tag `sdk-v*` | Build, attest, publish to GitHub Packages |
| `evaluations.yml` | Manual; nightly | Rerun qualification against the qualification environment to detect provider-side model drift; results advisory, flagged to the product owner |
| `synthetic-users.yml` | After test deployment; nightly | Synthetic-user runs |

Changes only under `docs/` trigger nothing. Environment names and promotion order follow [Environments, IaC under azd, and promotion path](https://github.com/JoranBergfeld/procurement-automation/issues/36); rollback and in-flight runs follow [Release control for in-flight runs, rollback, and schema evolution](https://github.com/JoranBergfeld/procurement-automation/issues/43).
