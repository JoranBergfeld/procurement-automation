# Programme cost assumptions

The [programme-cost decision](../decisions/programme-costs.md) describes the reporting convention. These conditional assumptions are not approvals or verified facts.

## Equal allocation is useful for the synthetic comparison

- **Status:** Conditional; pending owner ratification.
- **Assumption:** Dividing shared mode costs equally across cases created in the period provides a useful synthetic cost-per-procedure comparison across workflow groups.
- **Evidence:** The campaign supplies case creation times; later synthetic images may also contain product workflow records. It does not measure each case's share of shared labour, infrastructure or licences.
- **Inference:** Equal shares may approximate an acceptable comparison; no evidence establishes this for real procurement.
- **Impact if false:** Different workflow costs may be materially overstated or understated. A different, sourced allocation driver is needed.
- **Validation owner:** workload owner; **trigger:** review of the first complete, reconciled cohort before using the comparison for a decision.

## Supplied cost and inference evidence can cover a period

- **Status:** Conditional; unverified.
- **Assumption:** An authorized operator can obtain complete, appropriately scoped period costs, the relevant cases, effective rates and evidence for inference capture and overlap with Azure charges.
- **Evidence:** The workspace records some government-agent runs and reported usage; provider errors, retry attempts and checkpoint failures can leave gaps. Resource tags are not proof that billing records carry those tags; see [cost-tag assumptions](cost-tags-and-alerts.md). Synthetic actors and other Foundry callers are outside the workspace capture.
- **Inference:** Reconciliation against authorized billing and provider records could establish the missing coverage; this has not been demonstrated.
- **Impact if false:** The report must retain unknown costs and cannot establish measured per-case inference cost or complete programme cost.
- **Validation owner:** workload and billing owners; provider-usage evidence owner unknown. **Trigger:** after an authorized closed-period export and billing/usage reconciliation.

## Product workflow and campaign fixture joins describe the intended case

- **Status:** Conditional for synthetic campaigns; not a claim about real procurements.
- **Assumption:** Each declared need case and linked fixture tender belongs to the campaign unit and the need case's recorded workflow.
- **Evidence:** The manifest names the fixture relationships, and newer images may record the need case's workflow. The adapter does not independently validate the joins; legacy images without workflow records remain unknown.
- **Inference:** The declared fixture joins identify the intended synthetic run.
- **Impact if false:** Runs and costs can be assigned to the wrong workflow or case.
- **Validation owner:** campaign owner; **trigger:** each campaign export and any transition to an end-to-end product case.

Sources: [#152](https://github.com/JoranBergfeld/procurement-automation/issues/152), [#156](https://github.com/JoranBergfeld/procurement-automation/issues/156), [campaign measurement assumptions](campaign-measurement.md).
