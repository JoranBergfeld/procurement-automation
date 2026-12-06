# Review-application register

**Status:** Synthetic implementation for [#151](https://github.com/JoranBergfeld/procurement-automation/issues/151), made under delegation and pending owner ratification. Not approval for real data or a legal determination.

## Context and decision

The earlier campaign reports could not distinguish no disputes from missing records. The workspace now accepts officer-entered review applications and explicit case-level challengeability and register-completeness declarations. Each application has a review reference, filing date, applicant role, contested decision, status and outcome; it can link to matching [#53](https://github.com/JoranBergfeld/procurement-automation/issues/53) evidence-delivery requests. Matching requires the same case, review reference and contested decision. An application can link multiple requests. It does not grant access to evidence delivery.

For the synthetic implementation, officer entry is an interim source, **not a decision that it is the authoritative external register**. No VAKO integration is implemented or assumed available. Before real use the owner and relevant authority must decide whether VAKO or another external source is authoritative, establish lawful access, identifiers, reconciliation, corrections, update frequency, failure handling and coverage, and approve any integration. Until then, a completeness declaration is a staff attestation, not proof of completeness.

The register stores the applicant's role, not their identity. The synthetic harness retains its `officer-case-001` assignment; on the Entra listener, a currently assigned officer may access entries for that case only. Suppliers and reporting readers cannot retrieve register entries; reporting outputs contain aggregates only. Review references and decision descriptions must contain only synthetic data. This partial case authorization does not establish a real-use boundary or settle lawful disclosure under [#42](https://github.com/JoranBergfeld/procurement-automation/issues/42).

Application revisions and coverage declarations are append-only events with actor and time. Changes invalidate a previous completeness declaration; an application also invalidates a prior non-challengeable classification. A case with an application cannot be declared non-challengeable. The event store shares the workspace database and is not independently tamper-evident. Corrections append a new version; no deletion interface is offered.

## Measurement and consequences

- Applications per 100 uses the number of applications divided by known challengeable cases, multiplied by 100. Upheld fraction uses upheld applications over all resolved applications, including `other` outcomes; pending applications are excluded. Both are suppressed when applicability or completeness is unknown. A zero denominator is not applicable.
- Coverage is the number of declared-complete challengeable cases over known challengeable cases; unknown applicability is shown separately. Observed application counts are not a complete total unless coverage permits it.
- Campaign reports use the campaign's declared need case in each distinct workspace image. Missing legacy tables or declarations produce unknown, not zero. Historical `asOf` uses recorded revisions. Fixture review-tender aliases are not assumed to be the same case.
- The operational outcome report summarizes the currently selected and authorized cases with register activity or coverage declarations, not every workspace case; it labels this limited population. Its other outcomes use selected workspace records. The separate contract-only fixture views remain for existing oracle scenarios and are not an operational register.
- As with #53, persistence uses the synthetic SQLite/checkpoint model, not the real-use system of record in [#153](https://github.com/JoranBergfeld/procurement-automation/issues/153). The synthetic officer page and form API require real-use accessibility, language and usability review.

## Open validation

Owner ratification; complete case-scoped authorization and isolation; legal and records review; source authority and integration; coverage and challengeability rules; the `other` outcome treatment; and production-grade persistence, concurrency, integrity and end-to-end operation remain open. No external source, independent audit, real data or deployed operation has been verified.

## Sources

- [#151](https://github.com/JoranBergfeld/procurement-automation/issues/151), [#163](https://github.com/JoranBergfeld/procurement-automation/issues/163)
- [#42 transparency decision](https://github.com/JoranBergfeld/procurement-automation/issues/42)
- [Evidence delivery decision](review-evidence-delivery.md), [assumptions](../assumptions/review-application-register.md)
- [Campaign measurement decision](campaign-measurement-and-reporting.md), [system-of-record decision](system-of-record-real-use.md)
