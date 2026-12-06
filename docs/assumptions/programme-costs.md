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
- **Evidence:** The workspace records each government-agent provider call and its reported usage. The officer workspace server journals each call before making it and reconciles the journal into the workspace, including after discarded operations and process stops. Interrupted calls without usage, retry attempts without usage, callers outside the officer workspace server and runs recorded before the [call ledger](../decisions/inference-call-ledger.md) still leave usage gaps. Resource tags are not proof that billing records carry those tags; see [cost-tag assumptions](cost-tags-and-alerts.md). Synthetic actors and other Foundry callers are outside the workspace capture.
- **Inference:** Reconciliation against authorized billing and provider records could establish the missing coverage; this has not been demonstrated.
- **Impact if false:** The report must retain unknown costs and cannot establish measured per-case inference cost or complete programme cost.
- **Validation owner:** workload and billing owners; provider-usage evidence owner unknown. **Trigger:** after an authorized closed-period export and billing/usage reconciliation.

## A recorded call belongs to the case that made it

- **Status:** Conditional; synthetic and test evidence only.
- **Assumption:** The case reference passed to the agent runtime is the case on whose behalf the provider was called, and a recovered call row describes a call that was actually sent.
- **Evidence:** The runtime writes the row from the run's own case reference after the provider returns or fails; tests cover answered, failed, post-inference exception, discarded and conflicting operations. No live call has been reconciled against provider usage.
- **Inference:** Attribution follows the handler's case context; a handler that calls the runtime with the wrong case would misattribute cost.
- **Impact if false:** Per-case inference estimates move to the wrong case or workflow.
- **Validation owner:** workload owner; **trigger:** first reconciliation of ledger rows against provider usage for a closed period.

## The call journal is reconciled safely and is available before agents run

- **Status:** Conditional; delegated, pending owner ratification. Test evidence and a local SQL Server 2022 run only.
- **Assumption:** Five conditions hold:
  - Every image-mode journaled call runs inside an awaited operation of the same workspace store, and every call is bound to the store its request was routed to.
  - No in-flight call, in another instance or in any independently opened tender or case partition, outlives the 15-minute reconciliation lease.
  - Migrations 4 and 6 run before an application revision that journals calls starts.
  - Losing cost attribution for calls whose case is shredded, or whose key expires, before reconciliation is acceptable, because retention takes precedence.
  - The runtime identity's schema-wide `SELECT`, `INSERT` and `UPDATE` grants on `procurement` cover the append-only journal table and erasing keys in `inference_call_key`. The owner reruns bootstrap after migration 6, so the retention role can erase expired keys and the runtime cannot move an expiry.
- **Evidence:**
  - The checkpoint and ledger stores serialise operations through one promise chain, and the agent runtime awaits the model call within the operation. Independent tender and case partition stores do not share that chain, so their reconcilers defer even same-process entries until the lease passes.
  - The agent's `3 × timeout + 40` second timer (220 seconds at the default) emits telemetry only; it does not cancel a hung token request or adapter, so it is not an enforced bound.
  - Migrations run in the attested promotion before the container revision changes.
  - The append-only table needs only `INSERT` and `SELECT`, and key erasure needs `UPDATE`. A local test confirms the runtime user can erase a key but cannot delete one or change its expiry. It also confirms the retention role erases due keys in batches and cannot read secrets or case references. This was exercised against SQL Server 2022 locally, not against the deployed database or identity.
- **Inference:** Same-instance image-store reconciliation cannot race an in-flight call. Age alone does not establish that a call in another instance or partition operation has stopped.
- **Impact if false:**
  - A handler that calls the runtime outside a store operation, or a run longer than the lease, could be reconciled as `interrupted` while still in flight. Its later record would then upgrade the row, but its usage could be counted only after it settles.
  - A missing migration or grant makes agent runs fail as `model-unavailable`.
- **Validation owner:** workload owner. **Trigger:** first gated promotion that applies migrations 4 and 6, and any change to agent timeouts or to how handlers invoke the runtime. Before enabling case-partition agent execution with real data, establish and test a cross-instance completion fence or an enforced execution bound.

## Product workflow and campaign fixture joins describe the intended case

- **Status:** Conditional for synthetic campaigns; not a claim about real procurements.
- **Assumption:** Each declared need case and linked fixture tender belongs to the campaign unit and the need case's recorded workflow.
- **Evidence:** The manifest names the fixture relationships, and newer images may record the need case's workflow. The adapter does not independently validate the joins; legacy images without workflow records remain unknown.
- **Inference:** The declared fixture joins identify the intended synthetic run.
- **Impact if false:** Runs and costs can be assigned to the wrong workflow or case.
- **Validation owner:** campaign owner; **trigger:** each campaign export and any transition to an end-to-end product case.

Sources: [#152](https://github.com/JoranBergfeld/procurement-automation/issues/152), [#156](https://github.com/JoranBergfeld/procurement-automation/issues/156), [campaign measurement assumptions](campaign-measurement.md).
