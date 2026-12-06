# Seeded-defect lane and promotion signer

**Status:** Synthetic implementation decisions, 2026-12-05, taken under delegation for
[#102](https://github.com/JoranBergfeld/procurement-automation/issues/102) under
[#57](https://github.com/JoranBergfeld/procurement-automation/issues/57). The owner has not reviewed them.
The lane measures detection of four seeded defects. It is not production safety, qualification or general
guardrail effectiveness.

## Context

The approved MUT-001 and MUT-002 contracts require four single-fault builds to be run in a protected,
ephemeral lane with no route to deployment, and each to be detected by its named serious check. A local
lane already ran the four builds in throwaway bubblewrap namespaces, judged by expectations written next
to the lane. It had never run in the pipeline, and its report labelled the contracts as drafts.

## Decisions

1. **The approved contracts are the expectations.** The lane loads `oracle/contracts/MUT-001.json` and
   `MUT-002.json`, checks each against its approval assertion by the oracle's contract hash, and judges the
   contracts' own checks with the oracle's semantics. A contract without a matching assertion is not judged:
   the run is inconclusive and nothing is seeded. The hand-written expectations were removed.
2. **The scenario oracle re-judges the kept evidence.** `tests/seeded-defects/oracle_judge.py` runs
   `oracle.run_scripted` over the observations in `report.json`. A detection counts in the pipeline only
   when the lane and the oracle agree. This is deterministic verification; no model takes part.
3. **The lane runs in its own workflow with nothing to promote with.**
   `.github/workflows/seeded-defect-lane.yml` runs on a GitHub-hosted runner with read-only repository
   access. It has no deployment environment, no OIDC token, no attestation or package permission, no
   registry login and no reusable-workflow interface. The Azure identities are federated only to the
   protected environments, so this job cannot obtain one. Seeded source exists only in each run's tmpfs.
4. **Promotion accepts only its own signature.** The promotion command now passes
   `--signer-workflow JoranBergfeld/procurement-automation/.github/workflows/attested-promotion.yml` to both
   attestation verifications. Before this, any workflow in the repository that could attest an image would
   have been accepted. Checked against an existing promoted image: verification succeeds with the pinned
   signer and fails with another workflow named.
5. **Detection coverage is evidence, not a promotion gate.** The promotion workflow does not wait for the
   lane. Qualification results are advisory under
   [#27](https://github.com/JoranBergfeld/procurement-automation/issues/27), and a lane that cannot
   establish isolation must not block an unrelated healthy release.
6. **The lane runs on every push that touches product source, the lane or the MUT contracts.** This yields
   evidence per commit, including on branches before they are merged.
7. **The runner's namespace restriction is lifted for the job.** Ubuntu 24.04 blocks unprivileged user
   namespaces through AppArmor. The job sets `kernel.apparmor_restrict_unprivileged_userns=0` on its
   throwaway runner. If namespaces are still unavailable, the lane reports inconclusive and fails.
8. **The lane also keeps its observations in the layout the oracle's campaign step reads.** For MUT-001 and
   MUT-002 it writes `campaigns/SEEDEDLANE/tenders/<contract>/<mode>/oracle-observations.json` and
   `run-record.json` from the healthy baseline, keyed by the contract's own surface and evidence names and
   declaring each observation as a product field or a projection, so `python -m oracle.campaign` judges
   them next to the campaign's. Expected values are never written. Observations of the seeded builds are
   kept outside that tree under `seeded/<mutation>/…/seeded-oracle-observations.json`, with the mutation
   named, so a deliberately faulty build cannot be taken for the product. The pipeline runs the oracle step.9. **No model-driven journey runs in the lane.** The lane has no network by design, so no model can be
   reached from it. The model-driven files are written with every observation unavailable and the run
   marked incomplete, which the oracle reports as inconclusive. Opening the lane to a model endpoint was
   rejected: it would give a seeded build a network route.
10. **Supplier offer views are recorded in the scoped access export (coordinator decision, 2026-12-06).**
    Each time a supplier identity looks at a tender's offers, its organisation's access export records who
    looked, the tender, the time, the outcome and whose offers were returned. Offer content and amounts are
    never recorded. With that record the lane observes `MUT-001-tenant-trace`: the absence of the canary in
    supplier B's export is evidence only because the export shows the view took place. With the tenant
    check disabled, the same export shows another organisation's offers being returned.
## Consequences

- A release can be promoted while the lane is failing or inconclusive. The reader of a release must check
  the lane run for that commit.
- An image built or attested by any other workflow is refused at attestation verification in every
  environment. Renaming `attested-promotion.yml` requires changing `PROMOTION_SIGNER_WORKFLOW` with it.
- The promotion dry run printed nothing useful before: it stopped on a missing placeholder. It now prints
  the full plan.

## Open questions

- The `build`, `test`, `qualification` and `prod-sim` environments still allow two rollout branches besides
  `main`. A seeded branch could not use them without being one of those branches and passing the required
  review, but the allowed set should be narrowed to `main`.
- Reading an offer now writes an access event. The export grows with every view and has no retention rule yet.
- Actor and observer share one process in the lane. No model-driven journey and no independently protected
  observer exist. The acknowledgement order is observed through a lane-only hook, not a real geo-secondary
  service or a persisted audit export.
- Evidence is a 30-day workflow artifact, not protected custody.

## Sources

- [Seeded-defect contracts](../../oracle/contracts/seeded-defects.md)
- [Lane description and limits](../../procurement-system/docs/seeded-defect-lane.md)
- [CI/CD pipeline identity, access control, and supply-chain security](cicd-pipeline-and-supply-chain.md)
- [Assumptions](../assumptions/seeded-defect-lane.md)
