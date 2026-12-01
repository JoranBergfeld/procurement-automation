# Azure deployment envelope

**Status:** Completed planning decision. This record consolidates the decisions in
[#24](https://github.com/JoranBergfeld/procurement-automation/issues/24); candidates
and targets are not proof of service eligibility, residency, recovery or
availability. The qualification and controlled-implementation gates below remain
open. No Azure environment inspection or deployment is in scope.

## Regions and data boundary

- Sweden Central is the primary region; West Europe is the warm-standby
  candidate. The procurement-content boundary is the EU Data Boundary,
  including EU and EFTA countries.
- Sweden South may hold service-managed geo-replicated copies. It is Sweden
  Central's paired region; choosing West Europe as standby does not move those
  copies there.
- Permit North Europe (Ireland) as the service-managed paired location for West
  Europe SQL GZRS backups, including after failover. It is within the accepted
  boundary but is not the application standby. The final per-replica backup
  settings and service behavior remain to be qualified.
- Qualify each service's processing, storage, backup, replication, diagnostics
  and support-access locations. A resource's region label alone is insufficient.
  Procurement data, including public records, must not be processed before the
  relevant locations are qualified unless a specific exception is approved.
  Synthetic, non-sensitive data may be considered separately.
- Document any proposed transfer or support-access exception and obtain the
  appropriate review and approval. The boundary decision is not a blanket
  approval of exceptions.
- Microsoft documents that personnel outside the boundary may remotely access
  data stored inside it. Prefer Customer Lockbox for customer approval where
  supported. It requires a qualifying support plan and has service and
  emergency/security exclusions; it does not prove that all remote access is
  controlled. Qualify and explicitly approve any uncovered exception.

## Runtime, inference and supporting services

- Use Azure Container Apps (ACA), with private application ingress in an
  enterprise landing-zone spoke. A supplier-facing X-Road Security Server is
  outside the app ingress and uses approved private networking. A clearly
  labelled simulated adapter is acceptable for the demonstration if approved
  X-Road test connectivity is unavailable; it does not prove interoperability.
- Prefer a zone-redundant ACA environment where supported, subject to quota and
  cost qualification. Apps requiring zone resilience should have at least two
  replicas; others may scale down as appropriate. Regional recovery is separate.
- Use EU Data Zone Standard as the initial inference deployment candidate, with
  GPT-6.1 Sol version `2026-09-29` as a candidate in both regions. Availability,
  capacity, residency, security, cost and performance are not established.
  Global inference is excluded. Standard is best effort, not reserved capacity;
  accept that risk rather than selecting provisioned throughput for now. A
  full-load quota or target does not prove capacity or the availability target.
- Strongly prefer one model across procurement-agent roles. Evaluate and approve
  model-version changes before use; an unavoidable automatic upgrade is a
  qualification gap. If the selected model is unavailable in both regions,
  pause AI-dependent actions rather than automatically changing models.
- Prefer stateless inference where supported and keep application state and
  evidence in the designated stores. Qualify any Foundry-managed stateful
  feature separately. Plan to use Microsoft's default abuse monitoring, subject
  to confirming its data handling and obtaining the procurement authority's
  approval before procurement data is used. It is distinct from application
  logging: prompts, responses and bid content are excluded from operational logs
  by default.
- Azure SQL Database with Ledger is authoritative for accepted events and
  workflow state. Required evidence is durably stored and linked before ledger
  acceptance. Missing required evidence or unavailable required verification
  blocks the affected action.
- Fabric is conditional, rebuildable analytics, not the authoritative workflow
  or evidence store. Its tenant-home-region boundary and service-level residency
  need qualification. Do not enable OneLake DR without verifying its support
  and data locations.
- The provisional supporting inventory includes private routing and DNS,
  Container Registry, Key Vault, content-free Monitor and Log Analytics, and
  Entra and managed identities. Each has separate residency and service
  qualifications.
- Prefer one Premium Azure Container Registry with a West Europe geo-replica
  for standby images. Geo-replication is asynchronous, and Premium is required
  for geo-replication and Private Link. Qualify image availability, networking,
  residency and cost; predeployment alone does not ensure replacement replicas
  can pull images during an outage.
- Use a separate West Europe Key Vault for standby and maintain the keys,
  secrets and certificates needed for recovery there. Its service-managed pair
  may be North Europe. Microsoft's paired-region failover for the Sweden
  Central vault is best effort and can take several hours. Secure
  synchronization, compatibility, rotation, access and cost remain open.

## X-Road regional recovery

- Pursue two separately registered Security Servers as the recovery candidate,
  one in Sweden Central and one in West Europe, configured for the same
  relevant X-Road member and subsystem where permitted. Prefer that the
  procurement system's organisation owns these application-side servers;
  whether operations are delegated remains open. Do not assume control of a
  supplier's own server. Both locations and registrations require qualification
  and any necessary approvals.
- The application normally uses the primary server via approved private
  networking. After an authorised regional switchover, switch its client-side
  connection to the standby server. X-Road's routing between multiple
  registered service-provider servers, where applicable, is separate from
  selecting the application's outgoing connection; automatic end-to-end
  failover is not established.
- Qualify applicable RIA hosting rules and permissions, registrations,
  certificates, key protection, connectivity, configuration and failover
  behavior. Research in
  [#21](https://github.com/JoranBergfeld/procurement-automation/issues/21)
  cites a default of hosting Security Servers under Estonian jurisdiction,
  with RIA permission and at least biennial independent audits for foreign
  hosting. RIA also describes coordination for information systems deployed
  outside Estonia. Confirm the rules and approvals for the actual server,
  member and hosting arrangement; neither regional server is approved by this
  decision. Configuration backup or clustering does not by itself replicate
  the Security Server message log. Determine retention, recovery and whether
  those logs are required supporting evidence; the working-hours 15-minute
  recovery target remains unproven for any such required logs.
- **Planning assumption:** Estonia-only hosting is not an absolute design
  constraint because permission for the proposed foreign-hosted servers may be
  obtainable. This is not an assertion that permission has been granted or
  that the ordinary Estonian-jurisdiction requirement does not apply.
  Consider Azure Local on infrastructure physically in Estonia as a fallback
  if foreign hosting cannot be approved. The physical location, ownership,
  X-Road software and platform support, secure connectivity from both Azure
  regions, management-plane residency, failure domains, cost, recovery and RIA
  acceptance need qualification. Azure Local alone does not establish
  regulatory compliance or two-server regional recovery.
- The MCP/A2A-to-X-Road REST adapter is a separate, unproven integration
  candidate; ownership of a Security Server is not a protocol prerequisite.
  Its detailed design, operation, identity boundaries and compatibility need
  a later design discussion and controlled qualification.

## Documented residency evidence

These are public service-level statements reviewed on 2026-11-30, not a check
of an existing tenant or proof that this complete design qualifies.

| Component | Documented behavior | Remaining qualification |
| --- | --- | --- |
| ACA | Microsoft says ACA does not move or store customer data outside the deployed region. | Other services and documented provider access exceptions remain separate. |
| Foundry inference | Deployment-type guidance places EU Data Zone processing in the EU Data Boundary, including EFTA; the model privacy page describes processing in EU member nations for an EU-hosted resource. | Resolve the different wording for the actual model and feature; check storage, abuse monitoring and exceptions separately. |
| Blob and SQL backups | The design's proposed GZRS copies use Sweden Central's paired Sweden South; the SQL secondary is separately placed in West Europe. | Confirm selected service support, replication and recovery behavior. A storage location is not proof of processing or access location. |
| Container Registry | Microsoft says registry data is stored in its region and may also be stored in its pair; configured geo-replicas add selected regions. | Qualify storage and metadata locations for both replicas and keep procurement content and secrets out of images. |
| Key Vault | Microsoft describes in-region replication and replication to the paired region when the pair is in the same geography. | Confirm the selected vault and key-service behavior, including the paired location and recovery path. |
| Fabric | Multi-Geo capacity stores workspace content in the capacity region, while some tenant metadata remains in the home region. | Qualification remains conditional on the home-region boundary and selected features; no existing tenant inspection is in scope. |
| Monitor and Log Analytics | Microsoft documents geo-aligned Log Analytics and regional alert workflows; Application Change Analysis is described as globally processed. | Keep procurement content out of logs and alerts, qualify selected monitoring components and avoid assuming every feature stays in-region. |
| Identity and support | Microsoft describes non-regional services and limited boundary-wide transfers, including controlled remote access. | Qualify Entra, diagnostics, support and access exceptions individually. Customer Lockbox is not universal. |

## Availability and recovery objectives

- **Working hours:** Monday to Friday, 08:00-18:00 Estonian local time,
  including public holidays and other days off. Review this calendar later if
  needed. Leave the application available on a best-effort basis outside
  working hours rather than scheduling an after-hours shutdown.
- **Availability:** provisionally 99% of working hours in each calendar month
  for the core procurement workflow, including required SQL, evidence, AI and
  external dependencies. Optional analytics are excluded. Planned maintenance
  during working hours counts as downtime. A simulated X-Road adapter measures
  only the simulated path.
- Plan lightweight synthetic core-workflow checks every five minutes during
  working hours using non-sensitive data, supplemented by incident records.
  Identify test observations as synthetic, exclude them from procurement KPIs,
  and avoid supplier-facing or real procurement side effects. Sampling can
  miss short outages. Report missing monitoring data as unknown, not available,
  and report observation coverage. If gaps could change whether the target was
  met, mark it unverified. Check coverage, cost and monthly calculation remain
  open.
- **Recovery point:** provisionally at most 15 minutes during working hours,
  covering accepted procurement records, supporting evidence readable and
  tamper-resistant in West Europe, and SQL Ledger digests. Outside working
  hours recovery is best effort with no numerical target; record losses. Aim to
  meet the target from the start of working hours, including changes made
  outside those hours; prepare beforehand and alert if catch-up fails.
- Warn an operator when replication lag or completed-digest age reaches ten
  minutes during working hours. Define the metrics and idle/no-new-transaction
  behavior; missing or unknown monitoring needs its own alert. A warning does
  not prevent a breach. Send alerts when they occur, including outside working
  hours; notification does not establish an on-call arrangement or response time.
- Plan independent monitoring and alerting in West Europe so that a Sweden
  Central outage does not by itself silence standby monitoring or alerts.
  Qualify how the standby detects primary failures, routes notifications and
  measures coverage, including common network, identity and delivery
  dependencies. Keep procurement content out of operational logs and alerts.
  The specific workspace arrangement and cross-region alert behavior remain
  open; Log Analytics workspace replication alone does not replicate alert rules.
- **Recovery time:** provisionally four hours end to end for the demonstration,
  measured from the outage through restoration and including the human decision.
  The user accepts that a single four-hour working-hours outage can cause the
  monthly availability target to be missed.
- An authorised human initiates failover and failback. If lag exceeds the
  working-hours RPO or is unknown during an outage, failover requires an
  authorised business owner's explicit, recorded acceptance of possible data
  loss; otherwise wait, even if the RTO is missed. Outside working hours,
  require the same approval whenever loss is possible or unknown, even though
  there is no numerical RPO.
- These are planning targets, not an SLA or demonstrated guarantee. Do not
  combine independent provider SLAs into an end-to-end guarantee. If the design
  cannot substantiate the targets, redesign or obtain an explicit business
  decision; incident-time risk acceptance does not replace that design gate.

## SQL and regional standby

- Provisionally use Business Critical SQL Database for both the primary and
  matching secondary. Prefer a failover group from Sweden Central to West
  Europe with customer-initiated failover. Confirm whether the documented
  Business Critical geo-replication RPO/RTO SLA covers the actual configuration.
- If that SLA coverage cannot be confirmed, prefer direct active
  geo-replication, provided controlled application-managed endpoint switching
  and idempotent retries are acceptable and achievable. Stable failover-group
  listeners are not mandatory in that case.
- Pre-deploy application/runtime, SQL and same-model inference capacity in
  West Europe for the full expected procurement load. Service capacity,
  readiness and cost remain unverified and unestimated.
- Prefer a license-free disaster-recovery SQL standby if licensing eligibility
  and compatibility with the final design, monitoring, recovery drills and
  digest guard are confirmed. It cannot serve normal read workloads, and
  compute and storage remain billable.
- Prefer GZRS SQL backups, subject to support and cost. Their geo-copy is in
  Sweden South, separate from the West Europe SQL secondary. Human-controlled
  failback follows synchronization of the new writer and evidence path.

## Procurement evidence

- Provisionally prefer a GZRS evidence account with block blobs and Geo
  Priority Replication to Sweden South. This does not by itself make evidence
  readable in West Europe or prove a 15-minute recovery point.
- Prefer managed object replication with priority replication to a West Europe
  evidence account. It is asynchronous; Microsoft's 15-minute commitment
  applies to 99% of eligible objects, not every object or the end-to-end
  workflow. Priority replication carries additional charges and billing
  continues for 30 days after disabling it.
- The West Europe destination needs its own qualified tamper-resistant policy;
  do not assume the source policy is propagated. Microsoft notes that
  destination immutability can prevent replication of updates or deletes.
  Qualify the exact permitted operations and retention configuration.
- If the evidence copy exceeds 15 minutes' lag during working hours, alert an
  operator and make the risk visible, but do not automatically pause new work
  solely due to lag. Required-evidence and verification guards still apply.
- Prefer disabling the object-replication rule during authorised switchover so
  new evidence can be written to the West Europe destination container. Qualify
  incomplete replication, immutable destination behavior, reverse replication,
  synchronization and failback. Customer-managed storage failover is not
  supported for accounts while they participate in an object replication
  policy; do not assume both mechanisms can run together unchanged.
- Evidence after recovery must be tamper-resistant. Defer locking a retention
  policy until classification, retention and deletion obligations are known.
  An unlocked policy is not proof of compliant immutable audit retention. The
  separate [evidence-consistency investigation](https://github.com/JoranBergfeld/procurement-automation/issues/28)
  remains outside this map.

## SQL Ledger digests

- Keep digests inside the 15-minute working-hours recovery/integrity target.
  The closed [research ticket](https://github.com/JoranBergfeld/procurement-automation/issues/29)
  found no documented SLA-backed end-to-end solution. Research closure does not
  prove feasibility. Automatic Blob digests and their append-write pattern
  must not be assumed covered by block-blob priority replication.
- Prefer a custom exporter writing each digest as an immutable block blob to
  separate digest accounts in Sweden Central and West Europe. Normally both
  writes must succeed before the digest is complete. Retry failed writes and
  alert an operator; do not automatically stop procurement solely for a
  failed write. Actions requiring unavailable ledger verification remain
  blocked. Neither cost nor the dual-write guarantee has been demonstrated.
- Use the custom exporter instead of maintaining SQL's automatic digest storage
  as an additional fallback. This supersedes the earlier automatic-storage
  preference and does not provide an equivalent service guarantee.
- Use LRS as the cost-conscious candidate for each regional digest account.
  Separate regional copies do not prove availability or the RPO; a zone
  failure can make one copy unavailable. SQL's automatic-digest LRS limitation
  must not be confused with the custom block-blob path, whose support and
  immutable recovery behavior still require qualification.
- Candidate sequence: generate a digest on the primary, wait for the intended
  West Europe SQL secondary to acknowledge replication, then write both copies.
  Microsoft documents the wait for transactions committed before the call, but
  manual digest coverage, concurrent transactions, block semantics, timeouts,
  topology changes and final configuration compatibility require proof.
- For the candidate export protocol, identify a digest by database incarnation
  and block, and write its exact bytes as a new immutable block blob in each
  account. Retries must not overwrite an existing digest; detect mismatched
  contents and alert rather than treating them as success. Track partial
  completion without logging procurement content.
- If only one write succeeds, retry the same digest from the surviving copy.
  If neither succeeds, retry or generate a new digest under the same guard.
  After a topology change, do not assume an in-flight guard or partial write
  remains valid. The precise state tracking, fencing and error handling need
  implementation design and testing.
- Attempt an export every five minutes during working hours and every 30 minutes
  outside them. Prepare and catch up before opening. The after-hours cadence is
  not a 30-minute RPO; the schedule, retries, replication and writes together
  have not been shown to satisfy the 15-minute working-hours target.
- During a Sweden Central outage, temporarily accept one immutable West Europe
  copy, record reduced resilience, and backfill the other copy when available.
  If the SQL secondary is unavailable after failover, temporarily permit digest
  generation on the active database without secondary acknowledgement. Restore
  the guard when a suitable secondary returns. A second failure can lose the
  sole copy or unreplicated data.
- If West Europe is unavailable while Sweden Central remains the primary,
  wait and alert instead of generating primary-only digests that might not
  match a later failover. The digest objective may be missed until the
  secondary recovers.
- For an action requiring ledger verification after failover, use compatible
  trusted surviving digests. If verification is unavailable or fails, block
  that action; generating a fresh digest alone is not proof of earlier history.
  Select and verify applicable digests and complete any backfill without
  modifying protected copies. This does not impose a full evidence rescan.
- This map must specify the custom path and its unresolved service evidence.
  The later controlled implementation must empirically demonstrate the digest
  recovery/integrity target before procurement data is processed. Verification,
  failure handling, immutability and recovery are not proven by this record.

## Open qualification and scope

- Establish service-specific residency and documented exceptions, model/version
  availability and controlled upgrades, SQL SLA applicability and licensing,
  evidence immutability and replication behavior, and digest-path feasibility.
  Capture uncovered paths as residual risks.
- Specify the digest export and backfill protocol, opening catch-up, alerting,
  verification and failure behavior; qualify evidence failover and failback;
  define availability measurement and unknown periods. Qualify both X-Road
  servers and their message-log recovery. Controlled implementation testing
  follows this map.
- Retention and deletion obligations must be established before locking
  immutability policies. Costs, capacity and production readiness remain open;
  a cost estimate is not a prerequisite to accepting the service design.
- The future demonstration is planned in the user's own tenant, using public
  procurement data where appropriate and synthetic data when needed. Public
  data still requires rights, privacy and handling review. Usage limits and
  cost alerts must be in place before it runs; they do not guarantee an exact
  monetary cap.
- Existing-environment inspection or validation, including tenant,
  subscription, provider registration, policy, quota and landing-zone
  networking checks, and preflight hooks are outside this map. Azure Developer
  CLI remains a future deployment-tool choice; no hooks are specified here.

## Sources

- [Decision and discussion](https://github.com/JoranBergfeld/procurement-automation/issues/24);
  [SQL Ledger digest research](https://github.com/JoranBergfeld/procurement-automation/blob/research/ledger-digest-rpo/docs/research/ledger-digest-rpo.md);
  [measurement architecture](https://github.com/JoranBergfeld/procurement-automation/issues/17).
- Microsoft: [EU Data Boundary](https://learn.microsoft.com/en-us/privacy/eudb/eu-data-boundary-learn),
  [boundary-wide transfers](https://learn.microsoft.com/en-us/privacy/eudb/eu-data-boundary-transfers-for-all-services),
  [non-regional services and monitoring](https://learn.microsoft.com/en-us/privacy/eudb/eu-data-boundary-configure-azure-nonregional-services),
  [Azure Customer Lockbox](https://learn.microsoft.com/en-us/azure/security/fundamentals/customer-lockbox-overview),
  [region pairs](https://learn.microsoft.com/en-us/azure/reliability/regions-paired),
  [ACA FAQ](https://learn.microsoft.com/en-us/azure/container-apps/faq),
  [registry geo-replication](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-geo-replication),
  [registry private endpoints](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-private-endpoints),
  [registry storage](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-storage),
  [Key Vault reliability](https://learn.microsoft.com/en-us/azure/reliability/reliability-key-vault),
  [Fabric Multi-Geo](https://learn.microsoft.com/en-us/fabric/admin/service-admin-premium-multi-geo),
  [Foundry deployment types](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/deployment-types),
  [Foundry data privacy](https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/openai/data-privacy).
- Microsoft: [SQL business continuity](https://learn.microsoft.com/en-us/azure/azure-sql/database/business-continuity-high-availability-disaster-recover-hadr-overview),
  [SQL automated backups](https://learn.microsoft.com/en-us/azure/azure-sql/database/automated-backups-overview),
  [standby replica](https://learn.microsoft.com/en-us/azure/azure-sql/database/standby-replica-how-to-configure),
  [digest management](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-digest-management),
  [manual digest generation](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sys-sp-generate-database-ledger-digest-transact-sql),
  [replication acknowledgement](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-wait-for-database-copy-sync-transact-sql).
- Microsoft: [object replication](https://learn.microsoft.com/en-us/azure/storage/blobs/object-replication-overview),
  [object replication priority](https://learn.microsoft.com/en-us/azure/storage/blobs/object-replication-priority-replication),
  [geo priority replication](https://learn.microsoft.com/en-us/azure/storage/common/storage-redundancy-priority-replication),
  [immutable storage](https://learn.microsoft.com/en-us/azure/storage/blobs/immutable-storage-overview).
- X-Road: [Security Server user guide](https://docs.x-road.global/7.7.4/Manuals/ug-ss_x-road_6_security_server_user_guide.html),
  [external load-balancer guide](https://docs.x-road.global/Manuals/LoadBalancing/ig-xlb_x-road_external_load_balancer_installation_guide.html);
  RIA: [Security Server clustering](https://abi.ria.ee/xtee/turvaserveri-klasterdamine),
  [X-tee member obligations](https://abi.ria.ee/xtee/x-tee-liikme-kohustused).
- Microsoft: [Azure Local overview](https://learn.microsoft.com/en-us/azure/azure-local/overview),
  [Azure Local VM management](https://learn.microsoft.com/en-us/azure/azure-local/manage/azure-arc-vm-management-overview).
- Microsoft: [Log Analytics workspace replication](https://learn.microsoft.com/en-us/azure/azure-monitor/logs/workspace-replication).
