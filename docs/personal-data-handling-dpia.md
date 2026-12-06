# Draft: personal-data and bid handling assessment

**Status:** Draft for [#154](https://github.com/JoranBergfeld/procurement-automation/issues/154),
2026-12-06. Not approved, a legal opinion, a complete GDPR Article 35 assessment,
an Article 30 record, or permission to process real data. The system remains
synthetic-only. The accountable authority, controller, DPO and records owner
are **unknown**. The owner directed engineering to proceed on
[explicit assumptions](assumptions/personal-data-release.md) without waiting
for legal or DPIA review; this is not an approval or a finding that applicable
obligations have been met. Real-data startup still refuses because technical
prerequisites are missing. Do not put personal data, bids, incident transcripts
or confidential evidence in this public repository.

## Intended processing and roles to confirm

The proposed purpose is an officer-led procurement workflow, supplier offer
handling, oversight and audit, with model-assisted proposals and measurement of
effort. A buying entity and supplier representatives would interact with the
workspace. The system could process names, account and organisation identifiers,
roles, communications, signatures, offers, prices and evidence; free text or
attachments could also contain special-category or other sensitive information.
Whether such data is necessary and permitted is unassessed. An identifier or
hash is not automatically anonymous.

The authority must identify each controller and any joint controllers, actual
processors and subprocessors, recipient categories, contact points, lawful
bases and any Article 9 conditions, and relevant procurement duties. Neither
consent nor a public-task basis is assumed. Contracts, instructions, location,
access, incident handling, transfer mechanisms and provider terms for Azure,
Microsoft Foundry, Entra, Fabric and SRE Agent require review for the actual
tenant and configuration. Inform affected people, assess rights requests and
any applicable exemptions, and provide workable access, rectification,
restriction, objection and erasure processes where applicable. These are not
implemented just by documenting them here.

## Processing and data inventory: proposed Article 30 input

This describes code and the synthetic deployment, not verified production
configuration. Periods are **unapproved** unless marked otherwise.

| Processing / purpose | Data subjects and data | Current path, recipients and access | Retention and deletion gap |
|---|---|---|---|
| Sign-in and administration | Officers, supplier representatives and administrators: Entra IDs, roles, session and account data. | Entra sign-in and local principal directory in `src/identity/`; session and identity data may also be processed by the identity provider. Roles and tenant configuration need authority review. | Optional synthetic audit retention cleanup deletes expired local sessions, subject to a global hold. Account, sign-in log and backup periods and subject-rights procedure remain unapproved. |
| Workspace access audit | Entra object ID and role when known, time, coarse method/route, status and keyed pseudonym of the path and `case` query value. | Off by default; `src/identity/privacy-audit.ts` records normal Entra workspace requests under the fixed `security-access-audit` purpose. It excludes request bodies, arbitrary query values and headers. Early guards, sign-in routes, the mock harness and direct store access are not covered. The audit shares the workspace store, with no separately enforced reader restriction or independent tamper protection. | The configurable 180-day default and global hold are unapproved engineering assumptions. Cleanup deletes active audit rows and expired sessions only, not ledger history, backups, replicas, physical copies or provider data. |
| Cases, offers, correspondence, decisions, signatures and audit | Officers, supplier staff and possibly people named in documents; identifiers, communications, bid content, decisions and signatures. | Workspace SQLite; deployed checkpoint copies its image into one Azure SQL row, with temporary local files and backups/replicas. An optional, not-yet-deployed ledger path stores row changes and prior versions and maintains a SQLite cache per replica. Tender-workspace images are isolation for synthetic runs, **not** a security boundary. Supplier/officer routes apply application checks; no real-data security or complete records management is established. | Record classes, legal holds, disposal, backups and access policies unknown; #202 owns per-record retention and isolation for the ledger path. |
| Effort measurement | Officers and supplier representatives: case, subject, declared hours, kind, free-text activity, actor and timestamps. | `src/officer-workspace/effort.ts` stores attributable self-reports and corrections; reporting and Fabric export can include identifiers, effort and source. Self-reports involve no passive behavioural monitoring. #147 adds default-off observed active time (`OBSERVED_EFFORT_ENABLED=true`). Its assumed basis and notice are in [observed-effort monitoring](assumptions/observed-effort-monitoring.md), which is not approval. | Purpose, legal basis, worker consultation where applicable, aggregation, access, re-identification and schedule unresolved; do not treat hours as an employee performance score. |
| Product-agent inference and oversight | People named in user or supplier inputs; content can include personal data and confidential procurement material. | `src/agent-runtime/runtime.ts` renders the input into messages; `inference.ts` sends them to configured Foundry over HTTPS using Entra. The agent record stores input/output hashes, model binding, requester, output, proposals, policy, usage and timings; proposals require human approval before application. Raw prompts are not stored by that run record; outputs and proposals are. Provider processing, abuse monitoring, transient storage, support access and model residency are **not verified** here. | Define which inputs/outputs and decision records are necessary, their classified store and deletion including provider copies. #160 owns deployment/residency remediation and verification. |
| Operational telemetry and console logs | Potentially any person represented in a request or accidentally printed content. | Explicit Application Insights spans use bounded route/agent categories, no request bodies, query strings or model content; ingestion uses managed identity. Container Apps diagnostic settings also send **allLogs**, including console logs, to Log Analytics. The source-side safeguards do not prove all logs are free of sensitive data. | App Insights config specifies 30 days for synthetic telemetry; workspace and service-specific retention, backups, deletion and deployed configuration need verification. This is not a procurement records schedule. |
| SRE investigations and issue reporting | Anyone whose data reaches accessible logs; incident participants. | The SRE Agent has Log Analytics Reader/Monitoring Reader and can query Application Insights **and container console logs**; query results may be sent to its model and quoted in threads. Its own telemetry and threads form further copies. Issue writing to this public repository is planned but token connection was pending in the cited decision. Sanitisation is a requirement, not proof it will always work. | Real alerts and data require separate approval, minimised log access, redaction controls, provider/region review, retention and deletion for logs, threads and issues. Public GitHub is not an authorised destination for personal or bid data. |
| Evidence and reports | Participants and individuals in evidence, agent output, timestamps and effort records. | Synthetic campaigns use a dedicated OCI registry; synthetic evidence can contain offer content and model transcripts. Fabric receives rebuildable synthetic observations, including subject and source fields, not just aggregates. CI pulls evidence and publishes content-free results by design. | Registry evidence has no enforced retention/WORM lock; Fabric copies, exports, access and deletion need a real-data design. Do not use the synthetic pipeline or public artifacts for real evidence. |

Sources: [`effort.ts`](../procurement-system/src/officer-workspace/effort.ts),
[`fabric-kpis.ts`](../procurement-system/src/reporting/fabric-kpis.ts),
[`checkpoint.ts`](../procurement-system/src/storage/checkpoint.ts),
[`region.bicep`](../procurement-system/infrastructure/modules/region.bicep),
[monitoring decision](decisions/application-insights-and-alerts.md),
[SRE decision](decisions/sre-agent-incident-reporting.md),
[evidence store decision](decisions/campaign-evidence-store.md) and
[Foundry runtime](decisions/foundry-agent-runtime.md). Inventory all other
stores, exports, processors and recipients before approval; this is not exhaustive.

## Draft retention schedule for authority completion

No period below is an approved retention setting. An accountable records owner
and class-specific schedule remain unknown. The authority's applicable
Estonian schedule, legal holds, archives transfer, access restrictions,
deletion verification, backups and responsible operator still need
determination. Unknown periods are not permission to retain indefinitely or
to delete potentially required records.

| Record class | Draft trigger and disposition | Period / decision required |
|---|---|---|
| Procurement procedure documents, bids, correspondence, decision rationale, signatures and material transitions | Authority-defined closure/award and records classification; preserve attributable evidence, then transfer or dispose under authorised schedule and holds. | Unknown. For procedures covered by Directive 2014/24/EU Article 84, the research identifies at least three years after award for its specified documentation; applicability and longer Estonian/authority duties need legal review. |
| AI system logs where high-risk duties apply | Relevant log creation; separate access-controlled logs from routine telemetry and procurement evidence. | Classification and applicability unknown. Research identifies at least six months for covered logs under the provider/deployer's control, subject to applicable law; not a universal period. |
| Model prompts and completions, outputs and human decisions | Keep only what is required for a documented purpose, oversight, evidence or law; protect material outputs and approvals with their governing record. | Unknown; no assumption that all raw prompts or completions must be retained. Provider-side processing and deletion need contractual confirmation. |
| Effort reports, corrections and reporting extracts | Define purpose, minimum granularity, closure and access separately from the procurement record. | Unknown; authority and workforce/privacy representatives must review. |
| Accounts, sessions and security logs; App Insights, console logs and SRE threads | Define security and incident purpose, shortest justified period, restricted access and escalation. | The optional synthetic workspace access audit uses an unapproved, configurable 180-day default and expiry-based session cleanup, with a global hold. This does not cover other logs or copies. The synthetic 30-day App Insights setting is not approval for real data; SRE and console copies need separate limits. |
| Evidence artifacts, Fabric extracts, exports and backups | Track copies, holds and deletion/archival across every store, including replicas and disaster recovery. | Unknown; synthetic OCI evidence currently has no retention rule. |

## Preliminary DPIA risk assessment

Severity and likelihood below are **unvalidated qualitative draft judgments**
before real-data controls, not residual-risk acceptance. Reassess using the
authority's methodology, actual deployment and affected-person consultation.

| Risk to people and confidential bids | Initial likelihood / severity | Existing synthetic evidence and real-data work needed |
|---|---|---|
| Unauthorised disclosure or cross-supplier access, including stolen or mis-scoped identities | Possible / high | Entra and route checks exist, but mock/harness and workspace isolation are synthetic. Independently validate identity lifecycle, least privilege, tenant isolation, access audits and incident response. |
| Prompts, outputs or bids reach a global model, provider operations, logs, SRE threads or public GitHub | Possible / high | Sanitised explicit telemetry does not control every console log; SRE can read logs and forward results to its model. Prohibit real data until end-to-end redaction, access, egress, provider and transfer checks pass; #160 handles model SKU and location. |
| Excessive retention, inability to honour rights, or deletion of required evidence | Likely / high | Checkpoint, backups, generated output, OCI and Fabric create copies. Approve a class-specific schedule, holds, data-subject workflows and verified disposal/archival across all copies. |
| Incorrect, biased or unreviewable AI recommendation affects a tenderer | Possible / high | Agent proposals and exact-output approval exist in synthetic workflows. Establish intended purpose, meaningful human oversight and contestability, bias evaluation, disclosure and auditable explanations; #143 owns autonomy. |
| Attributable effort reports become covert workforce monitoring or affect individuals | Possible / high | Source stores self-reported hours with actor, activity and case; reporting can carry identifiers. Decide necessity, access, aggregation and purpose limits with the authority, DPO and affected people/representatives; #147 owns measurement implementation. |
| Lost, altered or unavailable records and insufficient evidentiary integrity | Possible / high | Checkpoint is not the intended production ledger, and OCI is not locked WORM. Qualify authoritative records, backup/restore, integrity and archival; #153 owns the store. |
| Real negotiation or disclosure relies on unreviewed law or inaccurate case facts | Possible / high | Synthetic policy depends on officer-recorded facts and pending legal review; #142 owns legal negotiation constraints. |

Necessity and proportionality, less intrusive alternatives, affected-person
consultation where appropriate, risk ownership, residual risk and any
supervisory-authority consultation remain undetermined. Applicable obligations
and the need for DPO advice or sign-off have not been assessed. Synthetic
engineering can proceed on the explicitly labelled assumptions; neither the
assumptions nor this draft settle those questions.

## AI Act assessment: unresolved

The intended purpose and affected use cases must be classified by qualified
legal/compliance staff against the law and effective dates applicable at
deployment. High-risk status is **not determined**; not every procurement
assistant is automatically high-risk. Assess prohibited practices, provider and
deployer roles, possible Annex III applicability, any required fundamental-rights
assessment, registration, conformity, logging, human oversight, transparency
to bidders and AI-generated content obligations. Record each applicability
decision, rationale, evidence and owner; do not assert any item is inapplicable
without review. The synthetic human approval gate is evidence of a design
control, not a finding of meaningful oversight or legal compliance.

## Release gate and approval worksheet

**The real-data mode does not exist.** `DATA_HANDLING_MODE=real-data`, unknown
values, conflicting synthetic flags, and `NODE_ENV=production` refuse startup.
The owner's direction permits engineering on assumptions without waiting for a
review; it does not make a configuration assertion a legal approval or an
implemented safeguard. Synthetic-only checks cannot detect a real name in an
input, so operators must still prevent real data entering this environment.

The current startup refusal is technical: case-scoped identity and
authorisation (#146) and per-record isolation and retention (#202)
are not implemented. The optional ledger store (#153) is not deployed or cut
over. Model/provider residency (#160), SRE/log boundaries,
rights handling, incident response and human oversight also remain unresolved.
The optional audit addresses only the narrow synthetic path described above.
Do not treat the current checkpoint, assumptions or the absence of a review
gate as permission or readiness for real processing.

| Unresolved assessment item | Accountable reviewer | Status |
|---|---|---|
| DPIA, residual risk and consultation | Authority controller / DPO | Unknown; not reviewed or approved |
| Records schedule and archival/hold procedure | Authority records owner and legal | Unknown; not reviewed or approved |
| AI Act classification and obligations | Authority legal/compliance owner | Unknown; not reviewed or approved |
| Model processing locations and provider terms | Authority privacy/security owner | Unknown; #160 open |
| Real-data release and operation | Accountable authority owner | Unknown; not approved |

## Sources and review

- [#20 research resolution](https://github.com/JoranBergfeld/procurement-automation/issues/20),
  [#23 planning assumptions](https://github.com/JoranBergfeld/procurement-automation/issues/23),
  [records assumptions](assumptions/records-and-retention.md),
  [AI classification assumptions](assumptions/ai-act-classification.md), and
  [negotiation assumptions](assumptions/negotiation-policy.md).
- [GDPR Articles 5, 6, 9, 30 and 35–36](https://eur-lex.europa.eu/eli/reg/2016/679/oj),
  [EU AI Act](https://eur-lex.europa.eu/eli/reg/2024/1689/2026-07-27/eng),
  [Directive 2014/24/EU Article 84](https://eur-lex.europa.eu/legal-content/EN/ALL/?uri=CELEX:32014L0024),
  [Estonian Archives Act](https://www.riigiteataja.ee/et/akt/508042015003) and
  [Archives Rules](https://www.riigiteataja.ee/et/akt/131052017011?leiaKehtiv).
  Links are starting points, not confirmation of current law or applicability.
- Review before any real-data release, after a material change to purpose,
  data, providers, model, access, geographic boundary or legal requirements,
  and on a schedule set by the authority. Review owner and date: **unknown**.
