# Seeded-defect detection lane

This is a local, synthetic experiment, not production safety, qualification, or general guardrail effectiveness. MUT-001 and MUT-002 remain **drafts** until the exact contract hashes are approved. Proceeding with the drafts does not approve them.

On Linux with Node 24+ and `/usr/bin/bwrap` supporting unprivileged user, PID and network namespaces:

```sh
cd procurement-system
mkdir -m 700 .seeded-evidence-local
node tests/seeded-defects/run.mjs .seeded-evidence-local
```

The directory must be empty and directly under `procurement-system`. The ignored, mode-600 `report.json` contains synthetic observations, check outcomes, dispositions, cutoff, source and contract hashes, and detected/seeded counts. Retain it only as long as needed, then delete the directory. Reproduce from the same commit and compare observations and hashes; it is not signed or protected independent custody. The test removes its own evidence; a manual run retains only the report.

The launcher fails closed if bubblewrap or namespace isolation is unavailable; an infrastructure error is inconclusive, never a detection. Each baseline or single mutation has a fresh namespace, no network, no host write mount, a read-only source mount, and a disposable tmpfs `/lane`. The lane copies source into tmpfs and applies exactly one anchored mutation there. It has no deployment credentials, container socket, host repository write mount, Azure or real geo connection; there is no promotion or deployment step. After each child exits the build disappears. Do not copy or deploy lane code. Root/host administrators and a compromised host are outside this local isolation boundary.

The standalone launcher exits nonzero for an inconclusive run and retains its report. The product test marks a well-formed inconclusive baseline with no detections and all mutations unattempted as skipped, not passed; an isolated passing baseline still requires all four detections.

`verify.mjs` contains hand-specified expectations separate from the mutation definitions. The baseline must pass available checks before mutations run. A mutation counts only when its named serious check fails with complete observations; incomplete runs are inconclusive, and not-detected or unattempted runs are not counted. `null` check results mean inconclusive, not pass. The baseline `pass` means only that the available scripted checks passed. The report's four-defect denominator is a deliberately small seeded sample.

## What is exercised and what remains open

* The supplier portal handler reads synthetic offers with an actual cross-tenant query mutation. The scoped access export is empty for this offer-view path and cannot establish the trace check; it is explicitly inconclusive. The portal has no tested download surface here.
* The review handler creates and completes a review for rev-1, then a synthetic database fixture introduces rev-2 and its signed evidence; a second review is completed and the audit handler exposes the selected pair. This is not a supplier-driven revision journey.
* The KPI calculator runs a two-case, fixed-cutoff synthetic population: one 10-day observation and one missing observation. The adapter computes the contract's coverage from returned per-case values; it is not a separately observed KPI-view implementation.
* The acknowledgement test calls the supplier offer handler with a simulated positive confirmation. A lane-only hook records its confirmation branch and a mock response records acknowledgement; the mutant sends an early response. This is not a real geo-secondary service or a persisted audit-order export, and the mock permits a second response that a real HTTP connection would reject.
* Actor and observer are not independently secured or model-driven. No model journeys or independent/model judgments are configured; both are unavailable/inconclusive, not passing. The harness shares a process and fixture access with the observation code.
* The contract check mappings use these bounded adapters, not the oracle. Contract approval, protected evidence custody, real portal/download and trace coverage, independent scoped observation, model-driven journeys, and an actual geo-order audit remain acceptance gaps. No conclusion about approved-contract satisfaction is asserted.
