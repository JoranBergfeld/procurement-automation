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

### 8. Set `held-out-v2` (added 2026-12-06)

`held-out-v2` carries the seven v1 cases unchanged and adds thirteen: six for system and case limits, four for human escalation and three for organisation access. Set hash `4713744e0640b9de630d33790f64b9dd4563832825039644049ea70c5a2e7f23`, approved by the coordinating agent on a content-free summary, as v1 was. The new cases are variants of public campaign scenarios: other step arguments, run by a product-side bridge under the local simulation and observed through the public scenario's own read-only observers. They add private checks that values and texts existing only in the private journey do not reach suppliers.

In the authoring check twelve of the thirteen passed and one was inconclusive for an unavailable observation; it was not changed. The first protected run of v1 on `main` (run 47576728358) reported six of seven correct and one inconclusive, as predicted.

The registry tag `current`, which the workflow reads, was moved from v1 to v2 on 2026-12-06, after the variant bridge and the approval record were on `main` (eb519b5). The tag was checked against the approved set hash before and after the move. The two temporary role assignments the authoring session held on the registry were then deleted; the registry answers that session with HTTP 401, and the assurance identity is again the only principal with data access. No protected run of v2 had happened when this was written.

## Consequences

- A change to a contract without a new approval record now fails the required check.
- A pull request that changes only `oracle/` is still not blocked by anyone other than its author.
- The private set covers four groups. Two of them are expected to report inconclusive, each because one case finds an observation unavailable; those cases were deliberately not changed to fit the product.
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
