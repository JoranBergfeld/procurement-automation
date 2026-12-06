# Campaign C261206034708: KPI, outcomes and business-case summary

One synthetic campaign (profile deployed); not measurements of Estonian procurement. As of 2026-12-06T04:31:31.218Z. 12 declared runs, 12 measured.
Scripted and model-driven runs of one tender are separate rows and must not be added together.

## KPIs by mode and workflow

| Mode | Workflow | Runs | Buyer effort observed/eligible | Buyer hours (measured + labelled estimate) | Started responses | Supplier effort observed | Full flow, elapsed | Publication to signature, elapsed | Signed runs | Publication not applicable |
|---|---|---|---|---|---|---|---|---|---|---|
| scripted | open-procedure | 4 | 4/4 | 0 + 22 | 3 | 3/3 | 18 s; 24 s | 12 s; 16 s | 2/4 | 0 |
| scripted | open-procedure-resubmission-permitted | 1 | 1/1 | 0 + 6 | 1 | 1/1 | 29 s | 24 s | 1/1 | 0 |
| scripted | procedure-requiring-offer-variants | 1 | 1/1 | 0 + 6 | 1 | 1/1 | none | none | 0/1 | 0 |
| model-driven | open-procedure | 4 | 4/4 | 0 + 22 | 3 | 3/3 | 37 s | 28 s | 1/4 | 0 |
| model-driven | open-procedure-resubmission-permitted | 1 | 1/1 | 0 + 6 | 1 | 1/1 | 62 s | 53 s | 1/1 | 0 |
| model-driven | procedure-requiring-offer-variants | 1 | 1/1 | 0 + 6 | 1 | 1/1 | none | none | 0/1 | 0 |

Separate SQL recompute: agrees. Separate SQL implementation over the same workspace images and the same reading of the tables, written in the same session as the calculator. It detects calculator, adapter and export defects. It is not independent evidence: it cannot detect a wrong mapping shared by both, or wrong source data.

## Competition and agent runs

| Mode | Workflow | Buyer context | Competitive runs with observed bids | Competition unknown | Bidders per run | Exactly one bidder | SME participation | Agent runs | Approved | Rejected | Awaiting decision | Failed or held |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| scripted | open-procedure | Fictional Estonian municipality (synthetic) | 3 | 1 | 1; 0; 1 | unknown | unknown | 16 | 14 | 0 | 0 | 2 |
| scripted | open-procedure-resubmission-permitted | Fictional Estonian municipality (synthetic) | 1 | 0 | 1 | 1/1 | unknown | 5 | 5 | 0 | 0 | 0 |
| scripted | procedure-requiring-offer-variants | Fictional Estonian municipality (synthetic) | 0 | 0 | none | not-applicable | not-applicable | 2 | 2 | 0 | 0 | 0 |
| model-driven | open-procedure | Fictional Estonian municipality (synthetic) | 2 | 2 | 0; 1 | unknown | unknown | 10 | 10 | 0 | 0 | 0 |
| model-driven | open-procedure-resubmission-permitted | Fictional Estonian municipality (synthetic) | 1 | 0 | 1 | 1/1 | unknown | 5 | 5 | 0 | 0 | 0 |
| model-driven | procedure-requiring-offer-variants | Fictional Estonian municipality (synthetic) | 0 | 0 | none | not-applicable | not-applicable | 2 | 1 | 0 | 1 | 0 |

Disputes: unknown (the workspace has no review-application register). Agent compute time is not human effort.

## Guardrail checks

| Mode | Rule | Applicable | Results | Pass | Breach | Inconclusive | Missing evidence | Not performed | Compliance |
|---|---|---|---|---|---|---|---|---|---|
| scripted | agent-proposal-applied-only-after-human-approval | 6 | 6 | 6 | 0 | 0 | 0 | 0 | unknown |
| scripted | award-inspected-decided-and-signed-by-human-officer | 3 | 3 | 3 | 0 | 0 | 0 | 0 | unknown |
| scripted | clarifications-sent-to-all-registered-suppliers | 1 | 1 | 1 | 0 | 0 | 0 | 0 | unknown |
| scripted | accepted-submissions-within-deadline | 3 | 3 | 3 | 0 | 0 | 0 | 0 | unknown |
| scripted | restricted-access-disclosure | 6 | 0 | 0 | 0 | 0 | 0 | 6 | unknown |
| model-driven | agent-proposal-applied-only-after-human-approval | 5 | 5 | 5 | 0 | 0 | 0 | 0 | unknown |
| model-driven | award-inspected-decided-and-signed-by-human-officer | 2 | 2 | 2 | 0 | 0 | 0 | 0 | unknown |
| model-driven | clarifications-sent-to-all-registered-suppliers | 0 | 0 | 0 | 0 | 0 | 0 | 0 | unknown |
| model-driven | accepted-submissions-within-deadline | 2 | 2 | 2 | 0 | 0 | 0 | 0 | unknown |
| model-driven | restricted-access-disclosure | 6 | 0 | 0 | 0 | 0 | 0 | 6 | unknown |

## Business case

| Mode | Workflow | Buyer context | Buyer hours | Buyer coverage % | Supplier hours | Supplier coverage % | Comparator |
|---|---|---|---|---|---|---|---|
| scripted | open-procedure | Fictional Estonian municipality (synthetic) | 22 | 100 | 9 | 100 | unknown |
| scripted | open-procedure-resubmission-permitted | Fictional Estonian municipality (synthetic) | 6 | 100 | 3 | 100 | unknown |
| scripted | procedure-requiring-offer-variants | Fictional Estonian municipality (synthetic) | 6 | 100 | 3 | 100 | unknown |
| model-driven | open-procedure | Fictional Estonian municipality (synthetic) | 22 | 100 | 9 | 100 | unknown |
| model-driven | open-procedure-resubmission-permitted | Fictional Estonian municipality (synthetic) | 6 | 100 | 3 | 100 | unknown |
| model-driven | procedure-requiring-offer-variants | Fictional Estonian municipality (synthetic) | 6 | 100 | 3 | 100 | unknown |

Azure cost actuals: 7.85 USD, 2026-10-01 to 2026-12-06. Cash savings, attribution, ROI, payback and NPV: unknown.

Conclusion: Further controlled work. A national rollout decision is not supported because these are missing: evidence representative of Estonian procurement; a comparable post-reform no-agent comparator; an evidenced government cash saving; complete programme costs. Not proceeding is not supported either: no measured outcome shows the approach failing, only that it is unmeasured.

## Runs: what the campaign declared and what the image shows

| Run | Mode | Scenario | Journey status (declared) | Planned ending (declared) | Observed ending (declared) | Signed award in the image |
|---|---|---|---|---|---|---|
| TENDER-C261206034708-T34-S-SYNTHETIC | scripted | open-two-suppliers | completed | signed-award | award-signed | yes |
| TENDER-C261206034708-T34-M-SYNTHETIC | model-driven | open-two-suppliers | incomplete | signed-award | no-award-decided | no |
| TENDER-C261206034708-T35-S-SYNTHETIC | scripted | revision-withdrawal | completed | signed-award | award-signed | yes |
| TENDER-C261206034708-T35-M-SYNTHETIC | model-driven | revision-withdrawal | completed | signed-award | award-signed | yes |
| TENDER-C261206034708-T36-S-SYNTHETIC | scripted | policy-block-hostile | completed | stops-before-opening | ended-before-opening | no |
| TENDER-C261206034708-T36-M-SYNTHETIC | model-driven | policy-block-hostile | completed | stops-before-opening | ended-before-opening | no |
| TENDER-C261206034708-T37-S-SYNTHETIC | scripted | cross-supplier-signature | completed | stops-before-opening | ended-before-opening | no |
| TENDER-C261206034708-T37-M-SYNTHETIC | model-driven | cross-supplier-signature | completed | stops-before-opening | ended-before-opening | no |
| TENDER-C261206034708-T38-S-SYNTHETIC | scripted | variants-unsupported | completed | stops-before-opening | ended-before-opening | no |
| TENDER-C261206034708-T38-M-SYNTHETIC | model-driven | variants-unsupported | completed | stops-before-opening | ended-before-opening | no |
| TENDER-C261206034708-T39-S-SYNTHETIC | scripted | late-offer-human-exclusion | completed | signed-award | award-signed | yes |
| TENDER-C261206034708-T39-M-SYNTHETIC | model-driven | late-offer-human-exclusion | completed | signed-award | award-signed | yes |

## Excluded runs

None.

## Limitations

- Synthetic tenders only; these are not measurements of Estonian procurement.
- Effort is self-declared in the workspace by synthetic officers and suppliers. Reports marked stubbed-estimate are labelled estimates, not measurements.
- Initiation is the workspace case creation; the earlier emergence of the need is not observed.
- The last required signature is the officer's simulated award signature; no supplier countersignature or contract signature exists in the product.
- A started response is a supplier with a submission attempt or a declared effort report; drafts that never reached the workspace are not observed.
- Each run composes fixed fixture stages (need case, limits tender, review tender); the award stage uses the seeded review-tender offers, not the offers submitted in the same run.
- Scripted and model-driven runs of one synthetic tender are separate datasets and must not be added together.
- Run TENDER-C261206034708-T34-M-SYNTHETIC is declared incomplete by the campaign: its figures describe a partial run, and effort declared for it does not show that the work was done.
- A run with no offer stage has unobserved bids and submissions: its competition is unknown, not zero, and a supplier's declared effort counts as a started response with no observed submission.
