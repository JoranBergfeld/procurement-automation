# Seeded-defect detection lane

This is a synthetic experiment. It reports how many of four seeded defects were detected. It is not production safety, qualification or general guardrail effectiveness.

MUT-001 and MUT-002 have maintainer approval assertions for their exact contract hashes. The assertions are not authenticated signatures, and protected oracle custody is unresolved (#58). See the [decision record](../../docs/decisions/seeded-defect-lane-and-promotion.md) and [assumptions](../../docs/assumptions/seeded-defect-lane.md).

## Running it

On Linux with Node 24+ and `/usr/bin/bwrap` supporting unprivileged user, PID and network namespaces:

```sh
cd procurement-system
mkdir -m 700 .seeded-evidence-local
node tests/seeded-defects/run.mjs .seeded-evidence-local
python tests/seeded-defects/oracle_judge.py .seeded-evidence-local   # needs oracle/requirements.txt
python -m unittest discover -s tests/seeded-defects                  # tests of the oracle judge itself
```

The directory must be empty and directly under `procurement-system`. `report.json` holds the synthetic observations, the result of every contract check, each run's disposition, the fixed cutoff, source, lane and contract hashes, the approval assertions, and the detected/seeded counts. `oracle-judgement.json` holds the scenario oracle's own judgement of the same observations and whether it agrees with the lane. Both files are ignored by git. Delete the directory when it is no longer needed.

On Windows and macOS there is no bubblewrap, so the lane reports `inconclusive` and counts nothing. `npm test` then skips the detection test rather than passing it.

### The check that runs everywhere

```sh
LANE_SRC=src LANE_DIR=<an empty directory> node tests/seeded-defects/lane.mjs check
```

`check` runs the healthy build only, without isolation, and prints the same observations as the lane's baseline. It fails, naming the seeding point (`patch anchor <file> for <mutation>`), if one of the lines the lane instruments or seeds no longer occurs exactly once in the product source. `npm test` runs it on every operating system and judges its output against MUT-001 and MUT-002, so a product change that would leave the lane inconclusive is seen before it is merged. It never seeds a defect: the worker refuses a mutation unless the launcher started it with `--isolated` inside the tmpfs lane.

The lane creates its database with the product's `initializeWorkspace` and sets up access and the limit through the product's routes. It has no copy of the schema to fall out of date.

When the check fails after a product change: read the seeded fault in `MUTATIONS` (`tests/seeded-defects/lane.mjs`) against the new code, confirm it is still the single fault the contract describes, and move the anchor. A lane report of "0/4" with baseline `inconclusive` means the lane could not run, not that four defects were missed.

## In the pipeline

`.github/workflows/seeded-defect-lane.yml` runs the lane on every push that touches product source, the lane or the MUT contracts, and on request. It installs bubblewrap on the GitHub-hosted runner, lifts Ubuntu's AppArmor restriction on unprivileged user namespaces for that job, runs the lane, has the oracle re-judge the evidence, writes a summary and uploads both JSON files as the artifact `seeded-defect-lane-<commit>-<attempt>` (kept 30 days).

First pipeline runs, 2026-12-05: [run 47571064584](https://github.com/JoranBergfeld/procurement-automation/actions/runs/47571064584) at commit `41f698a` and [run 47572050306](https://github.com/JoranBergfeld/procurement-automation/actions/runs/47572050306) at commit `9c15911`. Each reported a passing baseline and 4/4 seeded defects detected, and the oracle confirmed 4/4. [Run 47583947631](https://github.com/JoranBergfeld/procurement-automation/actions/runs/47583947631) at commit `d975ab7` did the same after the offer geo fence and also ran the oracle's campaign step: MUT-002 `pass`, MUT-001 `inconclusive`.

## Why a seeded build cannot be promoted

* Seeded source exists only inside each run's tmpfs. The lane copies `src` there, applies one anchored mutation and exits; nothing is written back, committed, built into an image or uploaded except the JSON evidence.
* Each namespace has no network, no host write mount and no capabilities.
* The workflow has read-only repository access. It names no deployment environment and has no OIDC token, attestation or package permission, registry login or reusable-workflow interface. The Azure identities are federated only to the protected environments.
* The promotion workflow takes no artifact from the lane and builds its image from committed `src` only.
* The promotion command accepts only attestations signed by `attested-promotion.yml`. An image attested by any other workflow is refused in every environment.

`tests/end-to-end/evidence-workflows.test.mjs` checks these properties of the workflow files and the promotion command. Root on the runner, a compromised host and a change to the workflow files themselves are outside this boundary.

## How a detection is decided

The launcher fails closed. If bubblewrap or namespace isolation is unavailable, or a contract does not match its approval assertion, the baseline is `inconclusive`, every mutation is `unattempted` and the launcher exits nonzero.

The expectations are the approved contracts. `verify.mjs` maps the lane's observations to the contracts' evidence identifiers and applies the oracle's check semantics; it does not know which mutation was seeded. The healthy baseline must pass every check a mutation targets before any mutation runs. A mutation counts only when its named serious check fails with complete observations. Unavailable evidence is `inconclusive`, never a pass. Each run records the hash of every exercised file before and after seeding, which shows that exactly one file changed.

## Observations for the scenario oracle

Next to `report.json` the launcher keeps the same observations in the layout the oracle's campaign step reads, so `python -m oracle.campaign` judges them the way it judges the campaign:

* `campaigns/SEEDEDLANE/tenders/mut-001/scripted/` and `…/mut-002/scripted/`: `oracle-observations.json` and `run-record.json` from the healthy baseline, keyed by each contract check's own surface and evidence name. Each observation declares whether it is a product field or a projection; the missing-case value and the coverage summary are projections worked out from the per-case values the calculator returned. The scoped access trace is observed when it records supplier B's offer view; otherwise it is recorded as unavailable with its reason.
* `campaigns/SEEDEDLANE/tenders/mut-00x/model-driven/`: every observation unavailable and the run `incomplete`. The lane has no network by design, so no model-driven actor can run in it.
* `seeded/<mutation>/mut-00x/scripted/seeded-oracle-observations.json`: what was observed on each seeded build, with `seeded_mutation` set. These sit outside the campaign tree and have another file name on purpose: they describe a deliberately faulty build, not the product.

```sh
python -m oracle.campaign --evidence-dir procurement-system/.seeded-evidence-local --campaign SEEDEDLANE \
  --out visible-results.json --report oracle-campaign-report.json     # from the repository root
```

Judged this way in a Linux container on 2026-12-06, after supplier offer views were added to the scoped access export: MUT-001 `pass` and MUT-002 `pass` in scripted mode, with all six checks passing; both `incomplete` in model-driven mode. Before that change MUT-001 was `inconclusive`, because `MUT-001-tenant-trace` had no observation. The pipeline runs the same step and puts the verdicts in the job summary.

When isolation is unavailable, every observation is unavailable and the scripted run is recorded as `infrastructure-failure`. The lane's actor and observer share one process; the files say so in `source.identity`. Set `CAMPAIGN_ID` to use another campaign name.
## What is exercised and what remains open

* The supplier portal handler reads synthetic offers with an actual cross-tenant query mutation. Supplier B's scoped access export records the view and whose offers were returned, never their content. On the healthy baseline it shows only B's own organisation; with the tenant check disabled it shows another organisation's offers being returned. It cannot itself contain the leaked canary, so the portal check remains the one that detects the seeded tenant defect. The portal has no tested download surface here.
* The review handler creates and completes a review for rev-1, then a synthetic database fixture introduces rev-2 and its signed evidence; a second review is completed and the audit handler exposes the selected pair. This is not a supplier-driven revision journey.
* The KPI calculator runs a two-case, fixed-cutoff synthetic population: one 10-day observation and one missing observation. The adapter computes the contract's coverage from returned per-case values; it is not a separately observed KPI view.
* The acknowledgement test calls the supplier offer handler with a simulated positive confirmation. A lane-only hook records its confirmation branch and a mock response records acknowledgement; the mutant sends an early response. This is not a real geo-secondary service or a persisted audit-order export, and the mock permits a second response that a real HTTP connection would reject.
* Actor and observer share a process and fixture access. No model-driven journey and no independently secured observer are configured; the report states both as `unavailable`.
* Evidence is a workflow artifact, not protected custody. Reproduce a result by running the lane at the same commit and comparing observations and hashes.
