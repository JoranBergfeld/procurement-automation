# Transparency and audit records

**Status:** implemented for synthetic mode only: scoped supplier records, internal cited summaries and staff-released evidence packages. [Real mode](../../README.md#operating-modes) is under construction and refused at startup, and legal validation, independent assurance and production retention remain open.

## Why this domain

A buying entity must be able to explain what happened without exposing another
supplier's confidential information. A supplier needs its own record, an internal
reviewer needs applicable decision evidence, and a review body needs records
delivered through an authorised procedure. Those are different audiences, not
three permissions on a universal public log.

The [transparency decision #42](https://github.com/JoranBergfeld/procurement-automation/issues/42)
requires attributable supplier activity, corrections, scoped downloads and
explicit uncertainty. It keeps courts and review bodies outside the tenant:
internal staff retrieve and deliver required evidence. This is a settled design
direction, not a finding that the implementation complies with procurement law.

The [specification #57](https://github.com/JoranBergfeld/procurement-automation/issues/57)
also distinguishes audit evidence from rebuildable analytics. A delayed report
must not prevent a reviewer from obtaining authoritative records, and a model
summary must not become the evidence for its own assertions.

## What this domain really is

An **Audit record**, in the [glossary](../../GLOSSARY.md), is the applicable,
attributable evidence of what happened and what decisions were taken in a
procurement or call-off. The implementation exposes three narrower products:

| Surface | Audience | What it actually provides |
| --- | --- | --- |
| Supplier record | Currently authorised supplier representative or supplier agent | Own submissions and correspondence, or fixed transparency fixtures, with scope, as-of time and integrity/completeness labels. |
| Audit & Transparency agent | Authorised internal staff | Human-approved extractive citations from case events and completed agent runs; not a legal conclusion or a complete Audit record. |
| Review evidence package | Assigned internal assembler and release approver | A snapshot of selected authoritative workspace records, with a manifest and two export renditions for staff delivery outside the platform. |

A fourth, supporting surface is a case-scoped transparency trace: it records
the exact bodies served or refused by the transparency routes. It is evidence
of those responses within the application's own trust boundary, not an
independently retained log of every supplier interaction.

The [event-model decision #15](https://github.com/JoranBergfeld/procurement-automation/issues/15)
describes a broader provenance-aware model with linked corrections and contested
observations. The current supplier projection is not that entire model: ordinary
records join submissions, questions and received clarifications; fixed case A
contains an original/correction pair. Neither is a universal audit checklist.

Access administration belongs to [identity, access and privacy](identity-access-privacy.md).
Offer versions and decisions belong to [offers, review and award](offers-review-award.md).
Durability, ledger verification and retention mechanisms belong to
[ledger and evidence](ledger-and-evidence.md); they must not be inferred from a
successful transparency download.

## Flow

```mermaid
flowchart TD
  R["Supplier representative"] --> P["Portal record or timeline"]
  A["Supplier agent"] --> G["Gateway record"]
  P --> C["Check identity, case membership and current permission"]
  G --> C
  C -->|Denied| D["Return scoped denial"]
  C -->|Allowed| V["Project own record"]
  V --> S["Return record with scope and as-of"]
  D --> L["Log exact response body"]
  S --> L
  L --> T["Scoped internal auditor reads trace"]
  O["Disclosure officer"] --> Q["Named synthetic policy"]
  Q -->|Supported| N["Record fictional name disclosure"]
  Q -->|Uncertain| E["Record Human escalation"]
  N --> V
```

The supported disclosure is deliberately narrow: it adds one fictional
supplier name to the other supplier's record, not its identifier or private
content. An uncertain request returns an escalation instead of disclosing.

```mermaid
flowchart LR
  C["Case events and completed agent runs"] --> M["Model selects exact citations"]
  M --> V["Schema and citation validation"]
  V --> P["Internal proposal"]
  P --> H["Human approves exact output hash"]
  H --> R["Recheck citations and runtime gates"]
  R --> S["Store separate internal publication"]
```

```mermaid
flowchart TD
  R["Staff register review request and deadline"] --> A["Assemble authoritative record snapshot"]
  A --> M["Hash items, renditions and manifest"]
  M --> H["Separate human release approver"]
  H -->|Records changed| X["Mark stale and reassemble"]
  X --> A
  H -->|Approved exact manifest| E["Export released rendition"]
  E --> F["Staff file through external channel"]
  F --> D["Staff attest delivery date and channel"]
  D --> T["Auditor reads request hash chain"]
```

The last diagram describes staff work, not a platform integration with a court
or review body. Export is observed by the application; external receipt is not.

## Technical architecture

The components are TypeScript application code using `node:sqlite`.
[Workspace initialisation](../../procurement-system/src/storage/initialize.ts)
creates their tables, and the
[officer server](../../procurement-system/src/officer-workspace/server.ts)
dispatches requests through the workspace store.

| Component | Key files and responsibility |
| --- | --- |
| Supplier records and disclosure trace | [transparency.ts](../../procurement-system/src/officer-workspace/transparency.ts): projects records, checks scope, records disclosure/escalation decisions and logs responses. |
| Internal summary HTTP boundary | [audit-agent.ts](../../procurement-system/src/officer-workspace/audit-agent.ts): checks case read/approval authority and handles run, decision and publication requests. |
| Extractive summary agent | [audit-transparency.ts](../../procurement-system/src/agents/audit-transparency.ts): reads evidence, validates exact citations and applies internal publication. |
| Review package procedure | [evidence-delivery.ts](../../procurement-system/src/officer-workspace/evidence-delivery.ts): registration, assembly, release, export, delivery attestation and request audit trail. |
| Source event protection | [escalation.ts](../../procurement-system/src/officer-workspace/escalation.ts): defines `case_events` and triggers refusing event updates/deletes. |
| Campaign observation | [campaign/scenarios/transparency.ts](../../procurement-system/src/campaign/scenarios/transparency.ts): drives TRANS-001/002 and reads delivered evidence through non-acting observer identities. |

`transparency_disclosures`, `transparency_escalations`,
`transparency_deliveries`, `transparency_evidence_requests` and
`transparency_review_requests` support the synthetic transparency slice.
`audit_transparency_publications` is separate from the source `case_events`
and `agent_runs`. Review delivery uses `evidence_delivery_requests`,
`evidence_delivery_packages` and append-only `evidence_delivery_events`.
These stores have different purposes; the response log is not the package
hash chain, and neither is an independently verified ledger digest.

The main HTTP interfaces are:

| Interface | Boundary |
| --- | --- |
| `/supplier/cases/<case>/record`, `/record/download`, `/timeline` | Representative-only portal access with current `view-timeline` authority. |
| `/gateway/v1/cases/<case>/record` | Supplier-scoped gateway access with member and action authorisation; an explicit different `supplier` query is refused. |
| `/audit/transparency/<case>` and `/trace` | Fixed, separately scoped reviewer and auditor identities respectively. |
| `/officer/transparency/case-t/disclosure` | Fixed disclosure-officer write boundary; records supervisor can read its queue. |
| `/cases/<case>/audit-agent` and `/<run>/decision`, `/<run>/publish` | Internal case authority, with approval permission required for POST. |
| `/evidence-delivery/requests` and `/packages/<id>/decision`, `/export` | Three fixed internal roles on the synthetic review case, not external tenant access. |

The transparency gateway handler checks a mock member token; this is not proof
of real X-Road registration or transport qualification. The product's signed
gateway and isolated fixture harness are explained in
[supplier agents and X-Road](supplier-agents-and-xroad.md).

The [runtime guard](../../procurement-system/src/officer-workspace/runtime-guard.ts)
refuses `DATA_HANDLING_MODE=real-data` and a real RIA connection. Local storage
uses a serialised SQLite workspace; the shared
[store interface](../../procurement-system/src/storage/workspace.ts) also
recognises Azure SQL checkpoint and ledger modes. Those deployment/persistence
choices are covered by [deployment and operations](deployment-and-operations.md)
and [ledger and evidence](ledger-and-evidence.md), not supplied by these routes.

For the internal summary, Azure Container Apps runs application agents and
Azure AI Foundry supplies inference only. There is no Foundry-hosted audit
agent, thread or evidence store. The
[runtime decision](../decisions/foundry-agent-runtime.md) records the synthetic
implementation and remaining production qualification gaps; shared approval,
policy and version-pinning behaviour is described in [agent runtime](agent-runtime.md).

## Deep dives

### 1. Scoped records and evidence of what was actually shown

`record()` in [transparency.ts](../../procurement-system/src/officer-workspace/transparency.ts)
has two fixed fixtures and a normal database-backed projection. Case A hashes
its complete fixture against a baked-in digest; only that full fixture can
report `verified` and `complete`, scoped to `case-a/supplier-a`. Partial
historical reads remain unknown. Case T and ordinary projections always report
unknown integrity and completeness.

Ordinary records query the caller's organisation's `offer_submissions`,
`supplier_questions` and recipient-filtered `common_clarifications`. Submission
events are platform-observed; questions are supplier-reported; government
clarifications use the procurement-officer role. The projection does not infer
unobserved supplier activity or import the entire case event log.

An optional `as_of` filters recorded activity and disclosures. A historical
response states the included record's own cutoff, rather than echoing the
requested instant as proof of coverage. Fixed fixture content is not a general
historical reconstruction of every field.

Every matching supplier-record response logs its body, channel, outcome,
actor and disclosures in force. Protected-evidence retrieval logs its answer
too. The scoped trace can therefore distinguish pre-disclosure and later
responses without regenerating what the supplier supposedly saw.

[End-to-end tests](../../procurement-system/tests/end-to-end/transparency.test.mjs)
compare logged and returned bodies, cross-supplier refusals, historical reads
and the narrow name disclosure. The
[campaign](../../procurement-system/src/campaign/scenarios/transparency.ts)
uses separate readers and internal traces; absent required channel observations
remain unavailable, and conflicting observations are not silently collapsed.
Campaign/oracle ownership belongs to [scenario oracle and campaigns](scenario-oracle-and-campaigns.md).

The [campaign evidence decision](../decisions/transparency-campaign-evidence.md)
awaits owner confirmation. Its
[assumptions](../assumptions/transparency-campaign-evidence.md) explicitly limit
coverage to these logged routes and flag fixture alignment and the meaning of
"initial". The case A original and correction omit actor/source fields; that
fixture choice remains an owner-review question, not universal attribution.
The fixed reviewer retrieval records delivery on retrieval against a seeded
five-calendar-day window; it is not the review-package deadline procedure.

### 2. A model can select evidence, not certify it

[readAuditEvidence()](../../procurement-system/src/agents/audit-transparency.ts)
reads case events by `recording_time` and agent runs by `completed_at`, within
one case and cutoff. It supplies scalar fields and scalar payload fields, not
all nested evidence or other audit stores.

Each summary claim is exactly `{ entryId, field, value }`. The validator
requires that value to match a stored field. The only anomaly kinds are a
`policy-action-blocked` case event and a `failed` agent run: review signals,
not findings of wrongdoing. Schema constants force both integrity and
completeness to `unknown`; unrestricted narrative and legal conclusions are
not accepted.

An authorised human must approve the exact output hash through the shared
runtime. Publication then rechecks case/agent scope, schema and citations
against the original cutoff before applying the proposal. It inserts a
separate publication and leaves the source events unchanged. It does not
change supplier disclosures or release an external evidence package.

[Agent tests](../../procurement-system/tests/agent-runtime/audit-transparency.test.mjs)
cover fabricated and cross-case citations, unsupported anomaly claims, stale
approval hashes and cited evidence changed behind the database triggers.
An empty anomaly list cannot establish completeness, integrity or
Agent qualification; the summary is advisory.

### 3. Release binds a snapshot; delivery remains staff-attested

[evidence-delivery.ts](../../procurement-system/src/officer-workspace/evidence-delivery.ts)
collects procedure/rubric records, offers and submissions, submitted evidence,
offer reviews, supplier questions, common clarifications and award records.
It excludes analytics, agent summaries and runs; it also omits case events,
Case limits, access records and escalations, so completeness remains unknown.
Award collection is explicitly tied to `SYN-REVIEW-001` because those award
tables lack a tender column.

Assembly computes SHA-256 over recursively key-sorted JSON: one hash per
record, one per rendition and one for the manifest. A distinct release
approver approves the exact manifest hash. Changed source records make an
approval attempt stale; stored-content mismatch blocks release/export.
After release, later corrections do not rewrite the package: export reports
source changes within the selected rendition's scope.

The review-body copy includes all collected items. The party copy includes
common procedure items and the applicant's own scope, with a filtered manifest
extract and a withheld statement that names no other supplier or count.
This is record-level filtering, not complete field-level redaction: internal
staff identifiers can remain in included records.

The versioned synthetic deadline policy computes three working days for a
written response, two for additional evidence and one for a suspension
position. An entered ordered date and basis override calculation; court
requests require them. There are no deadline notifications or later extension
edits. Late delivery is recorded, not blocked. Staff enter the filing date and
channel after release; the application does not verify external receipt.

Per-request events link previous hashes and have update/delete-denying
triggers. Their integrity response explicitly says
`same-application-hash-chain-not-independent`.
[Package tests](../../procurement-system/tests/end-to-end/evidence-delivery.test.mjs)
exercise scope, manifests, separate release authority, stale snapshots and
timely/late staff attestations.

The [delivery decision](../decisions/review-evidence-delivery.md) was made under
delegation and awaits owner/legal review. Its
[research](../research/review-evidence-delivery.md) read statutory terms in the
wording valid through 31 December 2026, but not court-stage rules, signature
requirements or filing channels. Holiday/start-day counting, confidentiality
defaults and evidential value are
[unvalidated assumptions](../assumptions/review-evidence-delivery.md).
The [records and retention assumption](../assumptions/records-and-retention.md)
also remains pending owner ratification: no universal retention period or
real-data erasure guarantee is established here.
