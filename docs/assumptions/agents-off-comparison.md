# Agents-off comparison assumptions

These conditional assumptions support the partial
[agents-off decision](../decisions/agents-off-comparison.md); none establishes
an approved or comparable real-world cohort.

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

**Status:** Unverified; pending owner and legal review.

**Assumption:** A non-randomised allocation could yield comparable cases if a
separately specified matching process and measurement coverage are adequate.

**Evidence:** [#13](https://github.com/JoranBergfeld/procurement-automation/issues/13)
selects matching as a fallback if randomisation is not lawful or feasible.
**Inference:** a future matching design may control enough confounding; the
current manual assignment is not such a design. The lawfulness and
feasibility of randomisation remain undecided.

**Impact if false:** Descriptive arm differences cannot be attributed to agent
use and should not be used as evidence of programme benefit.

**Validation:** Product owner and qualified legal and measurement reviewers;
reviewer identities unknown. Trigger: before assigning real pilot cases or
making comparative claims.
