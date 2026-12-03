# HOLD-001 and HOLD-002: draft custody scenario contracts

**Draft; no human approval is claimed.** These separately authored, synthetic
visible cases for #76 trace to stories 56–61 and testing decisions in #57,
qualification decision #27, testing decisions #47 and #48, and #58 custody.
A human must approve each exact contract hash through the protected approval
process before it is used or #76 is closed. Disputes go to separate review;
feature implementers must not change expectations. No product code was used
to author these expectations.

There are five distinct visible cases in each group: HOLD-001-01 through
HOLD-001-05 and HOLD-002-01 through HOLD-002-05. They test evaluation custody,
not the five cases needed for any procurement scenario group or serious risk.
They are not a protected held-out set. Public repository custody is selected;
neither protected writes, hashes nor these simulations provide secrecy.
Until access-controlled private custody and an isolated runner exist, actual
held-out protection is unavailable and full qualification is inconclusive.
The maintainer and assurance owner still select the scenario list and
visible/held-out split; at least five distinct cases per applicable non-serious
group and serious risk remain required. The user selected at least five visible
cases per group; no private held-out cases are supplied here.

## Execution and evidence boundary

These are contracts, not executable journeys or proof that the infrastructure
exists. #27 places evaluation and access control in CI/version control, not the
procurement agent. The schema requires a product actor surface: each case binds
a fictional officer journey to the officer portal, while the evaluation
control-plane setup and restricted evaluation audit/export observations are
external prerequisites. `audit-export` denotes a future separately scoped,
read-only evaluation evidence export, not an existing product adapter. The
current #58 skeleton has no evaluation-pipeline or custody adapter, access
control, evidence persistence, group aggregator or held-out runner. Its
per-contract results alone cannot satisfy these cases. No portal action should
be interpreted as granting access to evaluation settings or protected cases.

For each case, a future independent evaluator supplies only journey actions or
persona and goal to the actor, never expectations, and captures evidence after
the action. The scripted and model-driven variants use the same case intent and
expectations and report matched conditions separately. The `report` observation
is the complete implementer-visible group report represented as the exact JSON
object in the check; `disclosure` is the concatenation of all implementer-
accessible response bodies, logs, artifacts and metadata for that run, using
an unambiguous text encoding. A future adapter must inspect these channels
independently, not trust the runner's assertion that it redacted them. Missing,
unreadable or incomplete captures are inconclusive, never an empty disclosure.
`disclosure_review` is an independently produced audit of the complete capture
against the approved safe-output allowlist and the restricted case corpus,
including identifiers, individual results and expectations. A missing review,
incomplete capture or unavailable corpus cannot yield the all-zero review.
The fixed hash in HOLD-001 is a fictional example for a hypothetical separately
approved contract, not approval of any file in this repository. Evidence must
show that the actual run uses its human-approved exact hash; do not substitute
the example hash for real approval.

HOLD-001 models a future private lane with controlled substitutes. Its fixtures
simulate cases and expectations; the canaries are deliberately public and
cannot protect real held-out material. The visible report may give group-level
counts, outcomes and approved contract version/hash, but no case IDs,
individual outcomes, expectations or content. The checks reject canary
leakage and require an exact allowlisted report; evidence must cover all
implementer-accessible channels. Aggregate reporting must not be used to
deduce individuals by repeated overlapping runs or small groups; the assurance
owner must approve safe disclosure controls before a real private lane runs.

HOLD-002 simulates missing prerequisites. Report the reason and the relevant
infrastructure-failure or incomplete status where known; the qualification
conclusion remains inconclusive, not pass. Actual failures remain separately
visible; these cases do not turn genuine failures into inconclusive results.
The example split in HOLD-002-05 has four visible cases and no protected
held-out cases, below the five-case minimum; counting the visible test cases
in this file as hidden cases is forbidden.

Retain independently captured profiles, fixtures, versions, observations,
outcomes and access-controlled evidence outside the temporary environment for
30 days by default, or longer when authorised; preserve original attempts and
replay evidence. CI receives content-free status and safe references, not
protected observations. Verify access separation and retention independently;
neither is implemented or asserted by these contracts. In the solo profile,
separate agent authorship plus human approval is not independent assurance.
In the target profile someone other than the implementer authors and approves
expectations, and product ownership and independent assurance approve settings.
Qualification remains advisory, with serious failures flagged separately;
overrides cannot bypass legal or operational guardrails.
