# Evidence delivery for procurement reviews

**Status:** Synthetic implementation decision, 2026-12-05, for [#53](https://github.com/JoranBergfeld/procurement-automation/issues/53). Made by the implementing agent under the owner's delegation; not reviewed by the owner or by a lawyer. Not a legal compliance determination.

## Context

The [#42 resolution](https://github.com/JoranBergfeld/procurement-automation/issues/42) keeps external reviewers and courts out of the tenant. Authorised internal staff supply evidence within the applicable deadlines, from authoritative records. #53 asks for that procedure to be automated once its legal requirements, authorisation, confidentiality, integrity and audit trail are established. The [research](../research/review-evidence-delivery.md) found statutory deadlines and confidentiality rules, and no statutory rule on internal authorisation, integrity format or audit trail.

## Decisions

1. **The platform prepares; a person delivers.** The workspace assembles and exports a package. Authorised staff file it with the review body through that body's own channel and then record the delivery. No endpoint serves an external reviewer, court or supplier, and the platform does not send anything.
2. **Authoritative records only.** A package is read from the workspace's case records: procedure, criteria, offers, submissions, submitted evidence, offer reviews, clarifications, supplier questions and award records. Fabric, KPI projections, agent runs and model-written audit summaries are never read. The manifest states `analytics_used: false`.
3. **Completeness is not asserted.** The manifest lists the record classes it covers and reports `completeness: "unknown"`. Escalations, case events, case limits and access records are not collected.
4. **Two renditions from one package.** The review-body rendition holds every collected record, each marked with its supplier scope and confidentiality. The party rendition holds only the applicant's own records and the common procedure record. It carries a manifest extract, not the full manifest, and a withheld statement that gives no count or identity of other suppliers.
5. **Withhold by default; flag the legal question.** Whether the Act requires more disclosure to a party (for example under RHS §§ 47(4) or 113(2)) is not decided by the software. The party rendition says so and leaves it to an authorised officer with legal advice.
6. **Integrity by manifest.** Each record is hashed with SHA-256 over key-sorted JSON. The manifest lists the hashes and a hash per rendition, and is itself hashed. Release and export re-check the stored content against the manifest.
7. **A stale package cannot be released.** Release re-reads the authoritative records. If any collected record changed since assembly, the package is marked stale and must be assembled again. A released package is not altered by later changes; an export reports whether its records have changed since.
8. **Release needs a second person.** A release approver, who is not the assembler, approves or rejects the exact manifest hash. Agents and other identities have no role. Nothing can be exported before release.
9. **Deadlines are computed, versioned and overridable.** Policy `synthetic-rhs-review-deadlines-v1` computes working-day terms from the staff-recorded receipt date: three days for the written response (§ 194(5)), two for additional evidence (§ 194(9)), one for a suspension position (§ 193(3)). A date set by the review body, such as an extension, replaces the computed date and needs a stated basis. A court request has no computed term: staff must enter the ordered date and its basis.
10. **Late delivery is recorded, not blocked.** An overdue package can still be released and delivered. The request shows `overdue` and the delivery records `after-deadline`.
11. **Append-only audit trail.** Every registration, assembly, decision, refusal, export, delivery and denied access on a request is an event in a per-request hash chain. Database triggers reject updates and deletes. Events carry identifiers and hashes, never record content. A separate auditor role reads the trail and can do nothing else.

## Consequences and gaps

- The procedure exists for the synthetic `SYN-REVIEW-001` case with three fixed mock identities. It is not an identity or authorisation system.
- The hash chain, the manifest and the records share one database and one application. They show accidental change, not tampering by someone who controls that database. No independent or immutable store is used.
- Delivery is a staff attestation. The platform cannot observe that the review body received anything.
- The party rendition copies stored records as they are. It includes internal identifiers such as the officer who opened the offers, which the #42 rule on naming government staff by role would remove. A real disclosure copy needs field-level redaction rules.
- Business-secret marking by tenderers (RHS § 46¹) is not modelled. All of another supplier's records are treated as confidential.
- Court-stage duties, the filing channel, signature requirements and retention are not implemented. See the research file's review list.
- No reminder or notification is sent as a deadline approaches. The deadline state is visible only when staff look.
- A date set by the review body can be entered only when the request is registered. An extension granted later needs a new request record.

## Sources

- [Research: evidence delivery for procurement reviews](../research/review-evidence-delivery.md)
- [Assumptions: review evidence delivery](../assumptions/review-evidence-delivery.md)
- [#42 transparency decision](https://github.com/JoranBergfeld/procurement-automation/issues/42)
- [#53 follow-up issue](https://github.com/JoranBergfeld/procurement-automation/issues/53)
- Implementation: `procurement-system/src/officer-workspace/evidence-delivery.ts`
