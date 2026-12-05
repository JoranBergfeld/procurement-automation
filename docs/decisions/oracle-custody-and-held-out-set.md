# Oracle custody, the private held-out set and advisory qualification evaluation

Decision record for [#58](https://github.com/JoranBergfeld/procurement-automation/issues/58), the contract tickets [#60](https://github.com/JoranBergfeld/procurement-automation/issues/60) to [#81](https://github.com/JoranBergfeld/procurement-automation/issues/81), and [#89](https://github.com/JoranBergfeld/procurement-automation/issues/89). The issues remain canonical. Related assumptions: [held-out independence](../assumptions/held-out-independence.md).

## Status

Implemented for synthetic data on 2026-12-05. Decided by the coordinating agent session and this implementer session under the repository owner's delegation of that date. **Not reviewed by the owner; pending ratification or revocation.** The held-out workflow has not yet run on `main`.

## Context

All 64 scenario contracts and their exact-hash approval records were on `main`, but nothing enforced custody, every case was public, and the qualification report always answered inconclusive. The repository is public and has one maintainer, and the features, contracts and held-out cases are all written by AI sessions.

## Decisions

### 1. Custody profile: solo maintainer, stated plainly

The solo-development profile in [CI/CD pipeline identity, access control, and supply-chain security](cicd-pipeline-and-supply-chain.md) applies.

- Ruleset 28833513 ("main: pull requests and oracle custody") requires a pull request and the `mixed-changes` status check, and blocks force pushes and deletion. Zero approving reviews are required. Repository administrators can bypass only through a pull request.
- `mixed-changes` runs the base branch's `oracle/custody.py`. It fails when product paths change together with expectation or custody paths, and when any public contract lacks an approval record for its exact current hash.
- `.github/CODEOWNERS` names the maintainer for `oracle/`, the evaluation folders and the custody workflows. Code-owner approval is not required, because the only code owner also authors changes.
- Approval records are exact-hash assertions. They are not cryptographic signatures, and with one maintainer there is no independent second approver.

### 2. Held-out split

The public `HOLD-*` and `QUAL-*` contracts stay the visible definitions. The held-out set is a private set of concrete cases with the same intents and evidence selectors as visible contracts, and different inputs and expected values. It is never committed here. Set `held-out-v1` has seven cases in one group, `case-creation-and-requirements-approval`, next to its two visible cases. Every other group has visible cases only.

### 3. Private custody mechanism: a dedicated container registry

Cases and protected evidence are stored as OCI artifacts in registry `crprocheldoute8wtf0` in `rg-procurement-shared-synthetic` (Basic tier, no admin user, no anonymous pull, repository-permission mode so that Owner and Contributor carry no data access). Only the managed identity `id-procurement-assurance-held-out` has standing read and write access. It is federated to the GitHub environment `held-out`, which deploys from `main` only. No product runtime identity and no per-environment pipeline identity has a role on the registry.

Rejected alternatives:

- **Private blob container.** Tried first. The landing-zone policy `StorageAccount_PublicNetwork_Modify` (assignment `MCAPSGovDeployPolicies`, tenant-root management group, effect `modify`) forces `publicNetworkAccess` to `Disabled`, so GitHub-hosted runners cannot reach it. The account was deleted.
- **GitHub environment secret.** Cannot be read back, so the owner could not review the cases before ratifying them, and it gives no place to retain protected evidence.

### 4. Public reporting is group-level only

The public report carries counts and outcomes per scenario group, the release, the set hash and version, and the approver and basis. It carries no case identifiers, per-case outcomes or expected values. This is stricter than the coordinator's allowance of case identifiers and follows the approved HOLD-001 contracts. Per-case results and adapter output go to the private registry only.

### 5. Approval of the private set and of the qualification settings

The author of the cases (this session) does not approve them. The coordinating agent approved set hash `4c34127dfbc846e1e06c0302dafe263752f76d604561744b595ef5acb739f232` on a content-free summary without reading the cases, and approved the provisional #27 settings (95% correct handling per group, minimum five cases) for the synthetic first iteration. Both records name the coordinator as approver and state that no human reviewed them. The report prints the approver and basis beside every group outcome.

### 6. Held-out runner lives with the oracle

[#89](https://github.com/JoranBergfeld/procurement-automation/issues/89) says its implementer must not edit the oracle. The coordinator assigned the runner to the oracle side instead, because the runner holds the private cases and must not be changeable together with product code. The product side contributes only an adapter that never sees checks or expected values.

### 7. Qualification evaluation is advisory

`oracle.qualification` evaluates each group separately against the settings and reports every reason for a flag. It never reports "qualified". Results do not gate a release.

## Consequences

- A change to a contract without a new approval record now fails the required check.
- A pull request that changes only `oracle/` is still not blocked by anyone other than its author.
- The private set covers one group. The first protected result for that group is expected to be inconclusive: one of the seven cases found evidence unavailable in the authoring check and was deliberately not changed to fit the product.
- Product code from `main` runs in the same job that can read the private cases. A change merged to `main` could therefore disclose them; the pull-request requirement is the only control.
- The registry costs roughly EUR 5 a month.

## Open questions

- The owner has to ratify or revoke the set approval and the settings approval.
- Whether to move to the target profile: a second maintainer, required code-owner review by a non-author, and human-authored or human-reviewed held-out cases.
- Held-out cases for the remaining groups, once product adapters for them exist.
- A model-driven actor, a second judge for qualitative checks, and cost measurement.

## Sources

- Issues [#27](https://github.com/JoranBergfeld/procurement-automation/issues/27), [#57](https://github.com/JoranBergfeld/procurement-automation/issues/57) (testing comment), [#58](https://github.com/JoranBergfeld/procurement-automation/issues/58), [#76](https://github.com/JoranBergfeld/procurement-automation/issues/76), [#77](https://github.com/JoranBergfeld/procurement-automation/issues/77), [#89](https://github.com/JoranBergfeld/procurement-automation/issues/89).
- [oracle/README.md](../../oracle/README.md), `oracle/custody.py`, `oracle/heldout.py`, `oracle/qualification.py`, `.github/workflows/oracle-custody.yml`, `.github/workflows/held-out.yml`.
- Verified on 2026-12-05: the ruleset through the GitHub API; the registry's role assignments and a store-and-fetch round trip with the Azure CLI. Not verified: a run of the held-out workflow under the federated identity.
