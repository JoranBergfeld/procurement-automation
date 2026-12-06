# Personal-data release

**Status:** Conditional engineering assumptions, **not** facts, approvals,
legal advice or a DPIA outcome. They support the
[release-gate decision](../decisions/personal-data-release-gate.md) and
[draft assessment](../personal-data-handling-dpia.md). The owner directed
engineering to proceed on assumptions rather than wait for a legal or DPIA
review. This does not establish that processing is lawful or safe.

| Assumption and rationale | Evidence and implementation status | Impact if false |
|---|---|---|
| **Expected DPIA outcome — assumed in lieu of legal/DPIA review — not approval.** Once the missing safeguards are delivered, we expect the intended processing and its residual risks can be addressed with proportionate controls. | No completed DPIA, assessment of residual risk, lawful basis or legal classification establishes this. The draft identifies high-severity risks and the current application is synthetic-only. | The proposed purpose or architecture may need to change; the expectation does not authorize real processing. |
| **Minimisation — assumed in lieu of legal/DPIA review — not approval.** A security-access event needs an Entra object ID and role when known, time, bounded route and method, response status and a keyed pseudonym of the target; it does not need bodies, arbitrary query values, cookies or headers. | The opt-in audit path implements this for Entra workspace requests after the early guards. A keyed digest is still potentially personal data. Other application stores, console logs and provider services are not minimised by this control. | Security investigation may need different fields, or data may be excessive; revise the schema and data-flow design without introducing raw content into logs. |
| **Access auditing — assumed in lieu of legal/DPIA review — not approval.** Record allowed and denied workspace access before releasing the normal response; if audit recording fails, do not release that response. | Implemented and tested for the opt-in Entra workspace path, including anonymous redirects and role denials. Early Front Door, synthetic-key, route, cross-origin and sign-in refusals, the mock harness and direct store access are outside its coverage. A failed operation may leave an event without a status; the current local store does not guarantee atomicity between a business mutation and audit completion. | Undetected activity or ambiguous outcomes remain possible; comprehensive, independently protected auditing and transactional guarantees are still needed. |
| **Purpose limitation and access — assumed in lieu of legal/DPIA review — not approval.** These events are for security-access auditing, not procurement analytics, model training or workforce performance monitoring; only authorised security operators should access them. | A database constraint fixes the recorded purpose to `security-access-audit`, but the checkpoint store does not independently restrict or audit who reads the table and does not prevent other database-level uses. Case-scoped permissions are assigned to [#146](https://github.com/JoranBergfeld/procurement-automation/issues/146). | Misuse or unnecessary monitoring may occur; implement and validate separate access controls and an accountable purpose policy. |
| **Retention and hold — assumed in lieu of legal/DPIA review — not approval.** An initial configurable 180-day security-event period and expiry-based session cleanup are useful synthetic defaults, with a global hold preventing both cleanups. | Opt-in cleanup runs at startup, hourly and on audited requests; the event period can be set to 1–3,650 days and hold defaults off. The period is an engineering choice, not an approved legal schedule. SQL deletion covers only active audit events and expired sessions, not procurement records, ledger history, backups, replicas, logs or provider copies, nor verified physical erasure. [#202](https://github.com/JoranBergfeld/procurement-automation/issues/202) owns per-record retention and isolation. | Retention could be too long or too short, a hold could be missed, or copies could remain; determine and enforce class- and copy-specific schedules and holds. |
| **Monitoring boundaries — assumed in lieu of legal/DPIA review — not approval.** Operational telemetry, SRE investigations and model providers can eventually be configured to use only necessary information, with controlled access and appropriate retention. | Explicit telemetry is bounded, but Container Apps sends console logs to Log Analytics and the SRE Agent can query them; its model and threads can create further copies. Model location and provider handling remain unverified; [#160](https://github.com/JoranBergfeld/procurement-automation/issues/160) owns model deployment/residency. | Data could reach broader readers, providers or public issue content; validate the actual flows, restrict access and do not treat these assumptions as evidence of controls. |

**Validation owner:** Unknown; an accountable authority and its privacy,
security and records owners have not been identified.
**Trigger:** before considering real-data operation and whenever the purpose,
data flows, retention, access, providers or applicable obligations materially
change. Synthetic engineering can proceed while these assumptions remain open.

Sources: [#154](https://github.com/JoranBergfeld/procurement-automation/issues/154),
the [release-gate decision](../decisions/personal-data-release-gate.md),
[records assumptions](records-and-retention.md) and
[AI Act assumptions](ai-act-classification.md).
