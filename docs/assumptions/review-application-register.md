# Review-application register

**Status:** Conditional synthetic assumptions for [#151](https://github.com/JoranBergfeld/procurement-automation/issues/151), pending owner ratification. These are not verified facts or legal determinations.

| Assumption | Evidence and uncertainty | Impact if false |
|---|---|---|
| An officer can reliably declare whether a case is challengeable and whether all applications have been captured. | Officer entry is an interim implementation decision, not an external completeness check. The authoritative source and its access are undecided. | The rate and upheld fraction can be biased despite a complete declaration. |
| A review reference together with case and contested decision identifies the same application and its evidence requests. | The #53 request records those fields; no external identifier or matching rule has been verified. | Entries may be duplicated, or requests may be linked incorrectly. Reconciliation and a qualified identifier are required. |
| All resolved outcomes, including `other`, belong in the upheld fraction's denominator. | An implementation convention for a synthetic measure; the issue does not specify the treatment. | The reported fraction differs from the intended KPI definition. |
| A campaign's declared need case is the appropriate case for dispute measurement. | Campaign workspaces currently combine separate fixture stages; equivalence is not established. | Applications attached to another stage are missed. Coverage must remain unknown until the mapping is established. |

**Validation owner:** Repository owner and relevant procurement/records authority; specific accountable owner unknown.

**Trigger:** Before real data or reliance on dispute KPIs; revisit when the external register source, case model or KPI definition is agreed.

**Source decision:** [Review-application register](../decisions/review-application-register.md). Evidence-delivery context: [#53 decision](../decisions/review-evidence-delivery.md).
