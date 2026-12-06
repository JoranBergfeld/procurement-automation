# Transparency campaign evidence

**Status:** Synthetic implementation decision, 2026-12-05. Made while implementing the TRANS-001 and TRANS-002
campaign scenarios; awaiting the repository owner's confirmation. Not a legal, compliance or acceptance determination.

## Context

The approved oracle contracts TRANS-001 and TRANS-002 ask what a supplier was shown across portal view, download and
agent gateway, before and after an authorised disclosure, and what a scoped reviewer and a disclosure officer were
answered. A campaign observation is one read by one read-only identity that did not act, without a gateway member
token. The product had no view from which those questions could be answered after the journey.

## Decision

- **Delivery log and audit export.** The transparency slice records every response to a supplier record request and
  to a protected-evidence request, with the body that was sent, and exports it per case to a scoped read-only
  auditor at `/audit/transparency/<case>/trace`. Observations for the audit-export and gateway surfaces are computed
  from that log, not from a fresh rendering of the record.
- **Observer identities.** Auditors, an officer-side records supervisor and the fixture reviewers are fictional
  identities seeded into `access_people` with kinds that grant nothing elsewhere. Supplier-portal observations are
  made by a second representative that the supplier's administrator adds during the journey and that never acts.
- **As-of reads.** Supplier record routes accept an as-of instant, so the record as it stood before a later
  disclosure can still be read through the portal. Such a read states the record's own as-of (the fixture's as-of, or
  when its latest included entry was recorded), never the instant that was asked for. The campaign does not use it:
  under the custody ruling of 2026-12-05 relayed by the coordinating session, an observer must not supply a value the
  contract expects. Each supplier's portal page in TRANS-002 is instead read as a checkpoint right after the last
  stage before the disclosure officer acts, with no instant asked for. The scenario holds no fixture instant.
- **Fixture alignment.** The baked-in fixtures follow the approved contracts' fixture vocabulary: reviewer identity
  `scoped-reviewer`, disclosure recipient reported as the case party `supplier-a` next to its organisation, case C
  protected evidence that exists and is out of scope, and an original entry and correction in case A without
  `source` and `actor`.
- **Escalation flag.** `disclosure_before_decision` on an escalated request is true only when a disclosure was made
  under that request's own policy input. Before, an earlier disclosure under the separately approved rule made the
  flag true for an unrelated uncertain request.

## Consequences

- The log stores supplier record bodies, including each supplier's private fixture content, a second time. The
  export is limited to one scoped auditor per case. For real data this would need its own retention and access
  decision; none is made here.
- In the local Entra case-ledger integration, supplier record deliveries and their bodies stay in the case
  partition. The auditor trace reads participants from a shared membership snapshot after checking the case grant;
  that snapshot is not atomic with the case read. Requests denied before the partition is opened have no case-local
  delivery event. The integration remains synthetic-only and awaits owner ratification.
- Only the transparency slice's supplier record routes write the log. A pass on a "trace" check says nothing about
  other supplier-facing routes.
- The log, the fixtures, the mock identities and the export share one application and one trust boundary. This is
  not independently retained evidence.
- Because the product only ever discloses under one approved rule, `disclosure_before_decision` is false for every
  escalation the product can currently create. The flag is computed, but it cannot yet take the other value.
- The case A manifest digest changed with the fixture.

## Open questions

- Whether removing `source` and `actor` from the case A original entry and correction is the right resolution, or
  whether the contract should expect attributed entries. Owner: repository owner and contract approver.
- Whether "initial" in TRANS-002 is correctly read as "before any authorised disclosure was in force". See the
  assumption record.
- The contracts' `external-reviewer` actor has no product identity and takes no step in the journey.

## Sources

- Oracle contracts `oracle/contracts/trans-001.json` and `oracle/contracts/trans-002.json`.
- [Assumptions: transparency campaign evidence](../assumptions/transparency-campaign-evidence.md).
- Product tests `procurement-system/tests/end-to-end/transparency.test.mjs` and
  `procurement-system/tests/campaign/transparency.test.mjs`.
