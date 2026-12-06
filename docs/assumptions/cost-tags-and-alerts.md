# Cost tags and alerts assumptions

## Conditional: cost tags are sufficient inputs for allocation

- **Assumption:** Once approved values are applied to all relevant taggable resources and their cost records, #152 can use `cost-center`, `owner` and environment tags as inputs to allocation. This is not a claim that all charges carry those tags.
- **Evidence:** The templates propagate configurable values to many resources, using `procurement-synthetic` and public repository owner `JoranBergfeld` until ratified replacements are supplied. These interim labels are not an approved allocation method. Azure documents that tag support and inclusion in cost reports differ by resource type and that billing-scope tag inheritance may be needed. Existing resources and nested module resources have not been fully reconciled.
- **Impact if false:** Reported costs can omit or misallocate shared, untagged and late-arriving charges; do not treat reports as complete.
- **Validation owner:** workload and billing owners.
- **Trigger:** after the first approved deployment and reconciliation, compare a complete billing period's cost records against resource inventory and billing-scope inheritance configuration.

## Conditional: native anomaly email is acceptable as an interim signal

- **Assumption:** The owner may accept a subscription-wide email anomaly notification while action-group routing is unresolved. The issue asks for action-group delivery; no acceptance or substitution is implied.
- **Evidence:** Microsoft documents subscription-scoped anomaly alerts and email notification; the template's what-if succeeded under the operator's identity only.
- **Impact if false:** An approved integration or another supported design is needed; anomaly delivery acceptance remains unmet.
- **Validation owner:** workload and subscription owners.
- **Trigger:** before any subscription deployment; review scope, destination, consent and operational routing.

## Unverified: resource-group cost data is enough for the daily alerts

- **Assumption:** Cost Management Reader on the environment resource group is sufficient for the resource-group query API, and that group's actual cost is a useful daily alert signal.
- **Evidence:** Inference from Microsoft's role and query documentation; no live query has run under the collector identity. The existing `scripts/azure-cost-actuals.mjs` notes that Container Apps managed (`ME_*`) resource groups also incur cost; a resource-group query omits them, along with shared, model and Fabric charges.
- **Impact if false:** The collector fails (the `cost-collection` alert fires) or the threshold understates spend.
- **Validation owner:** workload owner. **Trigger:** first approved promotion with `PROCUREMENT_COST_ALERTS_MODE=enabled`.

## Unverified: daily cost data arrives within two days

- **Assumption:** The day evaluated two days before each run has complete enough cost records, and the daily usage date appears as `yyyymmdd` or an ISO date. The collector accepts both.
- **Evidence:** General Cost Management latency guidance only; latency for this subscription is not measured. The `cost-anomaly` rule needs at least 7 baseline days in the currency.
- **Impact if false:** Late records understate the evaluated day, causing missed threshold alerts or false anomaly comparisons.
- **Validation owner:** workload owner. **Trigger:** compare collected values against Cost Management after two weeks enabled.

## Unverified: the scheduled collector job and log queries deploy and run under the landing zone

- **Assumption:** A Container Apps scheduled job in the existing environment can reach `management.azure.com` and Application Insights ingestion, and the deployed KQL is valid; rules deploy with query validation skipped because the signals do not yet exist.
- **Evidence:** The read-only what-if of test for [#211](https://github.com/JoranBergfeld/procurement-automation/pull/211) on 2026-12-06, with alerts enabled, reported creation of the job, identity, rules routed to the action group and role assignments. It does not validate execution, policy, KQL or RBAC conditions.
- **Impact if false:** Promotion fails or alerts never evaluate; the collection alert is the guard.
- **Validation owner:** workload owner. **Trigger:** first enabled promotion; run the job manually and check the rules with live data.

## Unverified: declaring the Failure Anomalies rule does not race its auto-creation

- **Assumption:** On a fresh environment, Application Insights may create its `Failure Anomalies - <component>` rule while the template writes the same rule. Both are idempotent writes to one name, so the template's write prevails. Our declaration adopts the existing rule.
- **Evidence:** The read-only what-if against test for [#219](https://github.com/JoranBergfeld/procurement-automation/pull/219) on 2026-12-06 resolved the rule to the existing `Failure Anomalies - ai-procurement-tst-zycb3j` ID. A fresh-environment deployment has not been tested.
- **Impact if false:** A first deployment could fail or keep the shared Smart Detection action group until the next promotion.
- **Validation owner:** workload owner. **Trigger:** next fresh environment, or the first promotion after merge; check the rule's tags and action group.

## Inference: empty subnet NSGs come from landing-zone automation

- **Assumption:** The untagged, empty `*-nsg-*` network security groups in the environment resource groups are created outside our templates, probably by landing-zone automation.
- **Evidence:** They are absent from our Bicep, have no subnet or rule attachments and record no creator in `systemData`. No matching subscription-scope policy assignment was found; management-group policy was not inspected.
- **Impact if false:** If our deployment produced them, they could be removed or tagged in the templates instead of by policy.
- **Validation owner:** platform owner. **Trigger:** owner decision on a tag-inheritance policy.

Sources: [#156](https://github.com/JoranBergfeld/procurement-automation/issues/156), [#192](https://github.com/JoranBergfeld/procurement-automation/issues/192), [cost decision](../decisions/cost-tags-and-alerts.md), [Azure tag support](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/tag-support), [Cost Management query API](https://learn.microsoft.com/en-us/rest/api/cost-management/query/usage).
