# Personal-data release

**Status:** Conditional planning assumptions, not facts, approvals or legal
classification. Supports the [release-gate decision](../decisions/personal-data-release-gate.md)
and [draft DPIA](../personal-data-handling-dpia.md).

| Assumption | Evidence and uncertainty | Impact if false |
|---|---|---|
| The eventual authority will appoint a controller, DPO or other privacy reviewer, legal/records owner and release owner able to assess the actual intended use and data flows. | These roles and the authority are unknown. #154 requires an accountable owner's approval, but names no real-data controller. | No accountable assessment or release approval exists; keep the real-data path closed. |
| Explicit, deployment-bound and revocable approval evidence plus verified technical controls can form part of a future startup gate. | The current code supports no such evidence verification, and the legal and technical controls are unresolved. | A different gate or governance mechanism is required; do not enable real-data mode on the strength of configuration flags. |

**Validation owner:** Unknown; the repository owner must identify the
accountable authority and its privacy/security/records owners.
**Trigger:** before implementation of a real-data enablement gate and again
before real-user onboarding, and on material changes to data flows or law.

Sources: [#154](https://github.com/JoranBergfeld/procurement-automation/issues/154),
[#23](https://github.com/JoranBergfeld/procurement-automation/issues/23),
[records assumptions](records-and-retention.md) and
[AI Act assumptions](ai-act-classification.md).
