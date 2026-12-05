# Transparency campaign evidence

Premises behind how the TRANS-001 and TRANS-002 campaign scenarios observe the product. They affect what an oracle
verdict on those contracts can be taken to mean. None of them is a verified fact, an approval or a compliance
determination. The decisions they support are in
[the decision record](../decisions/transparency-campaign-evidence.md).

## Assumptions

### The delivery log is sufficient evidence of what a supplier was shown

**Status:** Conditional; holds only inside the synthetic application's own trust boundary.

The scenarios treat the application's delivery log (the exact body sent for every supplier record request, per
channel) as the evidence for the contracts' "all view, download and agent trace" checks.

**Evidence:** The product tests assert that the logged bodies equal the bodies the callers received, for allowed and
refused requests, and that the export is refused to every identity other than the case's scoped auditor.

**Inference:** That nothing reaches a supplier by a path that does not write the log. Only the supplier record routes
of the transparency slice write it; other supplier-facing routes (offers, clarifications, notices) do not.

**Impact if false:** A forbidden-disclosure check could pass while the product disclosed the value through an
unlogged route.

**Validation:** Extend the log, or the check, to every supplier-facing route before relying on a pass outside this
slice. Owner unknown. Trigger unknown.

### "Initial" means before any authorised disclosure to that supplier was in force

**Status:** Planning assumption; the contract does not define the term.

TRANS-002's "initial" evidence is read as: everything sent to a supplier while no authorised disclosure to it was in
force, as the log recorded at sending time. The download integrity projections, whose names carry no "initial", are
read from that same phase because the contract's `unverified-record` fixture describes the records before any
disclosure. The supplier-portal view of supplier A is read afterwards with the portal's as-of parameter set to an
instant the journey recorded itself just before the disclosure; the record states its own as-of. The journey waits
one second after recording that instant, on the assumption that the clocks of the journey's host and the product's
host differ by less. If they differ by more, the read includes the disclosure or is refused, and the check fails or
stays inconclusive rather than passing wrongly.

**Evidence:** The fixture description states one as-of time for both records and that no disclosure applies
initially.

**Inference:** That the contract author intends the integrity checks to describe the pre-disclosure record. After the
authorised disclosure the product states a later as-of time; under the other reading the download integrity check
for supplier A would not pass.

**Impact if false:** One TRANS-002 check (`a-download-unknown-integrity`) is judged on the wrong delivery.

**Validation:** The contract owner confirms or corrects the reading. Owner: the contract approver. Trigger: next
revision of TRANS-002.

### The product's baked-in fixtures may follow the approved contract's fixture vocabulary

**Status:** Conditional; a judgement call awaiting the repository owner's confirmation.

Where the approved contract names a fixture party or describes fixture data, the product's synthetic fixture uses
the same names and shape: the reviewer identity `scoped-reviewer`, the party label `supplier-a` as disclosure
recipient, case C's protected evidence, and an original entry and correction without attribution fields.

**Evidence:** The product already used contract actor ids as fixture actors (`supplier-a-agent`) and the party label
in the record scope (`case-t/supplier-a`) before this change.

**Inference:** That aligning fixture data with the approved contract is seeding fixture inputs rather than fitting
the product to expected values. The two are hard to tell apart for a synthetic fixture whose content is the
expected content.

**Impact if false:** The affected checks (`timeline-record`, `download-record`, `protected-evidence`,
`authorised-disclosure`) pass for a reason the owner does not accept and should be reported as contract disputes
instead.

**Validation:** Repository owner review of the decision record. Trigger: before the campaign result is used as
acceptance evidence.

### A review request deadline relative to workspace seeding is representative

**Status:** Unverified.

The synthetic review request for case A is raised when the workspace is seeded, with a deadline five days later.

**Evidence:** The product test shows a retrieval inside the window is recorded as delivered by the deadline.

**Inference:** None beyond that. A campaign run lasts seconds, so the late path is never exercised and has no test.

**Impact if false:** `delivered_by_deadline` says little about a real review service level.

**Validation:** Add a late-delivery test with a controllable clock. Owner unknown. Trigger unknown.
