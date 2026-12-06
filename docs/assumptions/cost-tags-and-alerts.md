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

Sources: [#156](https://github.com/JoranBergfeld/procurement-automation/issues/156), [cost decision](../decisions/cost-tags-and-alerts.md), [Azure tag support](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/tag-support).
