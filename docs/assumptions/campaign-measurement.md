# Campaign measurement

These assumptions underpin the reports computed from a synthetic tender campaign export ([#100](https://github.com/JoranBergfeld/procurement-automation/issues/100), [#103](https://github.com/JoranBergfeld/procurement-automation/issues/103), [#104](https://github.com/JoranBergfeld/procurement-automation/issues/104), [#14](https://github.com/JoranBergfeld/procurement-automation/issues/14)). The supporting decision is [Campaign measurement and reporting](../decisions/campaign-measurement-and-reporting.md).

## Assumptions

### Case creation stands for initiation

**Status:** Planning assumption for the synthetic system; not valid for real procurement.

Full-flow time starts at the creation of the need case in the workspace.

**Evidence:** The workspace records `cases.created_at`. **Inference:** nothing earlier is recorded, so the emergence of the need is not observed.

**Impact if false:** Full-flow durations understate the real interval from need to signature.

**Validation:** Define the initiation event with a buyer before any non-synthetic measurement. Owner unknown; trigger: first real buyer onboarding.

### The officer's simulated award signature is the last required signature

**Status:** Planning assumption for the synthetic system.

The product has no contract signature or supplier countersignature. The simulated award signature is legally invalid by design and is the only signature recorded.

**Impact if false:** Durations end too early. Real time to signature includes standstill, contract preparation and countersignature.

**Validation:** Model the contract signature before reporting durations as procurement lead times. Owner unknown.

### A submission attempt or a declared effort report marks a started response

**Status:** Planning assumption.

A supplier that prepared a response without reaching the workspace is not observed, so the started-response denominator can be too small. A supplier whose only trace is an effort report is placed in the population at that report's recording time; no duration is derived from it.

**Impact if false:** Supplier-effort coverage is overstated.

**Validation:** Compare with supplier-side records if lawful access exists. Owner unknown. See [KPI measurement evidence](kpi-measurement-evidence.md).

### Declared effort is a synthetic assertion

**Status:** Verified as synthetic; not a measurement.

Effort hours are posted by the campaign's synthetic officers and suppliers, mostly as `stubbed-estimate`. They exercise the measurement path. They do not measure human work.

**Impact if false:** Not applicable. Treating them as measured effort would misstate productivity.

**Validation:** Replace with reports from real officers and suppliers in a controlled implementation with real users. Owner unknown.

### Remaining campaign-declared labels are accurate for the scenario

**Status:** Unverified; declared by the campaign.

Publication applicability, run status and fixture joins come from the manifest; unit type can fall back to it. The external-baseline adapter still accepts declared agent assistance, while the campaign agent-arm comparison uses recorded assignments. Later synthetic product records supply workflow, buyer context, competitiveness and response-specific SME status when available; missing fields remain unknown, not manifest defaults. See the [product measurement decision](../decisions/product-measurement-context.md).

**Evidence:** The manifest names the remaining inputs; the reporting adapter does not independently verify their business meaning. **Inference:** They correctly describe each synthetic run.

**Impact if false:** Figures are grouped under the wrong unit or a denominator is wrong.

**Validation:** The campaign session checks its manifest against its scenario definitions. Owner: campaign session; trigger: each export.

### A run composes fixed fixture stages

**Status:** Verified from the campaign design; a limitation, not a measurement of one tender.

Each run uses a need case, an offer tender and the seeded review tender. The award stage evaluates seeded offers, not the offers submitted in the same run.

**Impact if false:** Not applicable. End-to-end durations describe a composed synthetic run.

**Validation:** Re-run once the product carries one tender through every stage. Owner unknown.

### Contract journeys use the nearest product identities

**Status:** Planning assumption; not confirmed by the contract owners.

Three readings were needed to run the reporting contracts' journeys:

- In KPI-002 the acting supplier owns one response, to KPI002-OPEN-A. The contract says the supplier reports effort "for its own started response" and does not name it. The other responses' effort is planted.
- In OUTCOME-001 and OUTCOME-002 the contract's officer is played by the programme owner, because the outcomes report admits only the programme owner and the assurance owner.
- The contract's independent observer is the assurance owner for every contract.

**Impact if false:** The journeys exercise a different actor or response than the contract author intended. The observed values would not change for the outcome and business-case contracts, whose data is planted.

**Validation:** The contract owners confirm the actor mapping. Owner unknown; trigger: the next contract revision.

### Cost Management actuals lag and cover Azure consumption only

**Status:** Verified limitation.

Cost Management data can trail usage by about a day. The figure covers the resource groups whose names contain `procurement`, including Container Apps managed groups. It excludes labour, licences, the Fabric trial capacity and anything billed outside those groups. A resource group with no cost rows is absent from the result.

**Impact if false:** Controlled-phase cost is understated.

**Evidence:** The figure recorded for the first deployed campaign (USD 5.89) was read about twelve minutes after the campaign export, and the figure recorded for the final campaign (USD 7.85) five minutes after its export, so neither holds its own campaign's consumption.

**Validation:** Re-run `npm run costs:azure` at least two days after the campaign ends. Owner: coordinator session.

### The campaign's declared run status and endings are taken as given

**Status:** Working assumption for campaign exports; unverified.

The manifest's `journeyStatus`, `plannedEnding` and `observedEnding` are the campaign runner's own account of each run. The reports show them as declared labels and use one of them: a run whose status is not `completed` has unknown competition, because it may have stopped before any supplier could respond. They are not derived from the workspace image.

**Evidence:** On the final deployed campaign the labels agree with the images on every run: the five runs declared `award-signed` hold a signed award, and no other run does. The one run declared `incomplete` holds an approved requirement proposal that was never applied and no later activity.

**Inference:** A run declared `completed` reached every stage its scenario plans. The reports do not check that.

**Impact if false:** A partial run labelled `completed` would have its missing bids read as zero bids, and a complete run labelled otherwise would lose its competition figure.

**Validation:** Compare the declared status with stage records in the run's own evidence. Owner unknown; trigger: the next campaign export.

## Sources

- [KPI framework](https://github.com/JoranBergfeld/procurement-automation/issues/8)
- [Measurement event model](https://github.com/JoranBergfeld/procurement-automation/issues/15)
- [Post-implementation validation](https://github.com/JoranBergfeld/procurement-automation/issues/14)
