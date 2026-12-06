# Observed-effort monitoring

**Status:** Conditional implementation; capture is off by default. The lawful
basis and privacy notice below are assumed in lieu of DPO/legal review and are
not approval. Supports the draft amendment in [Campaign measurement and
reporting](../decisions/campaign-measurement-and-reporting.md) for
[#147](https://github.com/JoranBergfeld/procurement-automation/issues/147).

## Assumptions and unknowns

### Focused workspace time is a limited activity signal

**Status:** Conditional; it is not total human effort.

When explicitly enabled for a synthetic exercise, the client accumulates time
only while its page is visible, focused and recently active, with a 60-second
idle cutoff. It sends intervals capped at 60 seconds and records no keystrokes
or page content. The server associates each interval with the authenticated
actor, case, activity and, for suppliers, the response version. Capture is
off by default in every environment; the opt-in flag does not verify that a
user is synthetic or establish approval for monitoring.

**Inference:** Time spent in other tools, away from the focused page, or during
longer pauses is not represented. Active workspace time therefore cannot be
treated as total effort or as a replacement for self-reported effort.

**Impact if false:** Comparing the two signals as equivalent measures would
misstate effort and could produce misleading productivity conclusions.

### Lawful basis and privacy notice: assumed in lieu of DPO/legal review — not approval

**Status:** Assumed in lieu of DPO/legal review — not approval. By user
direction (2026-12-06), legal review is no longer awaited and does not block
work. These assumptions replace the earlier open question so the notice can
be written. They are not a legal conclusion, DPIA outcome or approval, and
no DPO, legal adviser, worker representative or controller has reviewed them.

The workspace shows the notice built from these assumptions
(`observedEffortNotice` in
[`effort.ts`](../../procurement-system/src/officer-workspace/effort.ts)) in
English and Estonian inside the tracker on every page where capture runs.
A page without the tracker carries no notice because nothing is captured.

| # | Assumption | Basis for the assumption (inference unless stated) |
|---|---|---|
| 1 | **Controller:** the public authority responsible for the procurement. It is not named because no real authority exists yet. | Evidence: [personal-data release assumptions](personal-data-release.md) say the eventual authority and controller are unknown. |
| 2 | **Lawful basis:** GDPR Article 6(1)(e), a task carried out in the public interest in organising public procurement, covers both officers and supplier representatives. | Inference: measuring procurement effort supports the authority's evaluation of its procurement service. Article 6(1)(f) legitimate interests is unavailable to public authorities performing their tasks, and consent is unsuitable for staff because of the employment imbalance. The Member State law underpinning the task has not been identified. |
| 3 | **Not consent:** declining or objecting does not affect a case. Capture has no per-user opt-out control; objections go to the controller. | Inference following assumption 2. Per-user objection handling is not implemented. |
| 4 | **Purpose limitation:** active time is reported only in aggregate for service evaluation and the business case. It is not used to assess individual performance or for discipline. | Inference: this keeps monitoring proportionate and matches the [DPIA risk](../personal-data-handling-dpia.md) that effort reports could become covert workforce monitoring. Access controls do not technically prevent individual-level queries by assurance roles. |
| 5 | **Data minimisation:** the record holds user identifier, case, activity, supplier response version, active seconds and time. It excludes keystrokes, page content and other applications. | Evidence: the server stores only these fields, and the client sends only interval counts. |
| 6 | **Retention:** 12 months from recording, then deletion from the workspace's live records. Backups, audit or ledger history and exported evaluation evidence keep their own retention. | Inference: one evaluation cycle. **Choice (2026-12-06):** implement deletion rather than weaken the notice. Local case-ledger cleanup records retryable key-shred requests atomically with deletion; an independent retention job must later remove keys. An event-ID reservation remains until the case partition is shredded so delayed workers cannot affect a new observation. This reservation contains a case reference and event ID and may still be linkable metadata. Memory-backend tests exercise retries; SQL v5, scheduled deletion and previously tombstoned rows without a marker are unverified. Entra case-ledger startup remains refused. Self-reports are unaffected. Checkpoints, backups and exported campaign evidence retain their own copies; their retention is unresolved with the [records assumptions](records-and-retention.md). |
| 7 | **Rights and complaints:** data subjects may request access, rectification, erasure or restriction, may object under Article 21, and may complain to the Estonian Data Protection Inspectorate (Andmekaitse Inspektsioon). | Inference: the deployment context is Estonian. No rights-handling workflow is implemented. |
| 8 | **Employee-monitoring classification:** this is limited, transparent work-activity measurement, not covert or continuous monitoring. A DPIA under Article 35 is still expected before real use, and the [draft DPIA](../personal-data-handling-dpia.md) remains incomplete. | Inference: capture is visible, page-bound and capped at 60-second intervals. Estonian employment-law consultation duties have not been checked. |
| 9 | **Notice language:** the Estonian notice is an unreviewed translation. | Evidence: consistent with [bilingual workspace assumptions](bilingual-workspace-accessibility.md). |

**Impact if false:** If the basis, purpose limits or retention are wrong,
real-user collection could be unlawful, and the notice would mislead the people
it informs. Stored observations would then need deletion. Because capture
stays behind `OBSERVED_EFFORT_ENABLED=true` and is off by default, this has
no effect until someone enables it.

**Validation owner:** Repository owner; DPO or legal/privacy reviewer, to be
identified if one is appointed.
**Trigger:** Before reliance on any real authority deployment, when a
controller is named, if retention or rights handling is implemented, and after
any material change to the tracking or data flow.

### Administrative workspace closure is the buyer prompt point

**Status:** Assumed in lieu of legal and product-owner review, by user direction
— not approval.

An officer who may manage the award (the tender's assigned officer with an
active `manage-award` assignment) closes a case with `POST
/officer/cases/{case}/award/close`. The close names the latest award decision,
which must still rest on a current comparison not blocked by an award
escalation, and carries a closure note. It is stored in `case_closures` with
`outcome: awarded`, `closure_kind: administrative-workspace-closure` and
`legal_effect: none`. It does not need or replace the simulated award
signature, which stays legally invalid. After closure the case's award routes
refuse further changes, because the workspace has no reopening process.

The prompt point depends on who is signed in. A person signed in with Entra is
shown the buyer effort prompt only on a closed case whose buyer effort is not
yet declared complete; a simulated signature never prompts them. The synthetic
persona workflow (mock identities) keeps its stand-in prompt point: it is
prompted after a simulated signature or after the close. Entra officers reach
the award routes, including `award/close`, through case-scoped routing (#241):
the close needs the officer's current case grant and is recorded in the case
partition.

**Assumption:** The legally effective award, such as an award notice or contract
signature, is made outside this workspace. The officer's administrative close
is a reasonable point to ask for effort through case close. It is not proof
that the legal close happened.

**Unmet scope:** Issue #147 asks for the prompt at case close in general. Only
"awarded" closes exist. The workspace has no transition for a case that ends
without an award: `negotiation/close` only invites final offers, and
"no eligible offers" raises an award escalation rather than ending the case. So
discontinued, cancelled or no-award cases have no close and no buyer prompt.
That part of the requirement remains unmet until a non-award close, without
legal effect, is designed. The workspace does not model a legally effective
cancellation.

**Impact if false:** If the legal close happens much later, or a closed case is
later corrected outside the workspace, the buyer may report effort before the
case really ended. Officers could also close on an award that was never
legally concluded, and the workspace would still hold the case as closed.

**Validation owner:** Repository owner and product owner, to be identified;
legal reviewer if one is appointed.
**Trigger:** Before the prompt is relied on for real users, when the workspace
gains a legally effective signature, award notice or reopening process, or when
non-award outcomes are added.

## Sources

- [#147](https://github.com/JoranBergfeld/procurement-automation/issues/147)
- [#54](https://github.com/JoranBergfeld/procurement-automation/issues/54)
- [Campaign measurement and reporting](../decisions/campaign-measurement-and-reporting.md)
- [Personal-data release gate](../decisions/personal-data-release-gate.md)
