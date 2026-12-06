# Agents-off comparison assumptions

These conditional assumptions support the partial
[agents-off decision](../decisions/agents-off-comparison.md); none establishes
an approved or comparable real-world cohort.

## Randomised assignment is lawful and feasible

**Status:** Assumed in lieu of legal review — not approval. Unverified.

**Assumptions:** Randomised assignment to the two agent modes is lawful in the
intended procurement context and operationally feasible for the intended
cases. These are working assumptions, not legal advice, a compliance finding
or authorisation for real procurements.

**Evidence:** [#13](https://github.com/JoranBergfeld/procurement-automation/issues/13)
prefers randomisation when lawful and feasible. The owner directed on
2026-12-06 that legal review should not block the work and that assumptions
should be recorded instead. **Inference:** proceeding with a synthetic
implementation under these assumptions is useful; neither lawfulness nor
real-world feasibility has been established.

**Impact if false:** Real-world randomisation could be unlawful or impractical
and its results could be unsuitable as a no-agent counterfactual. The
synthetic implementation does not establish permission for real use.

**Validation:** Owner and qualified legal/operational reviewers if evidence
becomes available; reviewer identities unknown. Trigger: new legal or
operational evidence, or a proposed real-world use. Legal review is not a
blocker for the current synthetic work.

## Case-scoped enforcement can support a synthetic comparison

**Status:** Conditional; pending owner ratification.

**Assumption:** Once every lifecycle stage uses the same authoritative case
assignment, blocking the registered agent runtime and gateway can prevent
platform-mediated agent actions in the synthetic agents-off arm.

**Evidence:** The current implementation checks the case identifier at the
shared government runtime and supplier authorization boundary. The current
campaign uses separate fixture identifiers. **Inference:** a verified common
binding could extend those checks across the full journey; this has not been
implemented or verified. External agent use and credential sharing are not
observable through these checks.

**Impact if false:** The agents-off arm may be contaminated and is not a
valid no-agent comparison.

**Validation:** Product owner and security/measurement owner, latter unknown;
trigger: after #146 integration and before using a full campaign as evidence.

## Manual assignment can be followed by credible matching

**Status:** Unverified; pending owner ratification.

**Assumption:** A non-randomised allocation could yield comparable cases if a
separately specified matching process and measurement coverage are adequate.

**Evidence:** [#13](https://github.com/JoranBergfeld/procurement-automation/issues/13)
selects matching as a fallback if randomisation is not lawful or feasible.
**Inference:** a future matching design may control enough confounding; the
current manual assignment is not such a design. Lawfulness and feasibility
of randomisation are assumed as stated above, not verified.

**Impact if false:** Descriptive arm differences cannot be attributed to agent
use and should not be used as evidence of programme benefit.

**Validation:** Product owner and measurement reviewers; reviewer identities
unknown. Trigger: before making comparative claims based on manual allocation.
