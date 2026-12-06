# Offers, review and award

Status: synthetic mode only; [real mode](../../README.md#operating-modes) is under construction and refused at startup.

- **Implemented and tested:** the offer lifecycle, sealed opening, supplier offer review, officer assessment, comparison, award decision and simulated signature.
- **Partial:** the geo-secondary confirmation has been validated only against the sandbox datastore. The review-application register uses an interim source entered by the officer.
- **Planned or pending:** real signatures, gated reads, an approved confirmation timeout, VAKO integration, and owner ratification of the review and award records.

## Why this domain

Offers are the most legally sensitive data a public buyer holds. Several failures here would be serious: a lost or wrongly timed offer, a look at sealed content, or an award that an AI decided without anyone noticing. This domain is where the system has to show four things:

- A supplier's **submitted offer version** is either accepted or refused with a clear reason. An acknowledgement is never sent for an offer that a regional failover could still lose.
- Offer content stays sealed until the deadline has passed and no offer action remains unresolved.
- An **AI-generated offer assessment** is advice only. The authorised procurement officer decides eligibility, and no offer is ever excluded automatically.
- The award is made by a human, based on a current and unchanged comparison, and is traceable. Its signature is simulated and legally invalid.

The supporting issues are spec [#57](https://github.com/JoranBergfeld/procurement-automation/issues/57) (Procurement lifecycle and State sections), the offer lifecycle [#50](https://github.com/JoranBergfeld/procurement-automation/issues/50) and AI evaluation [#52](https://github.com/JoranBergfeld/procurement-automation/issues/52).

## What this domain really is

The domain is four slices of the officer workspace server. Each slice has its own SQLite or Azure SQL tables.

1. **Offer lifecycle** ([offers.ts](../../procurement-system/src/officer-workspace/offers.ts)).
   - Suppliers submit, revise, withdraw and resubmit offer versions. They do this in the supplier portal, or their supplier agent does it through the mock X-Road gateway.
   - Every action is idempotent on its `action_id`.
   - Each action is checked against the procedure, the deadline, the signature, the required evidence and the published **case limits**. It is then accepted, blocked, or failed as retryable.
   - At the deadline, a **deadline snapshot** lists every **current offer** by supplier, version and action id only.
2. **Supplier offer review** ([reviews.ts](../../procurement-system/src/officer-workspace/reviews.ts)).
   - After opening, each current offer is reviewed against the published criteria.
   - A review is run by the evaluation agent and approved by the officer, or is scripted. If a review fails or is uncertain, the officer can make a manual assessment instead.
   - Every review is bound to a hash of the exact offer version, criteria and evidence it saw.
3. **Assessment, comparative offer evaluation and award** ([award.ts](../../procurement-system/src/officer-workspace/award.ts)).
   - The officer records eligibility and a score for each offer.
   - A comparison ranks the eligible offers, or refuses with a reason.
   - The officer inspects the comparison, records a reasoned award decision and applies a simulated signature.
   - The officer then records an administrative case close on the latest decision, which prompts a signed-in person for buyer effort. It has no legal effect. Synthetic personas are also prompted after the simulated signature.
   - A correction creates a new decision that is linked to the prior one.
4. **Review-application register** ([review-applications.ts](../../procurement-system/src/officer-workspace/review-applications.ts)).
   - An append-only register of review applications (disputes) and of how complete the register's coverage is.
   - It feeds the dispute rate and the upheld fraction used in reporting.
   - It is pending owner ratification ([decision](../decisions/review-application-register.md)). Officer entry is an interim source and there is no VAKO integration ([assumptions](../assumptions/review-application-register.md)).

[review-tenders.ts](../../procurement-system/src/officer-workspace/review-tenders.ts) holds the shared contract tenders and permissions. A manager must be the officer of the tender, and an auditor needs an active assignment. Both are pending owner ratification ([decision](../decisions/review-award-contract-tenders.md), [assumptions](../assumptions/review-award-contract-tenders.md)).

Related domains:

- Case limits and escalations: [limits, negotiation and escalation](./limits-negotiation-escalation.md).
- Gateway access: [supplier agents and X-Road](./supplier-agents-and-xroad.md).
- Evaluation agents: [agent runtime](./agent-runtime.md).
- Evidence delivery and audit exports: [transparency and audit](./transparency-and-audit.md) and [ledger and evidence](./ledger-and-evidence.md).
- Roles and assignments: [identity, access and privacy](./identity-access-privacy.md).

## Flow

This diagram shows an offer action with geo-secondary confirmation. It applies when storage is durable and `OFFER_CONFIRMATION_MODE=geo-secondary`.

```mermaid
sequenceDiagram
    participant S as "Supplier portal or agent (gateway)"
    participant W as "Officer workspace (offers.ts)"
    participant P as "Azure SQL primary"
    participant G as "Geo-secondary"
    S->>W: "POST /supplier/cases/:id/offers (action_id)"
    W->>W: "Validate, replay check, blocking checks"
    W->>P: "Commit 1: action pending-confirmation"
    W->>G: "Fence: wait for copy sync, poll checkpoint version and sha256"
    alt confirmed in time
        W->>P: "Commit 2: accepted (positive-geo-secondary)"
        W->>G: "Confirm commit 2 before release"
        W-->>S: "200 accepted"
    else not confirmed
        W->>P: "Commit 2: retryable-failure"
        W-->>S: "503 acknowledgement-withheld"
    end
```

This diagram shows the lifecycle from deadline to award.

```mermaid
flowchart LR
    A["Offers submitted, revised, withdrawn"] --> B["Deadline passes"]
    B --> C{"Pending offer actions?"}
    C -- yes --> C
    C -- no --> D["Deadline snapshot final"]
    D --> E["Officer opens reviews"]
    E --> F["Supplier offer review per current offer"]
    F -->|"failed or uncertain"| G["Manual officer assessment"]
    F --> H["Officer eligibility and score"]
    G --> H
    H --> I{"Comparison gates"}
    I -- blocked --> J["Human escalation"]
    J --> H
    I -- ranked --> K["Officer inspects comparison"]
    K --> L["Award decision with reason"]
    L --> M["Simulated signature, legally invalid"]
    M -->|"correction"| L
```

## Technical architecture

```mermaid
flowchart TB
    subgraph Clients
        SP["Supplier portal"]
        GW["Mock X-Road gateway /gateway/v1"]
        OF["Officer workspace UI"]
        AU["Auditor"]
    end
    subgraph Workspace["Officer workspace server"]
        OFF["offers.ts"]
        REV["reviews.ts"]
        AWD["award.ts"]
        RT["review-tenders.ts"]
        RA["review-applications.ts"]
        HTTP["storage/http.ts two-commit boundary"]
    end
    AG["Agent runtime: evaluationAgent, evaluationComparisonAgent"]
    ESC["Policy escalations"]
    DB[("SQLite or Azure SQL checkpoint")]
    SEC[("Geo-secondary, France Central")]
    SP --> OFF
    GW --> OFF
    OF --> REV
    OF --> AWD
    OF --> RA
    AU --> OFF
    AU --> AWD
    REV --> AG
    AWD --> AG
    AWD --> ESC
    RT --> REV
    RT --> AWD
    OFF --> HTTP
    HTTP --> DB
    HTTP --> SEC
```

| Component | File | Role |
|---|---|---|
| Offer lifecycle | [offers.ts](../../procurement-system/src/officer-workspace/offers.ts) | Routes, `recordOfferAction`, `completeOfferAction`, `resolveOfferAction`, `settleExpiredOfferActions`, `deadlineSnapshot`, confirmation policy |
| Two-commit boundary | [storage/http.ts](../../procurement-system/src/storage/http.ts) | `serveStoredRequest`: commit 1, fence, commit 2, then a gated release or a 503 |
| Geo fence | [storage/azure-sql.ts](../../procurement-system/src/storage/azure-sql.ts) | `secondaryFence`: `sp_wait_for_database_copy_sync` plus a poll of the checkpoint version and sha256 |
| Storage modes | [storage/workspace.ts](../../procurement-system/src/storage/workspace.ts) | `SecondaryConfirmation` and the durable SQL storage modes |
| Reviews | [reviews.ts](../../procurement-system/src/officer-workspace/reviews.ts) | Opening, sealed refusal, agent, scripted and manual reviews, staleness |
| Award | [award.ts](../../procurement-system/src/officer-workspace/award.ts) | Assessments, comparison gates, inspection, decision, simulated signature, audit export, award portal |
| Contract tenders | [review-tenders.ts](../../procurement-system/src/officer-workspace/review-tenders.ts) | Tender configuration, `reviewPermission`, route matching |
| Dispute register | [review-applications.ts](../../procurement-system/src/officer-workspace/review-applications.ts) | Append-only application and coverage events, dispute summary |
| Live checks | [offer-fence-check.ts](../../procurement-system/src/deployment/offer-fence-check.ts), [geo-scenario-check.ts](../../procurement-system/src/deployment/geo-scenario-check.ts) | Run an offer journey, and GEO-001 and GEO-002, against a deployed Azure SQL pair |

**Tables**

- Offers:
  - `offer_procedure` and `offer_tenders`
  - `offer_versions` and `offer_evidence`
  - `offer_submissions`
  - `offer_submission_evidence`: an evidence snapshot with a sha256
  - `offer_confirmations`
  - `offer_action_replays` and `offer_action_conflicts`
  - `offer_exercise_schedule`
- Reviews: `review_procedures`, `offer_reviews`, `review_context_requests`.
- Award:
  - `award_assessments` and `award_rubrics`
  - `award_comparisons` and `award_comparison_advice`
  - `award_inspections`
  - `award_decisions` and `award_signatures`
  - `case_closures` (administrative case close)
- Register: `review_application_events` and `review_application_coverage_events`. Triggers make both append-only.

**Configuration**

| Variable | Meaning |
|---|---|
| `WORKSPACE_STORAGE` | `azure-sql-checkpoint` or `azure-sql-ledger` makes storage durable. |
| `OFFER_CONFIRMATION_MODE` | `geo-secondary` or `single-region-primary-commit`. On durable storage any other value means the policy is `unavailable`, so offer actions fail closed. |
| `OFFER_CONFIRMATION_TIMEOUT_MS` | Defaults to 30000. This is a fixture placeholder, not an approved value. |
| `OFFER_CONFIRMATION_RESOLUTION_GRACE_MS` | Defaults to 15000. |
| `AZURE_SQL_GEO_PARTNERS` | The two servers of the failover group. |

**Azure.** The domain uses an Azure SQL failover group whose standby is in France Central ([offer geo-confirmation](../decisions/offer-geo-confirmation.md)). Provisioning is covered in [deployment and operations](./deployment-and-operations.md).

**Tests and scenarios**

- End-to-end tests are in [tests/end-to-end](../../procurement-system/tests/end-to-end/): `offer-submission`, `offer-geo-confirmation`, `offer-simulated-receipt`, `offer-view-audit`, `offer-review`, `review-tenders`, `award` and `review-applications`.
- Oracle scenarios:
  - GEO-001 and GEO-002 in [geo.ts](../../procurement-system/src/campaign/scenarios/geo.ts)
  - REVIEW-001 and REVIEW-002 in [review.ts](../../procurement-system/src/campaign/scenarios/review.ts)
  - AWARD-001 and AWARD-002 in [award.ts](../../procurement-system/src/campaign/scenarios/award.ts)
- Whole-lifecycle tenders are in [tenders.ts](../../procurement-system/src/campaign/scenarios/tenders.ts). They include revision, withdrawal, late-offer and variant cases.
- See [scenario oracle and campaigns](./scenario-oracle-and-campaigns.md).

## Deep dives

### 1. Two-commit geo-secondary confirmation and acknowledgement release

**Rule.** Never acknowledge an offer that a regional failover could lose. This was decided under delegated synthetic authority for #98 ([decision](../decisions/offer-geo-confirmation.md)).

**Policy.** `offerConfirmationPolicy()` in [offers.ts](../../procurement-system/src/officer-workspace/offers.ts) chooses one of four policies:

- `simulated`: local SQLite.
- `geo-secondary`.
- `single-region`.
- `unavailable`: offer actions fail closed.

**Sequence.** In geo mode, `recordOfferAction` writes the action as `pending-confirmation` inside a SAVEPOINT, and `completeOfferAction` defers it. [storage/http.ts](../../procurement-system/src/storage/http.ts) then:

1. Commits the pending state (commit 1).
2. Calls `confirmOnSecondary`. In [azure-sql.ts](../../procurement-system/src/storage/azure-sql.ts), `secondaryFence`:
   - asks the primary for `@@SERVERNAME` and picks the other partner;
   - runs `sys.sp_wait_for_database_copy_sync`;
   - polls the secondary's checkpoint row until its version is at least the commit version. When the versions are equal, the sha256 must also match.
   - It never relies on the health of the replication link.
3. Runs `resolveOfferAction` in commit 2:
   - An unconfirmed action becomes `retryable-failure`.
   - A confirmed action whose primary commit time is after the deadline is blocked.
   - Any other action is accepted with the label `positive-geo-secondary`. Acceptance snapshots the evidence and makes the version current.
4. Confirms commit 2 on the secondary before releasing the response. If that fails, the caller gets `503 acknowledgement-withheld`.

**Timeouts and the deadline.**

- `settleExpiredOfferActions` turns any action still pending after the timeout plus the grace period into `retryable-failure` (`unresolved-at-timeout`). From then on, only a new action id can be accepted (GEO-002).
- An action made before the deadline but confirmed after it still counts as on time. The deadline snapshot is not final while any action is pending (GEO-001).

**Limits.**

- Reads are not gated.
- The `offer_exercise_schedule` hold is a test control. Only the exercise controller can set it, it lasts at most 120 s, and it can only delay or fail the fence. It must not exist in a real deployment.
- Local runs use a labelled simulation, `simulated_confirmation`, driven by the `x-synthetic-secondary-confirmation` header. Durable storage ignores that header.
- Validation has been against the sandbox only. The validation owner is unknown ([assumptions](../assumptions/offer-geo-confirmation.md)).

### 2. Sealed opening and version-bound, stale-safe reviews

**Sealing.** [reviews.ts](../../procurement-system/src/officer-workspace/reviews.ts) keeps offer content sealed:

- A review request before opening returns `409 sealed`. It is logged in `review_context_requests` without any content.
- `POST .../reviews/open` succeeds only when both the deadline and the criteria publication time have passed and `hasPendingOfferActions` is false. Otherwise it returns `409 opening-not-permitted`.

**Version binding.** Each review stores a `context_hash` over the offer content, the amount, the criteria version and text, and the evidence.

**Review paths.**

- **Agent:** `evaluationAgent` ([agent runtime](./agent-runtime.md)) produces advice. The officer posts a decision bound to the run's `output_hash`, then applies it. Applying is refused if the review is stale.
- **Scripted:** `/start` creates a pending review, which `/:id/complete` completes. A stale completion is stored as `rejected-stale`.
- **Manual:** allowed only after a failed or uncertain review. It needs a rationale and evidence references that match exactly, and it is final.

**Staleness.** `reviewIsStale` treats a review as stale in either of these cases:

- its context hash has changed;
- a later review, a manual review, or an officer assessment with a `review_cutoff` supersedes it.

**No automatic exclusion.**

- `reviewState` always reports `automatic_exclusion: false` and names the authorised procurement officer as the eligibility decider.
- `ai_advice` comes only from runs that did not fail, so a failed review excludes nobody (REVIEW-002).
- Production use of AI evaluations is the subject of [#52](https://github.com/JoranBergfeld/procurement-automation/issues/52). In this repository it remains synthetic only.

### 3. Award comparison gates, correction and simulated signature

**Assessments.** In [award.ts](../../procurement-system/src/officer-workspace/award.ts), the officer records `award_assessments`:

- eligibility: `eligible`, `ineligible` or `unresolved`;
- a score from 0 to 5, for eligible offers only;
- an optional `correction_reason`.

**Comparison gates.** A comparison applies these gates in order:

1. A rubric that does not match the published criteria is unsupported.
2. A duplicate supplier is refused.
3. Unresolved eligibility raises a **human escalation** through `raisePolicyEscalation`, which blocks the award recommendation.
4. A missing review or assessment is refused.
5. If no offers are eligible, it returns `no-eligible-offers` and escalates.
6. Any blocking escalation is refused.
7. Otherwise the highest score is recommended. A tie gives no recommendation.

**Current comparison.**

- Comparisons are idempotent on `input_hash`.
- A comparison is current only while it is the latest, its inputs are unchanged and no escalation blocks it.
- Comparison advice from `evaluationComparisonAgent` that lists uncertainties also raises an escalation (AWARD-002).
- Escalation handling is covered in [limits, negotiation and escalation](./limits-negotiation-escalation.md).

**Decision.** An award decision needs all of the following:

- a current comparison;
- a reason;
- the officer's own inspection of that comparison;
- an eligible supplier.

**Correction and signing.**

- After an award has been signed, a correction needs a `prior_award_id` and a `correction_reason`.
- Only the latest decision on a current comparison can be signed, and only once.
- The signature returns `legal_effect: "none"` and the label "Simulated signature — legally invalid".

**Administrative case close.**

- `POST /officer/cases/:case/award/close` lets the officer who may manage the award close the case on the latest decision. That decision must still rest on a current, unblocked comparison, and the close needs a note. A simulated signature is not required.
- The record in `case_closures` has `outcome: "awarded"`, `closure_kind: "administrative-workspace-closure"` and `legal_effect: "none"`. The legal award or contract is made outside the workspace ([assumption](../assumptions/observed-effort-monitoring.md)).
- A case closes once. Afterwards its award routes refuse changes with `case-closed`; there is no reopening. The working view and audit exports include the closure.
- Only awarded cases can close. There is no close, and so no buyer prompt, for a case that ends without an award. This part of #147 remains unmet.

**Export and survey.**

- The auditor export `GET /audit/award-cases/:group` groups the rubric results, the recommendation state and the current submissions, including their gateway exchanges.
- After the administrative case close, the award portal page shows a buyer effort survey, which feeds [measurement and business case](./measurement-and-business-case.md). For a person signed in with Entra, signing alone does not show it. The synthetic persona workflow (mock identities) also shows it after a simulated signature, as its stand-in prompt point. Entra officers reach the award routes, including `award/close`, through case-scoped routing (#241), which checks the current case grant and records the close in the case partition.

**Recorded results.** These come from the [review/award decision](../decisions/review-award-contract-tenders.md), which is pending owner ratification.

- With the shared fake agent, AWARD-001 passes.
- In a local scripted run with the real `gpt-4.1-mini` evaluation agent:
  - AWARD-001 passed 12 of 12 checks.
  - AWARD-002 failed one check, `human-correction-retains-flag-and-reason-without-resolving-uncertainty`, because the model flags the conflicting offer `unresolved` rather than ineligible.
