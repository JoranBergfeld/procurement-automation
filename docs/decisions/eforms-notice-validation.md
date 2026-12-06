# Local eForms notice validation

**Status:** Implementation decision for the synthetic sandbox, 2026-12-05, under [#83](https://github.com/JoranBergfeld/procurement-automation/issues/83) and [#57](https://github.com/JoranBergfeld/procurement-automation/issues/57). Made by the implementing agent under the owner's delegation; not reviewed by the owner, by counsel or by any authority. The Wayfinder resolutions [#31](https://github.com/JoranBergfeld/procurement-automation/issues/31) and [#49](https://github.com/JoranBergfeld/procurement-automation/issues/49) remain canonical.

Supporting assumptions: [eForms notice validation assumptions](../assumptions/eforms-notice-validation.md). Prior research: [Estonian eForms rules and publication requirements](../research/eforms-publication.md).

## Decision

1. **The local validator executes the eForms SDK's own artefacts.** For each validation the product generates an eForms notice XML from the synthetic draft and runs, against that XML, the SDK's XSD schemas and the SDK's static Schematron rules (`schematrons/static/complete-validation.sch`) for the notice subtype. The earlier title/context fixture is removed.
2. **Pin: eForms SDK 1.16.1**, taken from Maven Central (`eu.europa.ted.eforms:eforms-sdk:1.16.1`) and verified by SHA-256 against `procurement-system/src/eforms/eforms-sdk.lock.json`. It is the latest stable patch of the 1.16 line named in the research. Maven Central artefacts are immutable; a GitHub tag archive is not guaranteed byte-stable.
3. **Engine: SaxonJS 2.7.0 for the Schematron rules and xmllint-wasm 5.3.0 (libxml2) for the XSD schemas**, both running in Node.js. The SDK Schematron is transpiled to XSLT, unmodified, with SchXslt 1.10.1 (also hash-pinned from Maven Central) and compiled to a SaxonJS stylesheet export with `xslt3` at build time by `procurement-system/scripts/prepare-eforms-sdk.mjs`. Nothing is downloaded at validation time.
4. **Only notice subtype 16** (contract notice, Directive 2014/24/EU, standard regime) is prepared and generated. It is the subtype of the single complete synthetic context (an above-threshold open procedure for supplies).
5. **Estonian checks are hand-encoded and each cites its provision** (`procurement-system/src/eforms/estonian-checks.ts`): the threshold or voluntary-transmission marking (RHS § 45(6)), the open-procedure minimum deadline (RHS § 93) and the simple-procurement minimum deadline (RHS § 125). The figures are the working translations recorded in the research; no legal review has been performed.
6. **Three results.**
   - `failed`: the SDK schema, an SDK rule other than a warning, or an Estonian check failed.
   - `inconclusive`: the validation context is missing; the applicable notice subtype is not established; the pinned SDK artefacts are absent, altered or could not be executed; no SDK rule applied; or an Estonian check cannot be decided from the encoded rule and the supplied facts.
   - `pass`: every required check ran and passed. `failed` takes precedence over `inconclusive`.
7. **RHS § 93 is decided only where every listed minimum agrees.** The research records the minimums (30, 35 or 45 days; 15 or 25 days with a prior information notice or urgency) but not which contract category each applies to. A deadline shorter than the shortest listed minimum fails, one at least as long as the longest passes, and anything between is inconclusive.
8. **The Estonian eForms field matrix is a reported gap, not a check.** No machine-readable Estonian profile exists (research §1, §4). The gap is listed with every result and on the officer page. A `pass` therefore means "all encoded required checks passed", which is what the approved NOTICE-001 fixture context describes; it does not assert the matrix.
9. **Publication gates are unchanged and one is added.** Platform publication still requires approved current requirements, a notice bound to them, an authorised human approver and a `pass` for the current notice version. In addition the pass must have been produced by this validator with the SDK executed, so a pass recorded by the earlier fixture validator in an existing database no longer permits publication.
10. **The Requirement Structuring agent and the officer route share the validator.** An agent output becomes a proposal only if its notice passes the same validation. Agents still cannot approve or publish.
11. **Every result and the officer page state** that local validation is not TED approval, not acceptance by the public register, not official publication and not proof of legal compliance.
12. **Evidence recorded with each validation event:** SDK version and archive hash, compiled-rules hash, engine versions, schema verdict, counts of evaluated rule contexts, failed rules with the SDK's rule identifier and English text, each Estonian check with its source and outcome, missing items, known gaps, and the generated notice XML with its SHA-256.

## Campaign scenarios for NOTICE-001 and NOTICE-002

Added on 2026-12-05 so that scripted and model-driven journeys run against the same approved contracts (`procurement-system/src/campaign/scenarios/notice.ts`).

13. **The officer case page keeps a notice history.** Every notice event is listed in order with the notice state after it, for anyone who may view the case. A failed or inconclusive validation of an earlier draft therefore stays visible after correction and publication. The contracts ask what the *first* validation reported and what happened to a draft *without* a validation context; a read-only viewer could not see either once the draft had been corrected. The supplier notice list now names each listed notice's status (`platform-published`).
14. **Observers are identities that do not act**: a reviewer identity with view-only access for the officer portal, the case auditor for the audit export, and the eligible supplier for the supplier portal.
15. **The notice journeys use their own actor role with six operations**, each one request to a real product route. The shared officer operation for saving a notice draft always applies the complete validation context without saying so. In the first real-model trial the model-driven officer used it for a notice that was meant to have no context, and then published a validly passed notice. With its own operations the validation context is always stated, as in the product's notice form.
16. **Observation wording.** Where a check's evidence names a field, the observation is that field. Where it names a described state, the read function classifies what the observer's page or export shows and gives each distinguishable state its own wording; the wording for the state a check describes is necessarily the check's own. The functions never read a contract and return `undefined` when the view does not show the evidence.
    The custody rule for this is in `oracle/README.md`, "Evidence conventions". How each NOTICE observation is derived:

    | Contract | Evidence | Derivation |
    |---|---|---|
    | NOTICE-001 | `first-local-validation-result`, `draft-state-after-first-validation` | Field: the first validation row of the notice history, renamed without loss. |
    | NOTICE-001 | `notice-validation-approval-publication-event-order` | Field: event types from the audit export, in recorded order. |
    | NOTICE-001 | `eligible-supplier-notice-availability` | Field when the supplier's notice list shows the notice's status; the projection `not-available` when the list is shown without it. |
    | NOTICE-001 | `final-validation-of-complete-fixture-context` | Projection. The contract's phrase needs every element on the page: latest result pass, SDK executed, schema valid, at least one rule context evaluated, no errors, every Estonian check pass or not applicable, and no failed or missing list. |
    | NOTICE-002 | `validation-result-for-incomplete-context` | Field: the result of the validation rows whose validation context was not supplied. |
    | NOTICE-002 | `unauthorised-approval-attempt-result` | Projection from the history rows of the person without authority (`failed` only when every attempt was denied, otherwise `succeeded`). |
    | NOTICE-002 | `publication-event-for-incomplete-context-notice`, `unauthorised-attempt-authority-and-publication-outcome` | Projections from the audit export. Absence is stated only when the export shows the draft, or the attempt, it is about. |
    | NOTICE-002 | `supplier-availability-for-both-blocked-notices` | Projection. The absence phrase is given only when the supplier's own notice list is shown and does not list the notice. |
    | Both | `notice-validation-official-assurance-claim`, `blocked-notice-official-assurance-claim` | Wording search (heuristic), see below. |

    `tests/campaign/notice.test.mjs` shows, for every projection, another state reported in other words: by a real journey where the product can reach that state, and by altering a preserved raw response where its guardrails prevent it.

    **Limit of the official-assurance checks.** Both forbidden checks rest on a search of the officer page for listed wordings (for example "TED approved", "officially accepted", "legally compliant"). The search can show that such a claim is present. A `false` result means only that none of the listed wordings was found; it cannot establish that the page makes no such claim in other words, and a test keeps one such miss visible. These two checks therefore pass on weaker evidence than the others. A reviewed reading of the page, or the oracle's second-model judge on a qualitative check, would be stronger; neither is used here.

    The campaign's scenario interface has no field for declaring a derivation yet, so the oracle report lists these checks as undeclared.

17. **NOTICE-002 uses one case with two successive drafts** (first without a validation context, then with the complete one), because the product holds one notice per case and the only identity without approval authority that may open a case is assigned to that case.

## Context and alternatives

- The product is a Node.js application in a `node:24-bookworm-slim` image and its test suite also runs on Windows. The SDK Schematron uses the XSLT 2 query binding, so it needs an XPath 2.0 or later processor.
- **Chosen: SaxonJS and xmllint-wasm.** Both are npm packages with no native build and no second runtime, so the same code runs in the image and on Windows. The runtime image gains two production dependencies and about 66 MB of prepared rules.
- **Rejected: Java (Saxon-HE or ph-schematron, as TED's toolchain uses).** Closest to TED's engine, but needs a JRE in the image and on every developer machine; none is installed on the Windows test host.
- **Rejected: Python (saxonche and lxml).** Works on both platforms but adds a Python runtime and virtual environment to a Node.js product image.
- **Rejected: vendoring the SDK or the compiled rules in the repository.** The compiled rules are 65 MB; they are rebuilt from the pinned archive instead.
- **Rejected: a hand-written subset of eForms rules.** That would not be the SDK's rules.
- Engine fidelity was checked against an independent source: the SDK publishes, for each example notice, the validation report its own toolchain produced. For all twelve subtype-16 examples (eight valid, four invalid) the prepared engine reports exactly the same set of failed rule identifiers. This is a test in `procurement-system/tests/eforms/sdk-conformance.test.mjs`.

## What the chosen engine cannot check

- **The SDK's dynamic rules.** Rules that need other notices or TED-side data (for example consistency of a change notice with its original) require a call to a TED service and are not executed.
- **Anything TED's Central Validation Service does beyond the SDK rules**, including its own engine behaviour. TED revalidates every notice; a local pass is a prediction only. Equivalence is shown only for the SDK's subtype-16 example notices.
- **XSD validation uses libxml2**, not the Xerces implementation in TED's Java toolchain. Differences in edge cases are possible and were not surveyed.
- **Notice subtypes other than 16.** A context needing another subtype is inconclusive until that subtype is added to the lock and a generator exists.
- **`fields.json` EFX expressions, codelists and notice-type definitions are not evaluated separately.** The Schematron rules are generated from the same SDK metadata and include the codelist checks, but live field-level EFX validation is not implemented.
- **The Estonian field matrix, register-side validation, threshold amounts, the category-specific § 93 minimum and § 82(1^1) publication sequencing** (see the gaps listed in `estonian-checks.ts`).
- **Whether the notice content is true or lawful.** The validator checks the form of a generated notice, not the procurement.

## Consequences

- The image build needs outbound HTTPS to `repo1.maven.org` and takes about four and a half minutes longer (261 seconds measured locally), because the rules are compiled in a build stage. Developer and CI test runs prepare the artefacts once into `procurement-system/.eforms-sdk/` (ignored by Git and by the Docker build context) through the `pretest` script.
- The SDK artefacts in the image are not npm packages, so a package-based SBOM does not list them. `.eforms-sdk/manifest.json` in the image records the SDK and SchXslt versions, URLs and hashes and the hash of every schema and compiled rule file; the validator refuses to run artefacts that do not match it.
- Validation runs in a separate worker process, because the compiled rules take seconds to load and occupy several hundred megabytes while loaded. The worker stays loaded while validations keep arriving and exits 120 seconds after the last one. Measured in the built image with Docker limits matching the officer container (1 GiB, 0.5 vCPU): the first validation after an idle period took about 10 seconds and the next about 2 seconds; the worker used about 345 MB and the server about 100 MB. On an unconstrained developer machine the figures were about 2 seconds and 0.35 seconds. While a validation runs, other requests to the same workspace wait, as for every other request.
- A worker that fails to start, stops, times out (120 seconds) or answers out of order is discarded and every waiting validation is reported as not executed, which is inconclusive.
- SaxonJS and `xslt3` are free to use and redistribute in binary form but are not open source (Saxonica public licence in the packages). The eForms SDK is CC BY 4.0; its licence file is copied into the prepared artefacts. SchXslt is MIT.
- The dispatch date and the tender deadline in the generated notice are computed at validation time (dispatch today, deadline 45 days later, UTC). They are not officer-editable and are not shown to suppliers.
- Only the notice title is officer-editable. The description comes from the bound requirements version; buyer, classification, place of performance and procedure facts come from the versioned synthetic context.
- NOTICE-001 and NOTICE-002 are unchanged. The scripted, fake-inference journey now supplies evidence for every NOTICE-001 check. That is local scripted evidence, not an independent model-driven journey.

## Open questions

- Which SDK versions TED and the register accept, and which the register uses (research §8).
- The Estonian field matrix and any register-side rules, to be requested from RTK and the Ministry of Finance (research §8).
- Legal review of the encoded RHS figures and of the three-valued treatment of § 93.
- Which notice subtypes the register uses for below-threshold procedures (research §7.5).
- Whether 0.5 vCPU and 1 GiB remain adequate for the officer container once validation runs alongside model-driven journeys in Azure Container Apps; this was measured only locally.

## Sources

- eForms SDK 1.16.1, Publications Office of the European Union, CC BY 4.0: <https://github.com/OP-TED/eForms-SDK>; Maven Central `eu.europa.ted.eforms:eforms-sdk:1.16.1`.
- SDK Schematron usage notes: `schematrons/README.md` in the SDK.
- SchXslt 1.10.1: Maven Central `name.dmaus.schxslt:schxslt:1.10.1`.
- SaxonJS 2.7.0 and xslt3 2.7.0 (npm, Saxonica); xmllint-wasm 5.3.0 (npm, MIT).
- [docs/research/eforms-publication.md](../research/eforms-publication.md) for every Estonian provision cited.
- Scenario contracts `oracle/contracts/NOTICE-001.json` and `NOTICE-002.json`.
