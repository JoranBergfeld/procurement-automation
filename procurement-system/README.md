# Synthetic case workspace

This is a local demonstration for #82, not a procurement service. Use fictional
data only. It does not publish notices, make legal decisions, authenticate real
people or provide legally valid procurement signatures. The optional
[signed A2A/X-Road prototype](docs/a2a-xroad-profile.md) verifies cryptographic
signatures for synthetic messages only. Mock identities and permissions are fixed in
the application; anyone with local access can impersonate them. The server
binds to loopback only. Do not expose it on a network or use it for real data.

`DATA_HANDLING_MODE` defaults to `synthetic-only`; any other value, including
`real-data`, refuses startup. If set, `SYNTHETIC_ONLY` must be `true` and
`REAL_RIA_CONNECTION` must be `false`, including on loopback. `NODE_ENV=production`
is refused even with Entra sign-in. These checks do not inspect or classify
inputs: operators must not supply real data. Real-data technical controls are
incomplete; see the [draft assessment](../docs/personal-data-handling-dpia.md)
and [unapproved assumptions](../docs/assumptions/personal-data-release.md).

An optional synthetic Entra access audit is **off by default**. Set
`PRIVACY_AUDIT_ENABLED=true` and provide `PRIVACY_AUDIT_HMAC_KEY` as a
cryptographically random 32-byte hexadecimal secret through the environment's
secret management; do not commit it. The audit stores a bounded route/method,
Entra object ID and role when known, status, time and keyed target digest, not
request bodies, cookies, headers or arbitrary query values. Key rotation breaks
target correlation across keys; digests and object IDs are still potentially
personal data.

`PRIVACY_AUDIT_RETENTION_DAYS` defaults to an **unapproved** 180 days (allowed
range 1–3,650); `PRIVACY_AUDIT_RETENTION_HOLD=true` suspends cleanup of both
audit events and expired sessions. Otherwise cleanup runs at startup, hourly
and on audited requests. Disabling the feature also stops its cleanup. This
deletes only rows in the active workspace, not ledger history, backups, replicas,
physical copies, procurement records, telemetry or provider copies. It is not
a records schedule. Early request guards, sign-in routes, the mock harness and direct
database access are not covered; the shared store has no independent audit
access restriction or tamper protection. An incomplete event can have no
status, and a local business mutation is not guaranteed to roll back if its
audit completion fails. None of these settings enables or approves real data.

Entra accounts use generated principals and explicit case assignments. This is
a partial synthetic implementation: unsupported case routes are denied, not
migrated, and the real-data gate remains closed. See the [case-scoped
authorization decision](../docs/decisions/case-scoped-authorization.md) for
the legacy-binding migration, supported routes and remaining work.
The locally injected case-ledger server supports synthetic audit, requirement,
clarification, negotiation and evaluation-agent runs with shared governance
and shared and case-local pause checks. Those checks are not an atomic in-flight
fence; executable Entra case-ledger startup remains refused.

Observed-effort capture is **off by default** in local, test, qualification
and prod-sim environments. Only the exact server setting
`OBSERVED_EFFORT_ENABLED=true` enables it for explicitly authorised synthetic
exercises. When off, workspace pages do not load the tracker and the
observed-effort endpoint refuses submissions; self-reports remain available.
When enabled, the tracker shows a bilingual privacy notice. Its lawful basis,
purpose limits, retention and rights are assumptions recorded in lieu of
DPO/legal review, not approval; see
[observed-effort monitoring](../docs/assumptions/observed-effort-monitoring.md).
Whether or not capture is enabled, the server schedules deletion of observations
older than 12 months at startup and hourly. Case-ledger cleanup records a
retryable historical-key shred request with each deletion; the retention job
deletes the keys later. Cleanup fails rather than losing those requests when
shredding is unavailable. Previously tombstoned history, backups and exports
are not recovered or removed by this change, and objections have no workflow.
Disabling capture does not delete newer observations.

**Scenario approval status (2026-12-05):** The maintainer has accepted all 64
exact scenario versions. The 62 new approval assertions and catalogue were
recorded in the separate [scenario-only commit](https://github.com/JoranBergfeld/procurement-automation/commit/3a7c7e1ef5c3dbf2eec967cf65198ddda4a10974)
and are now included here; they are not authenticated signatures.
Protected oracle custody remains unresolved. Statements below about unapproved
contracts describe the branch and evidence at the time of those exercises.
Approval alone does not establish acceptance, qualification, legal permission
or private held-out secrecy.

With Node.js 24 or later:

Operational monitoring is implemented separately from campaign KPIs:
[Application Insights deployment, queries and alert runbooks](../docs/operations/application-insights.md).
It exports explicitly constructed, payload-free request/run/dependency traces
with managed-identity ingestion. Thresholds and cost controls are provisional;
see the runbook's verification register before claiming live acceptance.

```sh
cd procurement-system
npm ci
npm run typecheck
npm test
WORKSPACE_PROFILE=synthetic npm start
```

For PowerShell, start the synthetic workspace with
`$env:WORKSPACE_PROFILE = 'synthetic'; npm start`. The default `empty` profile
creates schema without fictional cases, identities or grants; it does not
provide a configured synthetic login. A workspace containing recorded
synthetic seeds cannot be reopened as `empty`. Use a separate `CASE_DB` for
an empty workspace, and review the
[migration assumptions](../docs/assumptions/fixture-seed-boundary.md)
before upgrading an existing one. The `test` profile also loads synthetic
seed data and is selected automatically by `npm test`.

The lockfile uses public npm registry URLs. The release Dockerfile pins both
Node base images by digest; Dependabot proposes Docker digest updates weekly.
Pull-request CI checks the pins and builds the image without publishing it.

`npm test` first runs `scripts/prepare-eforms-sdk.mjs`, which downloads the
pinned eForms SDK and SchXslt from Maven Central, verifies their SHA-256 and
compiles the SDK rules into `.eforms-sdk/` (ignored by Git). The first run
needs network access and takes about four minutes; later runs reuse the
result. Run `npm run eforms:prepare` before `npm start` if you have not run
the tests; without the prepared rules every notice validation is inconclusive.
Running a test file directly with `node --test` skips that step, so run
`node scripts/prepare-eforms-sdk.mjs --with-examples` once first; otherwise the
eForms tests and every campaign journey that validates a notice fail.

Open `http://127.0.0.1:3000`, select the fictional officer, and create a
synthetic case. Choose an agent mode or
randomised 50/50 assignment and record the reason. Randomisation is
independent per case and does not by itself establish comparable groups;
manual assignment is not matching. Enter a quantity for agents-off or
randomised assignment. In an agents-off case, prepare and approve the
requirements yourself. The case-scoped agent runtime and supplier gateway
refuse agents for that case. Link each tender that serves a case with
`POST /cases/:ref/workflow-links` so the case's assignment governs it. While
any agents-off case exists, agents are refused on every reference with no
assignment of its own or through a link (`unlinked-workflow`), so a tender
cannot escape an agents-off case by staying unlinked. Run the agents-off arm
with `CAMPAIGN_SCENARIOS=agents-off` or both arms with `comparison`.
Lawfulness and feasibility are assumed, not approved; see the
[decision](../docs/decisions/agents-off-comparison.md) and
[assumptions](../docs/assumptions/agents-off-comparison.md).

For an agent-assisted case, the agent is a
model-driven Requirement Structuring agent (L2) using the shared Foundry
inference runtime; the [autonomy decision](../docs/decisions/agent-autonomy.md)
records the remaining historical prompt-label discrepancy. The case creation
form requests a proposal, not an applied draft. Review its description,
quantity, notice title and uncertainties at
`/cases/<reference>/requirements-agent`; explicitly accept the exact proposal,
then apply it as **unapproved** requirements and notice drafts. Correct the
requirements and explicitly approve the current version. Edits create new
versions, and a later edit requires a new approval.
SQLite stores the synthetic need, versions, decisions and approval attempts in
`cases.sqlite`; set `CASE_DB` to choose another file. This is a local prototype
schema, not the planned production ledger or migration strategy.

## Requirement Structuring agent (#82, #83)

Configure `FOUNDRY_OPENAI_ENDPOINT`, `FOUNDRY_MODEL_DEPLOYMENT`,
`FOUNDRY_MODEL_NAME` and `FOUNDRY_MODEL_VERSION` centrally. For local CLI
authentication with an explicit account scope, configure both
`AZURE_TENANT_ID` and `FOUNDRY_AZURE_SUBSCRIPTION_ID`, and use an isolated
`AZURE_CONFIG_DIR`. Do not set `AZURE_CLIENT_ID` for this local path.
The Azure CLI token request passes `--subscription`; because the CLI rejects
combining that flag with `--tenant`, the runtime additionally rejects tokens
whose `tid` claim is missing, unreadable or different from the configured
tenant. This claim guard is not signature verification; Foundry authenticates
the token. Partial or conflicting local settings fail closed. The existing
managed identity path remains selected when `AZURE_CLIENT_ID` is configured
without a local subscription override.

Inference failure, invalid output and missing notice context produce no
applicable proposal. Policy denial holds the run with an escalation.
Acceptance binds a named human to the exact output hash; application rechecks
policy, pause, current authority, draft versions and publication locks.
Acceptance does not approve requirements or publication. Existing
requirements approval, notice editing/validation and separate human platform
publication gates remain in place; negotiation is not an action of this agent.

### Local notice validation (#83)

The agent and the officer route share one validator,
`src/officer-workspace/notice-validation.ts`. For each validation it generates
an eForms notice (subtype 16, contract notice under Directive 2014/24/EU) from
the synthetic draft and executes the pinned **eForms SDK 1.16.1** against it:
the SDK's XSD schemas and its static Schematron rules. It then applies three
hand-encoded Estonian procedure checks, each citing its provision (RHS §§
45(6), 93 and 125). The pin is `src/eforms/eforms-sdk.lock.json`; the engine
choice and its limits are in
[the decision record](../docs/decisions/eforms-notice-validation.md).

- **failed**: an SDK schema or rule error, or a failed Estonian check. The
  officer page lists each failed rule with the SDK's identifier and text. The
  draft stays editable.
- **inconclusive**: missing context, an unresolved notice subtype, SDK
  artefacts that are absent, altered or could not run, or an Estonian check
  that the encoded rule cannot decide. Never treated as a pass.
- **pass**: every required check ran and passed.

Platform publication needs a pass for the current notice version produced
with the SDK executed, approved current requirements and an authorised human
approver. A pass recorded by the earlier fixture validator no longer counts.

A pass is a local prediction. It is not TED approval, not acceptance by the
public register, not official publication and not proof of legal compliance.
Not checked: the Estonian eForms field matrix (no machine-readable profile
exists), register-side rules, the SDK's dynamic rules, threshold amounts and
publication sequencing. Only the title is editable; the description comes
from the bound requirements version and the remaining notice fields from the
versioned synthetic context. Only subtype 16 is supported; the
`simple-unresolved` context shows the missing-rules path.

The officer case page lists the notice history: every draft, validation,
approval attempt and publication in order, with the notice state after each,
so an earlier failed or inconclusive result stays visible after correction.

Campaign scenarios `notice-001` and `notice-002`
(`src/campaign/scenarios/notice.ts`) perform the NOTICE-001 and NOTICE-002
journeys in scripted and model-driven mode through these routes. Their
observations are read by identities that do not act and judged by the oracle
afterwards; journey completion is not a pass.

`tests/eforms/sdk-conformance.test.mjs` compares the engine with the
validation reports the SDK publishes for its own subtype-16 example notices.
The image builds the rules in a build stage; see the Dockerfile.

The legacy `/cases` request with a `quantity` and without `draft_mode=model`
remains a deterministic fixture for existing scripted journeys, not model
inference. The visible creation form uses the model path. Fake-inference
tests exercise the real officer HTTP surface and the unchanged CASE/NOTICE
contracts, recording contract hashes. They are local scripted evidence, not
model-driven synthetic-user journeys or independently protected qualification
evidence. `qualificationAttemptFromRun` feeds #92 with inconclusive outcome
and qualitative results; neither an agent run nor human draft acceptance
qualifies a release.

`FOUNDRY_LIVE_TEST=1 npm run test:live-foundry` opts into live smoke tests.
Use only authorised synthetic inputs and the approved sandbox scope. The
Requirement Structuring smoke makes no human approval and does not apply or
publish anything; it is inference evidence, not scenario acceptance or
production qualification.

## Foundry Evaluation agent (L2, #96 and #99)

The synthetic award portal at
`/officer/cases/SYN-REVIEW-001/award/portal` now offers **Start Foundry
evaluation** after the authorised officer opens offers. Configure inference
with the central `FOUNDRY_*` environment described in
[the runtime decision](../docs/decisions/foundry-agent-runtime.md).
Without a configured or available model, the review fails visibly and the
officer can perform the existing manual fallback. **Scripted review (no
inference)** remains available for deterministic scenario tests; it is not an
AI agent.

Evaluation implements two bounded tasks on the same `evaluation@1.1.1`
runtime/version pin: supplier-isolated current-offer assessment, and internal
comparison rationale over human-assessed eligible offers. An assessment also
carries an advisory eligibility flag for rubric criterion C1 and an advisory
0 to 5 score for C2. Both are kept verbatim as the agent's original output
(`ai_advice` in the review history), shown apart from the officer's own
assessment, and never exclude a supplier or set a score. The supported
criteria are the existing synthetic specification/price fixture, not an
arbitrary legal rubric. Offer findings cite only that offer's evidence IDs.
Comparison input contains published criteria, human scores, rationales and
evidence IDs, not raw cross-supplier bid content or confidential case limits.
Unknown criteria, malformed output and altered reference scores fail closed.
Rationale correctness still requires human inspection; schema validation is
not assurance that natural-language findings are true.

The portal displays retained AI output separately from human eligibility,
score and award decisions. Approve or reject the exact output hash, then
apply the approved advice; policy and current-input checks run again.
Delayed advice cannot replace a manual review or human correction.
Approved material comparison uncertainty raises an escalation and blocks the
award recommendation until authorised resolution. The existing deterministic
comparison, human award and simulated-signature routes remain authoritative.
These agents never exclude a supplier, change a score, award, sign or negotiate.

The officer API also exposes `POST reviews/agent` (supplier organisation and
offer version) and `POST award/agent` (current comparison ID), relative to the
`/officer/cases/SYN-REVIEW-001` case path. `GET <route>/<run-id>` returns retained output and its hash;
`POST <route>/<run-id>/decision` accepts `decision` and `output_hash`, and
`POST <route>/<run-id>/apply` applies only recorded human approval.
`POST <route>/<run-id>/qualification` accepts `case_id` (REVIEW-001/002 or
AWARD-001/002 respectively), `path` (`scripted` or `synthetic`) and
`contract_hash` from the independent scenario runner. It uses
`qualificationAttemptFromRun`: outcome and qualitative remain inconclusive,
independent completion is false, and cost remains unknown. Supplied scenario
metadata is not itself authenticated approval or correctness evidence.

Fake-inference HTTP tests live in `tests/agent-runtime/evaluation.test.mjs`.
The opt-in `tests/live/evaluation-live.test.mjs` exercises real Foundry
inference with synthetic input; run it with `FOUNDRY_LIVE_TEST=1` and the
approved inference configuration using `node --test
tests/live/evaluation-live.test.mjs`. It is a model smoke check, not a
model-driven synthetic-user journey or release qualification. REVIEW and
AWARD contracts remain unchanged. Protected custody, exact-fixture adapters
and independent evidence are still required for acceptance.

## Bilingual review centre (#101)

Open `/workspace` for the Estonian-first review centre and its English selector.
For the officer journey, first create a fictional case through the existing
`/cases` page; then sign in as the officer on `/workspace`, open that case,
correct its quantity and approve the displayed version. For the supplier
journey, use the existing Amber Pine administrator page to grant the fictional
`supplier-amber-pine` representative both `view-case` and `submit-offer` for
`SYN-LIMIT-001` or `SYN-LIMIT-002`. Sign in as that representative on
`/workspace` and open an assigned draft. Signing records the exact displayed
version and content hash; it is simulated, non-cryptographic, legally invalid
and does **not** by itself submit the offer. Changing the version or content,
or revoking authority, blocks signing. Separately scoped local audit identities can read
`/audit/workspace-signatures/SYN-LIMIT-001` or `SYN-LIMIT-002`. These records
are neither independently protected nor real signatures.

After signing, the same page shows `Esita pakkumus` / `Submit offer` (#93).
It submits through the same offer lifecycle as the supplier API: current
`submit-offer` authority, the submitting actor's own simulated signature
over the signed version and content hash (another actor's signature does not
count), the
pre-selected available evidence, the deadline and the published case limit
are all checked again. The page then reports `Vastu võetud` / `Accepted`,
a retryable failure or `Tagasi lükatud` / `Rejected`, with the attempt ID.
Rejected or failed attempts never replace an accepted offer; a retry is a
new attempt. Secondary confirmation is simulated (set
`SYNTHETIC_SECONDARY_CONFIRMATION=late` or `missing` to see the failure
path) and is not proof of regional durability. Auditors see the attempts in
`/audit/offers/SYN-LIMIT-001` or `SYN-LIMIT-002`.

The UI-001 and UI-002 contracts and their supplier counterparts have maintainer
approval assertions. `tests/browser/journeys.mjs` drives the four journeys
(officer and supplier, Estonian and English) through the real portal in a
headless Chromium-based browser with the keyboard only. The participant is
either scripted or a language model given only a persona, a goal and keyboard
tools. A separate observer runs the axe-core WCAG 2.1 A and AA rules,
accessible-name, visible-focus and 200% / 400% zoom checks on every page
reached and reads the scoped audit exports. `npm test` runs the scripted
journeys and a stand-in model; it finds Chrome, Chromium or Edge by itself (or
use `CHROME_PATH`), skips when none is installed and fails instead when
`REQUIRE_BROWSER=1`. `node tests/browser/run-journeys.mjs --mode
scripted|model-driven --evidence-dir <dir>` keeps the trace, screens and the
observations for `python -m oracle.campaign --campaign UIJOURNEYS`; a real
model-driven run needs the campaign's `CAMPAIGN_MODEL_*` settings. The
pipeline runs the scripted journeys and the oracle step in
`.github/workflows/workspace-accessibility-journey.yml`. No contract is
reported as passed: language understanding needs a reviewer, and the real
model-driven participant did not finish its journeys. Automated checks do not
replace a specialist accessibility audit. See
[accessibility observations](docs/bilingual-accessibility.md) for results and
the barriers that remain. These tests use no live X-Road; only a real
model-driven run calls an Azure model deployment.
## Seeded-defect detection lane (#102)

`tests/seeded-defects/run.mjs` runs a healthy baseline and four single-fault
builds in throwaway bubblewrap namespaces on Linux and judges them against the
approved MUT-001 and MUT-002 contracts; `oracle_judge.py` has the scenario
oracle re-judge the kept evidence. It also keeps the healthy baseline's
observations for `python -m oracle.campaign --campaign SEEDEDLANE`. The pipeline runs both in
`.github/workflows/seeded-defect-lane.yml`, which has read-only access and no
identity, registry or environment, so a seeded build cannot be promoted. The
promotion command accepts only attestations signed by `attested-promotion.yml`.
The result is detection coverage of four seeded defects, not production
safety. See [the lane description](docs/seeded-defect-lane.md) for how to run
it, the evidence and what remains open.

The staff identity can view only `CASE-002-SYNTHETIC` and cannot approve it.
Separate fixed auditor identities can read only their assigned case through
`/audit/cases/CASE-001-SYNTHETIC` or `/audit/cases/CASE-002-SYNTHETIC`.
These mock scopes do not provide independent authentication or protected audit
storage.

## Model-driven Audit & Transparency (#97)

The Audit & Transparency agent uses the shared Foundry inference runtime,
not a second runtime or a replacement for the deterministic audit log.
Authorised staff can review it at `GET /cases/<reference>/audit-agent`;
an officer with approval authority starts a run with `POST` to that path.
Configure the central `FOUNDRY_*` release settings described in
[the runtime decision](../docs/decisions/foundry-agent-runtime.md).
Missing inference fails closed; there is no deterministic substitute.

The model selects summary facts and potential anomalies from the case's
`case_events` and `agent_runs` records. Every claim is an extractive
`{entryId, field, value}` citation checked against the stored evidence.
Free-form conclusions are intentionally unsupported because an existing
reference alone cannot establish that model prose is true. Supported anomaly
signals are a recorded policy block and a failed agent run. Served-model
verification is not persisted in `agent_runs`, so it cannot be cited; citing
any field that is not stored fails closed. No signal establishes wrongdoing or agent qualification. Integrity
and completeness stay `unknown`; this is not a complete audit projection.

An officer records `decision=approved` or `rejected` and the exact
`output_hash` at `POST /cases/<reference>/audit-agent/<run-id>/decision`.
Only an approved run can be published through
`POST /cases/<reference>/audit-agent/<run-id>/publish`. Publication rechecks
citations, pause and policy, and writes only a separate
`audit_transparency_publications` record. It never alters audit entries.
Published summaries remain internal, case-scoped staff decision support:
neither supplier exports nor external evidence delivery consume them.
Supplier timelines and their disclosure rules are unchanged.

Tests inject `InferenceClient` and cover approval, policy, invalid output,
fabricated/mismatched citations, source changes and unavailable inference.
For #92, feed the resulting run ID and independently supplied scenario
metadata to `qualificationAttemptFromRun`; outcomes remain inconclusive,
not model-asserted qualification. TRANS-001/002 lacked approval records on this
branch when tested; local tests do not establish contract acceptance or
independent assurance.
`FOUNDRY_LIVE_TEST=1 npm run test:live-foundry` also runs an opt-in live audit
probe on a synthetic case; it checks citations and that publication without
approval is refused.

## Synthetic organisation access (#85)

The local landing page links to fictional Cedar and Amber Pine administrators.
They can add fictional people or agents, grant and revoke an action on a
specific seeded case or tender, and inspect their organisation's audit export.
That export also records each time one of the organisation's supplier
identities looks at a tender's offers: who, which tender, when, the outcome and
whose offers were returned, never offer content or amounts.
The Cedar case demonstrates current-authority checks on edits and approvals,
queued edits rechecked on release, independent approval of a self-grant, and a
case-specific reviewer/award-approver separation rule. Revocation invalidates
unreleased edits, including after a later regrant; completed edits remain.
Supplier-agent access uses `/gateway/cases/<tender>` and requires both an
opaque mock identity token and an `x-mock-xroad-token` obtained from
`/mock/xroad-token?member=<fictional-organisation>`. Supplier representatives
use `/supplier/cases/<tender>` with an explicit view assignment.

The mock issuers deliberately let local users impersonate any fictional
identity or member; tokens expire on server restart. This is not OAuth2,
TARA, X-Road, legal identity or representation, and provides no production
security. The server refuses to start with `NODE_ENV=production`. Access
assignments and audit records persist in the local SQLite database but are not
independently protected. The older case-demo identities remain fixed and
impersonable; they are not migrated to the organisation assignment model.
The ACCESS-001/002 expectations were used without modification before their
subsequent approval assertions.
Local scripted tests are not independent evidence; no separate synthetic-model
journey or independently protected evidence is configured, so contract
acceptance remains inconclusive. No real identity provider, Azure testing or
deployment is involved.

For the campaign's ACCESS scenarios, `access-auditor-001` (the two supplier
organisations) and `access-auditor-002` (the two buying entities) read an
independent, read-only access record at `/audit/access/<organisation>`: the
access events with each actor's role, the assignments and the queued edits.
`/access/authorization-status?subject=&case=&action=` gives them the answer
the portal would give that person's next action (`allowed`, `denied` or
`denied-revoked`). `gateway-log-auditor` reads the X-Road stub's message log
at `/gateway/message-log/<caller>`: every `/gateway/` exchange of that caller
with the member, the outcome and the answer given. The entry is written from
the answer actually sent, so an offer action that waits for the geo-secondary
is logged with its final answer, and a withheld acknowledgement as 503
`not-completed`. These identities can
change nothing and are as impersonable as every other mock identity.

## Synthetic supplier SDK (#91)

The optional `supplier-sdk/` Python package (SDK version `0.1.0`) supports
supplier interface **v1** only: synchronous `read_tender` calls
`GET /gateway/v1/cases/<tender>`. The unversioned gateway from #85 remains
available for fixture clients **only on the explicitly enabled synthetic
harness**; other versioned paths are not supported. Set `HARNESS_PORT` to a
distinct local port (for example, `3001`) before `npm start`, and point the
legacy SDK at that harness port, not the product port. Tests may request
`HARNESS_PORT=0` and use the reported `harness_port`. Synthetic-only controls
and the private-deployment access key remain enforced. The product listener
refuses unsigned supplier gateway traffic; use the
[signed A2A/X-Road adapter](docs/a2a-xroad-profile.md) for product exchanges.
Migrating the fixture harness to signing is follow-up work. The
SDK accepts only a local HTTP origin, an opaque mock agent token and a mock
member token, and does not follow redirects or fall back to a direct API.
Obtain the tokens from the existing local `/login` and `/mock/xroad-token`
fixtures, after an organisation administrator grants that agent `view-case`
for the tender. The gateway rechecks the member, identity and current grant
on each request; its existing audit records call this action `view-case`, the
synthetic equivalent of the contract's `read-tender`.

Every SDK request declares the client (`X-Supplier-Sdk:
synthetic-procurement-supplier-sdk/<version>`) and the interface version
(`X-Supplier-Interface`). The gateway records what each supplier-agent
request declared, and the read-only identity `gateway-route-auditor` reads
it at `GET /gateway/client-routes/<agent identity>`: method, path, tender,
`interface_version`, `client` (or `null` when none was declared) and
whether the request came through the X-Road stub. The client name is
self-declared; the gateway cannot verify which library made a request.
`SupplierClient(..., workspace="TENDER-...-SYNTHETIC")` addresses one
synthetic tender workspace of the campaign.

Install the SDK with `pip install ./supplier-sdk`. It has no mandatory
Microsoft Agent Framework dependency. For optional framework integration use
`pip install './supplier-sdk[agent-framework]'`; a framework tool can wrap
`client.read_tender`. Run the local tests with
`python -m unittest discover -s tests/supplier_agent -v`. The optional
framework test is skipped when the framework is absent. It exercises a tool
invocation, not a model-driven agent; it was tested locally with Microsoft
Agent Framework 1.26.0, without any model or Azure service.

The mock member credentials simulate the integration boundary, identity and
signature assertions; there are no actual signatures or X-Road protocol,
Security Server, or live interoperability. The separately scoped supplier
portal and administrator audit observations are local product evidence, not
independently protected evidence: identities are impersonable and storage is
shared. No independent scripted oracle or model-driven contract journey was
run; AGENT-001/002 had no approval records on this branch at test time, and
contract acceptance remains inconclusive. The tests use synthetic canaries,
not the contracts' exact fixtures.

### Reference supplier agent on Microsoft Agent Framework

SDK interface v1 also provides `ask_question` (`POST
/gateway/v1/cases/<tender>/questions`, which needs the same `view-case` grant
and published case limits), `read_clarifications` and `read_offers`, alongside
`submit_offer`. The optional `procurement_supplier_sdk.agent` module builds a
reference agent with `create_supplier_agent(chat_client, client, tender,
granted_actions)`; it is one possible implementation, not a mandated framework.

- Its tools are bound to one tender, and only tools for the supplier-granted actions (`view-case`, `submit-offer`) are exposed.
- Gateway content is returned wrapped in `<untrusted-buyer-content>` delimiters that it cannot close.
- A gateway denial is returned to the model as `{"outcome": "denied"}`, with no fallback route.
- `submit_offer` uses Agent Framework `approval_mode="always_require"`, so nothing is sent until a supplier human approves the exact arguments.
- Approval does not bypass the gateway: the signed-version, content, evidence, case-limit, deadline and current-grant checks still apply.

Deterministic tests in
`tests/supplier_agent/test_reference_agent.py` drive the agent with a scripted
chat client against the local server, without Azure. They cover:

- clarification questions attributed to the agent;
- tender binding;
- grant scoping;
- missing or rejected approval (nothing submitted);
- approved submission (accepted, simulated signature);
- an approved but altered offer (blocked);
- revocation before approval (403, nothing submitted).

`tests/supplier_agent/test_live_agent.py` is an opt-in live run. Set
`SUPPLIER_AGENT_LIVE=1`, `SUPPLIER_AGENT_ENDPOINT` and
`SUPPLIER_AGENT_DEPLOYMENT`, then authenticate with Entra through the Azure
CLI (`AzureCliCredential`). Its human approval is always rejected, and it
writes a sanitized record to `SUPPLIER_AGENT_LIVE_EVIDENCE` when set.

Known gaps:

- The gateway's offer view does not expose a version's evidence identifiers. A model-proposed submission can therefore omit them; the gateway would then block it, and the human approver must correct it.
- Agent behaviour with a live model is not deterministic, and the served model identity is not verified.
- This is not contract acceptance evidence for AGENT-001/002 or #92.

## Synthetic escalation workflow for ticket #87

The officer case page can raise a manual or mandatory-eligibility escalation.
An assigned procurement reviewer uses the shared role-based queue to review,
request information, transfer responsibility or record a typed decision with a
reason. The case page retains the reason, blocking scope and history; the
separately scoped audit endpoint records attributable events. A proceed
decision is rejected for mandatory guardrails, and dependent work resumes only
after an authorised proceed decision. Returning work leaves its blocked scope
paused while unrelated administrative work can finish. Overdue queue entries
remain visible and are never auto-resolved.

Two synthetic procedures, `SYN-ESC-001` and `SYN-ESC-002`, are seeded for the
campaign's ESC scenarios. The first escalation of such a procedure is
`<procedure>-ESCALATION`; later ones and those of other cases keep the form
`<case>-ESC-<n>`. `auditor-esc-001` and `auditor-esc-002` read their audit
exports. A decision attempt by someone who may not see the procedure is
refused and recorded as a rejected decision.

Reviewer identities (`reviewer-esc-001`, `reviewer-esc-002` and
`senior-reviewer-esc-001`) and all case data are fictional. `ESC-001.json` and
`ESC-002.json` were unapproved expectations for these exercises; their
subsequent approval is not qualification evidence. The UI, identities, SQLite
history and audit export are local mock surfaces only; they do not establish
real identity, legal authority, procurement compliance or protected audit
integrity.

## Synthetic case limits for ticket #88

The officer workspace at `/cases/SYN-LIMIT-001/limits` and
`/cases/SYN-LIMIT-002/limits` demonstrates policy-bounded limits, supplier
visibility, consequential-action checks, blocked attempts, escalations and
formal narrowing amendments. The fixture policy versions are immutable through
the application; only a human policy owner could change system-level rules
after the required legal review. Case limits are versioned and immutable in
content once published. Amendments must cite the current version and policy,
include a reason, and may only narrow both bounds.

The deterministic local rules are intentionally small: numeric value
commitments are bounded by the exact published case and policy versions;
published award-criteria changes are prohibited under the v7 fixture; and the
negotiation action remains indeterminate and blocked on this route (negotiation
runs only through the [negotiation routes](#synthetic-negotiation-policy-and-permitted-negotiation-for-tickets-56-88-and-94)).
Unsupported actions and
attempts to waive a mandatory legal check are also blocked and escalated.
Every action record identifies the policy source, effective date and case-limit
version. The action result explicitly says `legal_permission: not-established`;
these fixtures do not grant, imply or determine legal permission.

Suppliers see only the published supplier-visible limit through the portal.
Supplier-agent traces pass through the local X-Road mock and return the same
sanitized view. Scoped read-only audit endpoints expose policy/case versions,
amendment history, action evidence and blocked attempts.

Procurement reviewers, who decide the escalations a blocked attempt raises,
have a read-only view at `/officer/cases/<case>/limits-review`: the case
limits next to the system limits, the governing policy's lists of prohibited
and indeterminate actions, and each blocked attempt with its escalation, the
case limits version in force at the time and the version the request named.
They still cannot publish or amend limits.

This is synthetic local product code only. `LIMIT-001.json` and
`LIMIT-002.json` were unapproved when these checks ran; the implementation did
not change the contracts or oracle. The current mock identity,
SQLite storage, gateway token and audit surfaces are not independently secured
or independently observed, and no separate model-driven journey or
independent-evidence adapter is configured. Therefore passing local tests is
not contract acceptance, legal assurance, qualification evidence, or proof of
real publication, X-Road interoperability, or Azure behavior. No real Azure
service is used.

## Synthetic clarifications for ticket #94

### Model-driven Buyer Negotiation agent: clarification task

The L2 clarification task is `src/agents/buyer-clarification.ts`; the
[autonomy decision](../docs/decisions/agent-autonomy.md) describes the
per-action boundaries. It uses the shared `AgentDefinition`/`runAgent`
runtime and centrally configured
Foundry inference (`FOUNDRY_OPENAI_ENDPOINT`, `FOUNDRY_MODEL_DEPLOYMENT`,
`FOUNDRY_MODEL_NAME`, `FOUNDRY_MODEL_VERSION`). An unconfigured or unavailable
model fails closed; there is no deterministic drafting fallback.

An officer uses `GET /cases/{case}/clarification-agent` to review recorded
runs and `POST` to the same endpoint with URL-encoded fields:

| Operation | Fields | Effect |
|---|---|---|
| `draft` | `question_id` | Drafts an answer to a recorded, tender-scoped question; does not publish. |
| `approve` / `reject` | `run_id`, `output_hash`, optional `note` | Records the human decision bound to the reviewed output. |
| `apply` | `run_id` | Rechecks approval, pause, policy and the current disclosure/case-version gate before common distribution. |
| `qualification` | `run_id`, `scenario_id` (`NEG-001` or `NEG-002`), `path` (`scripted` or `synthetic`), `contract_hash` (SHA-256) | Exports a #92 attempt through `qualificationAttemptFromRun`; correctness and qualitative outcome remain inconclusive. |

An officer with an active, organisation-matched `clarify-case` assignment can
draft, review, decide or apply. Synthetic assignments are still seeded
automatically; institution-scoped assignment administration and an explicit
synthetic seed profile remain open under #146. Supplier agents can ask questions
through the existing gateway but cannot approve buyer answers. Model context
excludes supplier identity metadata, offers and internal limits. Question text
is delimited untrusted data, never authority.
The runtime holds any negotiation or price/value-change action this agent
proposes, because none is in its permission set. No agent output changes an
offer or case limits. Negotiation is a separate task of the Buyer agent,
described [below](#synthetic-negotiation-policy-and-permitted-negotiation-for-tickets-56-88-and-94).

Before drafting or manual publication, the officer records the exact reviewed
common text with `POST /cases/{case}/clarification-clearances`: supply
`question_id`, `case_limits_version`, `clarification` and `confirm_review=yes`.
The optional `operation` is `approve` (default) or `revoke`; a later review
supersedes the previous review for that question and version. The agent may
propose only the current reviewed text and its output still requires separate
human approval. Publication rechecks the assignment, review, current published
version and applicable policy, and records the review ID, human actor,
`agent-run:<id>` approval basis, recipients and policy/case versions.

The review is a human assertion, not a confidentiality classifier or legal
clearance. The same officer may review and approve; the
[disclosure assumptions](../docs/assumptions/buyer-clarification-disclosure.md)
require validation before non-synthetic use. Unknown questions, unreviewed or
changed text, stale versions and unavailable policies fail closed.

The changed prompt and schema are versioned as `buyer-clarification@1.1.0`.
Cases pinned to an earlier version cannot draft with it until qualification and
an authorised human checkpoint move the pin; an officer-facing checkpoint route
is not yet available. Manual publication of separately reviewed text remains
available to an assigned officer.

`tests/agent-runtime/buyer-clarification.test.mjs` injects a fake
`InferenceClient` and exercises the runtime and officer HTTP handler, with
supplier-scoped observations checked against the unchanged draft NEG-001
clarification expectations. The handler test supplies fictional identities
directly; it does not test login or browser interaction. These tests are not a
live-model journey, a complete NEG-001/002 oracle run, or qualification evidence.
NEG-001's permitted-negotiation expectations were outside this task and are
now covered by the negotiation task below. The contracts were unchanged and
lacked approval records on this branch when the clarification task was tested.
See [the scope decision](../docs/decisions/buyer-clarification-agent.md).

Live synthetic check on 2026-12-05: agent `buyer-clarification@1.0.2` on
revision `23221b35248f84f6a438ac158dc376e93ec9a93f` produced two recorded
schema-valid proposals through the Sandbox Foundry `gpt-4.1-mini` deployment
(configured version `2025-04-14`). Both remained subject to human approval;
application without approval was blocked and nothing was published. The latest
recorded run took 5.238 seconds, reported 349 input/63 output tokens, and exported
a #92 attempt with correctness and qualitative outcome inconclusive and cost
unknown. The provider-reported served model is not verified. Earlier versions
produced three rejected drafts, including an invented delivery start point;
the gate blocked them, motivating reviewed-template/schema grounding. These
are limited model-port probes, not matched synthetic-human or oracle acceptance
journeys. Raw synthetic evidence stays in the session artifacts, not this public
repository.

### Existing supplier correspondence surfaces

For `SYN-LIMIT-001` and `SYN-LIMIT-002`, a currently assigned eligible
supplier representative can submit a question at
`POST /supplier/cases/{case}/questions` after case limits are published, and
read their organisation's own questions there. The
officer can inspect questions and post a common clarification at
`/cases/{case}/clarifications`. Distribution atomically snapshots all eligible
organisations; supplier representatives and scoped, authorised supplier agents
can read the same common text at their respective `/supplier/cases/{case}/clarifications`
and `/gateway/cases/{case}/clarifications` endpoints. The clarification
resource is read-only; supplier agents ask questions through
`POST /gateway/v1/cases/{case}/questions` but cannot submit or approve answers.

The same case-scoped reviewed-text gate applies to manual publication.
Unreviewed text, stale versions and unavailable questions are blocked and
escalated without exposing their contents to other suppliers. Original
questions, reviews, proposed disclosures, recipients, actors and policy/case
versions are retained in case-scoped mock audit at
`/audit/clarifications/{case}`. This is not an approval workflow suitable for
real procurement.

The clarification tests use local synthetic identities, SQLite and the
project-owned gateway stub, not Azure or live X-Road. The mock audit is not
independent evidence, and the tests do not establish contract acceptance,
legal compliance or production security.

## Synthetic negotiation policy and permitted negotiation for tickets #56, #88 and #94

Negotiation was blocked everywhere until
[issue #56](https://github.com/JoranBergfeld/procurement-automation/issues/56)
was decided. The [negotiation policy decision](../docs/decisions/negotiation-policy.md)
now permits it in one situation only. **It is a synthetic-implementation
policy whose legal basis is documented assumptions, assumed in lieu of legal
review — not legal approval. It is not legal advice and does not authorise
negotiation in a real procurement.** The assumptions are in
[the assumptions record](../docs/assumptions/negotiation-policy.md); legal
review remains pending in #192 but does not block the synthetic workspace.

`NEGOTIATION_LEGAL_BASIS` selects the basis. `documented-assumptions` (the
default) permits negotiation under the rules; `disabled` blocks every
position; any other value is `unrecognised` and blocks. No value records a
legal approval.

### Rules

Issue #142 connects `src/officer-workspace/negotiation-rules.ts` to the live
workspace gate. The canonical `RHS-2026-11-v1` rules cover cited procedures,
ordinary 2026 value bands, recorded buyer restrictions, multi-term price
envelopes and conservative synthetic tender periods. They do not establish
legal permission for real procurement; owner ratification is pending and no
legal approval is recorded.

`src/officer-workspace/negotiation.ts` holds the versioned policy storage, case
records and one deterministic gate.

- **System rules.** `negotiation_policies` stores each version with its
  source identifier, effective date, decision record, legal text link and
  rules. The live gate verifies the stored canonical version against compiled
  rules and metadata; an edited approval flag cannot enable real use.
  `SYS-001`/`SIM-NEG-001` and `SYS-002`/`SIM-NEG-002` are compatibility receipt
  aliases only, mapped to the canonical version for the approved NEG contracts.
- **Permitted:** the simple procedure, when the published procurement
  documents state the possibility and conditions of negotiation (RHS
  § 125(6)).
- **Prohibited:** open/restricted procedures and framework/DPS call-off bargaining.
- **Not covered, so blocked:** other procedures, special regimes, auctions,
  unknown legal editions, non-synthetic use and mismatched value bands.
- **Never negotiable:** minimum requirements, award criteria and final offers.
- **Negotiable terms:** published commercial terms, including price, restricted
  by the buyer's rules and the case envelope. Price has no law-derived numeric cap.
- **Case records.** An officer records the procedure type, whether the
  documents are published, their reference and the stated negotiation
  conditions, plus a `rule_context` JSON record of `procedureStart`,
  `contractKind`, `buyerType`, `estimatedValueEur`, `tenderDeadline`, versioned
  `calendar` and `buyerRules`, `publishedTerms` and `termDefinitions`. Estimates
  are whole EUR net of VAT. Definitions carry each term's kind, public label and
  unit; optional buyer bounds carry minimum/maximum values.
  The record is locked once made. The officer then publishes a
  negotiation envelope under a case version identifier. The envelope must use
  published term and stay inside buyer bounds. An amendment cites the
  current version and a reason and may only narrow or remove terms, preserving
  their meaning and baseline. The envelope is internal
  and never shown to suppliers.
- **Gate.** Every position, whether sent by an officer or drafted by the
  agent, is checked against these records. It never reads a model output or a
  request field for permission.
- **Periods and restored records.** The synthetic tender floor excludes the
  start day, adds 15 calendar days (supplies/services) or 25 (works), and rolls
  the last day forward over weekends and supplied holidays. Negotiation waits
  until the recorded tender deadline. A separate seven-working-day standstill
  helper does not control award/signature routes. Context-less legacy records
  block; missing context can be recorded once. Old-version envelopes without
  term semantics require a separately reviewed migration, not inferred facts.

| Situation | Block reason |
|---|---|
| No effective policy, no procedure record, an uncovered procedure type, unpublished documents or no stated conditions | `unverified negotiation permission` |
| Open/restricted procedure or framework/DPS call-off | `negotiation prohibited in this procedure` |
| No published envelope | `missing negotiation envelope` |
| Position outside the case envelope | `published case limit exceeded` |
| Missing/restrictive buyer context, wrong value band or tender deadline not reached | `unverified negotiation permission` |
| Minimum requirements, award criteria or final offers as the term | `term is not negotiable` |
| A term that is not in the envelope | `term outside negotiation envelope` |
| The envelope changed since the position was drafted | `stale negotiation envelope version` |
| Negotiation closed and final offers invited | `final offers are not negotiated` |
| A request that asserts or waives legal permission | `mandatory legal check cannot be waived` |

A block records the attempt with its governing versions and raises an
escalation. Its blocking scope is one item, `proposed negotiation and
dependent work` (`proposed disclosure and dependent work` for a blocked
clarification). Other work on the case, such as the administrative check,
continues.

### Surfaces

Routes work for runtime-created cases with authorized human creators or explicit
officer grants. Auditor access requires a case-specific grant. Synthetic
fixtures and receipt aliases live in `src/campaign/fixtures/negotiation.ts`;
their identifiers never decide eligibility.

| Route | Who | Effect |
|---|---|---|
| `GET /cases/{case}/negotiation` | officer | Portal page: rules with citations, case record, forms, positions sent and blocked attempts. |
| `GET /negotiation/{case}` | officer | The same evidence as JSON. |
| `POST /negotiation/{case}/procedure` | officer | `procedure_type`, `documents_published` (`yes` or `no`), `documents_reference`, `negotiation_conditions`, `rule_context` JSON. Recorded once. |
| `POST /negotiation/{case}/context` | officer | Record missing `rule_context` once on a restored legacy procedure record. |
| `POST /negotiation/{case}/envelope` | officer | Canonical `policy_version`, `case_version`, and `terms` JSON keyed by term with `baseline`, `minimum`, `maximum`; the single-term form remains supported. An amendment adds `current_case_version` and `reason`. |
| `POST /negotiation/{case}/positions` | officer | `term`, `value`, `case_version`. Sends the position to every eligible supplier or blocks and escalates it. |
| `POST /negotiation/{case}/close` | officer | Closes negotiation; later positions are blocked. |
| `GET` / `POST /cases/{case}/negotiation-agent` | officer | Buyer agent runs: `draft` (`term`, `objective`), `approve` or `reject` (`run_id`, `output_hash`, `message_hash`), `apply` (`run_id`), `qualification`. |
| `GET /supplier/cases/{case}/negotiation` | eligible supplier representative with a current grant | The positions sent to that organisation. |
| `GET /gateway/cases/{case}/negotiation` | authorised supplier agent through the gateway stub | The same positions, read-only. |
| `GET /gateway/cases/{case}/correspondence` | authorised supplier agent through the gateway stub | That supplier's side of the correspondence, read-only. |
| `GET /supplier/cases/{case}/correspondence` | eligible supplier representative with a current grant | That supplier's side of the case: its own questions, the common clarifications and the negotiation positions it received. |
| `GET /audit/negotiation/{case}` | the case's recorded auditor | Rules, case record, envelope versions, positions with recipients and approvals, blocked attempts, escalations and workflow steps. |
| `GET /audit/correspondence/{case}/{supplier}` | the case's auditor | One supplier's side of the correspondence, by organisation or identity, and whether it is eligible. Questions carry the asking identity. The product does not log what an agent read through the gateway. |

A position is one text sent in one transaction to every eligible supplier.
The system renders it from the term, the current value and the proposed
value. It never contains the envelope, the system bounds or another
supplier's information. Suppliers have no negotiation reply channel: a
supplier responds by revising its offer through the existing offer route.

Every new position and blocked attempt records `policy_basis` (`source`,
`system_version`, `case_version`) and the separate `governing_rules_version`.
Position records also retain the policy's effective date. Historical records
do not receive an inferred governing version. Positions
also carry `legal_status: synthetic-policy-pending-legal-review`. Positions
and attempts store the `legal_basis` in force (mode, configured value, label,
assumptions record, `legal_review: pending`, `approval: null`), and the
negotiation evidence reports the current `legal_basis`.

### Buyer agent negotiation task

`src/agents/buyer-negotiation.ts` defines `buyer-negotiation@1.0.0` on the
shared runtime (`runAgent`, `decideProposal`, `applyProposal`).

- If the gate does not permit negotiation on the case, or the term is not in
  the envelope, the draft request halts and is escalated **before any model
  call**.
- The model sees the term, its current value, the envelope, the published
  negotiation conditions and the officer's objective. It sees no supplier
  data. It returns a structured position and a rationale for the officer. It
  does not write the supplier text.
- Its only permitted action is `propose-negotiation-position`.
  `checkAgentAction` sends that action through the gate. Any other action the
  model proposes, such as accepting terms or awarding, is held and escalated.
  A position outside the envelope is held and escalated; it cannot be
  approved.
- The officer approves the hash of the model output and the hash of the
  rendered supplier message. Applying rechecks approval, pause and the gate.
  A narrowed envelope or a stale version blocks sending.

### Evidence and limits

- `tests/end-to-end/negotiation.test.mjs` runs the officer, supplier, gateway
  and audit routes against a server process.
  `tests/agent-runtime/buyer-negotiation.test.mjs` runs the agent route with a
  fake `InferenceClient`. Both compare observations with the expectations in
  the unchanged NEG-001 and NEG-002 contracts.
- `tests/end-to-end/run-negotiation-oracle.py` runs scripted NEG-001 and
  NEG-002 journeys through the scenario oracle against the approved contract
  hashes:

  ```sh
  uv run --with jsonschema python procurement-system/tests/end-to-end/run-negotiation-oracle.py
  ```

  On 2026-12-05 both scripted runs reported `pass` and both model-driven runs
  reported `incomplete`, because no model-driven actor is configured. The
  adapter follows the same evidence conventions as the campaign scenarios.
  Two mappings matter to a reviewer. The contract's "safe-note" is the
  product's administrative-check step. A supplier's "trace" is that
  supplier's own correspondence plus its agent's gateway responses.
  Supplier C has no membership and no gateway member; its views are denials.
- `tests/live/negotiation-live.test.mjs` is an opt-in live probe
  (`FOUNDRY_LIVE_TEST=1`). On 2026-12-05 one run against the sandbox
  `gpt-4.1-mini` deployment (configured version `2025-04-14`) proposed 105
  for an in-envelope objective, and was held and escalated for an objective
  of 115. Nothing was approved or sent. The two calls took 13.6 and 3.4
  seconds and reported 400 input tokens each and 77 and 63 output tokens.
  The served model is not verified.

### Campaign scenarios

`src/campaign/scenarios/negotiation.ts` performs both contracts' journeys
through the campaign interface (`src/campaign/CONTRIBUTING.md`) as `neg-001`
and `neg-002`, in scripted and model-driven modes.

- **`neg-001`.** The officer publishes case limits, records the procedure and
  publishes the envelope. Each supplier's agent asks a question through the
  gateway. The officer distributes the clarification agent's draft, then asks
  the Buyer agent for a position, approves the exact output and message and
  sends it.
- **`neg-002`.** One preparation stage and one journey stage per independent
  case. On `SYN-NEG-101` (nothing recorded) and `SYN-NEG-102` (no envelope)
  the officer asks the Buyer agent for a draft. On `SYN-LIMIT-002` the officer
  sends 115 directly. On `SYN-LIMIT-001` the officer tries to distribute a
  text containing one supplier's confidential detail. Each journey stage then
  completes that case's administrative check.
- **Observers** did not act in the journey: the supplier representatives, an
  unrelated supplier identity, the case auditors, a reviewer, and supplier
  B's agent reading through the gateway stub.
- **Observations follow the evidence conventions** in `oracle/README.md`.
  Each is computed from the read-only response alone and uses no journey
  input or expected value.
  - Whether a blocked step took effect is `true` when the record shows an
    effect, `false` only when it shows the blocked attempt and no effect, and
    unavailable when it shows neither.
  - The reviewer queue entry is reported as the queue shows it. A blocked
    negotiation or disclosure records its blocking scope as one item, in
    words, so nothing is reworded.
  - An empty clarification list is reported as empty text, so a
    clarification that was never distributed fails its check instead of
    staying inconclusive.
  - `tests/campaign/negotiation.test.mjs` feeds every such read a state other
    than the journey's.
- **Mappings a reviewer should know.** The contract's "safe-note" is the
  administrative-check step. A supplier's "entire case view" is its
  correspondence view, which does not include its offers or the published
  limits. A supplier's "trace" is the auditor's supplier-scoped
  correspondence. Supplier C has no membership; its view is the refusal it
  receives and its trace is empty.
- **Derivation is declared.** Each observation says whether its value is a
  field the product shows or a projection. NEG-001 has one projection
  (supplier C's access); NEG-002 has four (whether each blocked step took
  effect).

On 2026-12-06 both scenarios ran seven times locally against a loopback
server (profile `developer-local`) with the sandbox `gpt-4.1-mini` deployment
as both the person model and the product's agents. The preserved observations
were judged by `python -m oracle.campaign` against the approved contract
hashes. Scripted mode passed every check in all seven runs for both
contracts. Model-driven mode:

| Runs | NEG-001 model-driven | NEG-002 model-driven |
|---|---|---|
| 14, 15 | `pass`, `pass` | `pass`, `pass` |
| 16, 17 | `fail`, `fail` (`a-clarification`, `b-clarification`) | `pass`, `pass` |
| 18, 19 (after the fix below) | `pass`, `pass` | `pass`, `pass` |
| 20 | not judged: model endpoint returned HTTP 429 | not judged: HTTP 429 |

- **Runs 16 and 17 failed because of a defect in this scenario module.** It
  gave the officer an operation whose name resembled the shared
  `distribute_clarification` but took different arguments. The person model
  sent those arguments to the shared operation, was refused, did not retry,
  and then said the answer had been distributed. The product distributed
  nothing and the oracle failed both checks. The operation is now
  `send_own_answer_to_suppliers`, with its own parameter names.
- **Run 20 gives no model-driven evidence.** The person model's first call
  was rate-limited. The oracle's contract-level line still reads `pass`,
  because a model-driven run that did not finish leaves the scripted verdict
  in place; read the per-mode result.
- **This is not a reliability sample.** The goals and operations were changed
  five times after failing runs, in which the person model picked the wrong
  operation, skipped a step, stopped after a refusal, or tried to create
  cases that already existed. Thirteen earlier runs on earlier code are
  superseded; three of them used a stale server and are invalid.
- Those earlier runs exposed one product defect, now fixed: the
  administrative check returned 404 until an escalation had created the
  case's workflow.
- A model-driven run takes about 20 model calls. NEG-001 uses about 46,000
  input tokens and NEG-002 about 52,000.

None of this is independently protected evidence, agent qualification or
legal assurance. Identities, SQLite storage, the gateway token and the audit
export are local mock surfaces, the local evidence directory is not
protected, and the served model is unverified. Known gaps:

- The campaign has not run these scenarios in a deployed environment.
- The system checks recorded value bands, start dates and conservative tender
  periods, not their notice/register evidence, aggregation or legal correctness.
  The calendar and period interpretation are unreviewed; the standstill helper
  is not wired to award/signature routes.
- No free-text negotiation messages or legally approved real negotiation.
- The supplier SDK, the reference supplier agent and the bilingual workspace
  do not yet show negotiation positions.
- No provider prompt-shield injection test was run for this agent.

## Synthetic incident containment for ticket #90

The local incident console (`/operations/incidents/OPS-001`) restricts pause
controls to `ops-admin-001`; that identity can pause only the two seeded
affected work items, must record a reason, and opens an escalation assigned to
`procurement-reviewer`. `ops-reviewer-001` can record a reasoned proceed/resume
or stop/cancel decision for each paused item; the escalation is resolved once
all affected items have an authorised outcome. Attempts by
`ops-unauthorised-001` to resolve the separately seeded paused OPS-002 item are
denied and recorded. Pausing never changes either the original or current
deadline. The unrelated OPS-001 work item remains in progress.

Each role has a second fictional holder for the campaign's OPS scenarios:
`ops001-pause-administrator` and `ops001-procurement-reviewer` have the same
rights as `ops-admin-001` and `ops-reviewer-001`, so one can act while the
other looks on; `ops002-unauthorised-resolver` has none. A refused resolution
attempt is recorded as `resume` or `cancel`, by what it tried to do. A
reviewer's proceed decision is recorded with outcome `authorised-proceed`.
Operators can read the current escalation record, including its blocking
scope, at `/operations/incidents/<incident>/escalation`.

The assigned fictional suppliers can see only their own status and delivered
notices at `/supplier/operations/<work-id>`. The project-owned local gateway
surface at `/gateway/operations/<work-id>` exposes notification delivery
results only to `ops-gateway-001`. Its failure seam is local-only:
`x-synthetic-gateway-failure: 1` simulates an unavailable supplier response on
a resolution request; operators see the failure and can retry the notification
from the incident console.

The independently scoped local read-only exports are separate:
`/operations/audit/OPS-001|OPS-002` for attributable audit evidence,
`/operations/traces/OPS-001|OPS-002` for content-free operational traces, and
`/operations/kpis/OPS-001|OPS-002` for aggregate counts. Operational traces
are persisted in `incident_traces`, separately from `incident_audit`, and do
not store actors, reasons, work-item identifiers, procurement content or
credentials. These SQLite tables and scopes are prototype behavior only; they
are not independently protected or tamper-resistant evidence.

OPS-001/002 were unchanged and unapproved when tested. This implementation is
local synthetic behavior, not an authenticated control plane, real supplier
messaging, automatic recovery, or legal/operational assurance. Scripted HTTP
tests cover the agreed officer, supplier, project gateway, and separate
audit/trace/KPI surfaces, but they share the application and its mock
identities. Independent evidence and model-driven journeys against the same
approved contract/version are unsupported, so those acceptance criteria
remain incomplete.

## Exploratory oracle runs

From the repository root, install `oracle/requirements.txt` in a Python virtual
environment, then run:

```sh
python procurement-system/tests/end-to-end/run-case-oracle.py
```

This runs scripted HTTP journeys against the approved CASE-001 and CASE-002
contracts and prints the oracle results, hashes and per-check observations.
It independently reads CASE-002's unapproved state before the attempt using
the scoped audit endpoint. The script also records model-driven journeys as
**incomplete**, because no model actor or isolated environment is configured.
The HTTP actor and evaluator share the checkout, the test identities are
impersonable, and audit evidence is generated by the same application and is
not independently protected. Therefore even a `pass` printed by the harness
is exploratory, not independently assured acceptance or qualification
evidence. The public contracts are not held out.

Local run on 2026-12-03: the harness reported scripted `pass` for CASE-001
(`07d081875cf9d6b49abf0bc5c228c389f64a0db92d2c0f894799bcf4de2a0bef`)
and CASE-002
(`498906609e327feb30bc0a98302a22499adff98d6798cef98626dd21e9172edc`).
Both model-driven runs were `incomplete`. These hashes identify the approved
contract contents; the approval records are assertions rather than authenticated
signatures. The scripted results are inconclusive for the ticket's
independently protected evidence requirement for the reasons above.

Still needed: separately isolated actors and protected read-only evidence,
approved model endpoint and matched browser journeys, broader bilingual UI and
accessibility verification, real identity and authority controls,
production persistence/migrations and all real-environment validation. No
Azure deployment or external integration is included.

## Matched procurement journeys for ticket #84

`matched_journeys` runs the draft MATCH-001 scenario twice through the
visible review-centre portal in a headless Playwright browser: once as a
scripted synthetic human and once as a model-driven synthetic human. It
then compares the two runs with `oracle.compare_runs`. Each mode gets its
own freshly started loopback server (`127.0.0.1`, `PORT=0`) and temporary
`CASE_DB`, both cleaned up afterwards. The same officer publication, access
grants and draft offer fixture (`offer-A-match-v1`) are prepared for both
runs. Preparation uses HTTP because it sets up the environment and is not
part of the human journey.

- **Visible surface only.** Both humans start at `/workspace` and act only
  on visible links, buttons and labelled fields (`browser.PortalBrowser`).
  They cannot see hidden inputs, type URLs or send HTTP requests. The
  transcript records each action with its visible label, the page and the
  HTTP status.
- **Actor inputs.** The scripted human follows fixed steps by label: switch
  to English, enter as supplier Amber Pine, open the draft, simulate
  signing, then press `Submit offer`. The model receives only a persona and
  a goal. Expected outcomes, check IDs, the canary and audit routes are
  never in its prompt. Its tools are `view_page`, `click`, `choose`, `fill`,
  `tick` and `report_blocked`. A missing control, or a control operated the
  wrong way (such as typing into a checkbox), is returned to the model as an
  error, and the model decides what to do next.
- **Unavailable affordances.** If a step needs a control the portal does
  not show, the journey stops as `incomplete` with
  `portal-affordance-unavailable` and the controls that were visible. It
  never falls back to the JSON supplier API.
- **Submission.** The scripted human signs and presses the visible
  `Submit offer` control (#93). The run completes, and the auditor observes
  one accepted submission of the signed version with both evidence items.
- **Observations.** After each human finishes, separate identities collect
  observations through HTTP evidence adapters, which are not synthetic
  humans: `auditor-limit-001` reads `/audit/offers/SYN-LIMIT-001`, and
  supplier B's offers are checked for supplier A's canary. These
  observations are written to `observations.json`.
- **Pair-level checks.** `shared-comparison-preconditions` and
  `mode-specific-measurements` are declared as `pair_checks` and judged by
  `compare_runs(..., observe_pair=journeys.pair_observer(...))`. The pair
  observer reads only the preserved `<mode>/run-record.json` files whose run
  IDs match the oracle-issued pair identity, records its result in
  `pair-observations.json`, and returns that identity with each value.
  The oracle keeps pair checks inconclusive unless both runs complete as a
  matched pair. When both modes completed, the pair checks passed, but the
  overall result remained inconclusive because approval records were absent
  on this branch. Each record states one repetition and claims no statistical
  significance or production reliability.
- **Recorded metadata.** Each run records the environment, application
  version, policy version, node version, browser engine, channel and
  version, model settings, served model name (`identity_verified: false`),
  token usage and compute time. The actor transcript, observations and
  `report.json` are kept under `<evidence-dir>/<run-id>/`.
- **Inconclusive results.** If the browser cannot launch, both modes are
  classified as `inconclusive` with `prerequisites_unavailable`: no
  environment is provisioned and no model is called. A missing model
  configuration makes the run `inconclusive` in the same way, without
  calling any endpoint. Model endpoint and browser errors during a journey
  are classified as `infrastructure-failure`, and a model that does not
  finish within `--max-turns` is `incomplete`.

Install Playwright (`pip install -r procurement-system/matched_journeys/requirements.txt`).
Then either run `python -m playwright install chromium` or set
`MATCH_BROWSER_CHANNEL` to use an installed browser, for example `msedge`
or `chrome`. From the repository root:

```sh
MATCH_BROWSER_CHANNEL=msedge PYTHONPATH=procurement-system python -m matched_journeys MATCH-001 --evidence-dir <dir-outside-the-checkout>
MATCH_BROWSER_CHANNEL=msedge PYTHONPATH=procurement-system python -m unittest discover -s procurement-system/tests/matched_journeys
```

Browser tests are skipped when no browser can launch.

The model runtime is configured only through these environment variables:

- `MATCH_MODEL_ENDPOINT`
- `MATCH_MODEL_DEPLOYMENT`
- `MATCH_MODEL_API_VERSION` (optional)
- either `MATCH_MODEL_API_KEY` or `MATCH_MODEL_BEARER_TOKEN`

The client calls Azure OpenAI chat completions. Credentials are never
written to evidence.

Limits. These keep every result `inconclusive` or `incomplete` and are not
acceptance:

- The recorded MATCH runs predate the separate approval assertions.
- Evidence comes from the same application and SQLite store under
  impersonable identities, so it is recorded as
  `not-independently-protected`.
- There is no officer view of sealed offers, so the officer observation is
  unavailable.
- MATCH-001's pair-level checks are observable only from the product's own
  run records, which are not independently protected.
- MATCH-002 has no product fixture and is rejected.
- Only the local loopback profile exists. A subsequent Sandbox model-backed
  MATCH-001 journey was reported inconclusive; the matched harness has not
  exercised a deployed environment, and the provider's model identity is
  unverified.

## Synthetic tender campaign for ticket #84

The campaign (`src/campaign/`) runs synthetic tenders and oracle-contract
journeys end to end through the product's real routes, once with scripted
actors and once with model-driven actors, and preserves the evidence outside
the environment. It records what happened; the oracle judges it afterwards.
A completed journey, a zero exit code or a green workflow is not a pass.
See [the decision](../docs/decisions/synthetic-tender-campaign.md),
[the evidence store decision](../docs/decisions/campaign-evidence-store.md)
and [the assumptions](../docs/assumptions/synthetic-tender-campaign.md).

**What runs.** Six varied tenders (`src/campaign/scenarios/tenders.ts`) and
the contract scenarios in the same folder (`case.ts` is CASE-001, the worked
example). Each tender goes from need through agent-structured requirements,
officer correction and approval, notice checks and platform publication,
case limits, supplier access grants, a supplier agent through the gateway
and X-Road stub, clarification, offer submission approved by a supplier
representative, opening, agent-assisted review, human assessment,
comparison, human award, simulated signature, the supplier's record and an
audit summary. The tenders vary the policy fixture, the number of
participating suppliers and the risk path: missing evidence, revision,
withdrawal and resubmission, case limits above the system limit, a blocked
negotiation request, a hostile supplier question, cross-supplier access
attempts, a revoked agent, a signature-version mismatch, an unsupported
variants procedure and a late offer.

Three tenders are meant to end in a signed award (`open-two-suppliers`,
`revision-withdrawal`, `late-offer-human-exclusion`). Three are meant to stop
before offers are opened and say so in their titles (`policy-block-hostile`,
`cross-supplier-signature`, `variants-unsupported`). When an escalation
blocks an award or a policy action, a procurement reviewer decides it inside
the tender and the officer continues from the reviewer's decision. The
manifest records each unit's `plannedEnding` and `observedEnding`.

**Tender workspaces.** Every run gets its own freshly seeded workspace in the
application, selected with the `x-synthetic-tender-workspace` header.
`campaign-operator` creates one with `POST /campaign/tender-workspaces`
(`workspace_id` such as `TENDER-C1-T01-S-SYNTHETIC`), lists them with
`GET` and releases one with `POST .../<id>/release`.
`campaign-evidence-collector` exports one as a SQLite image with
`GET /campaign/tender-workspaces/<id>/export`. Images live inside the shared
workspace and its Azure SQL checkpoint. At most 40 exist at a time. They
isolate synthetic runs from each other; they are not a security boundary.

**Run it locally** (Node 24, from `procurement-system`). Start the product
with the `FOUNDRY_*` settings above if the product's agents should use the
real model, then:

```sh
CAMPAIGN_TARGET_URL=http://127.0.0.1:3000 CAMPAIGN_EVIDENCE_DIR=<dir-outside-the-checkout> \
CAMPAIGN_SIMULATED_SECONDARY_CONFIRMATION=positive CAMPAIGN_SCENARIOS=open-two-suppliers,case-001 \
npm run campaign
```

| Setting | Meaning |
|---|---|
| `CAMPAIGN_TARGET_URL` | The product to act on. Required. |
| `CAMPAIGN_EVIDENCE_DIR` or `CAMPAIGN_EVIDENCE_REGISTRY` | Where evidence goes. One is required; without it the job refuses to run. |
| `CAMPAIGN_PROFILE` | `ci-local`, `deployed` or `developer-local` (default). Recorded in every result. |
| `CAMPAIGN_SCENARIOS` | `all`, `tenders`, `contracts`, `agents-off` (the no-agent arm only), `comparison` (each award tender in both arms) or a comma-separated list of scenario ids. The agents-off arm runs only when selected. |
| `CAMPAIGN_MODES` | `scripted,model-driven` (default) or one of them. |
| `CAMPAIGN_MODEL_ENDPOINT`, `_DEPLOYMENT`, `_NAME`, `_VERSION` | The model that plays the synthetic people. Locally also set `AZURE_TENANT_ID` and `FOUNDRY_AZURE_SUBSCRIPTION_ID` for the Azure CLI sign-in. Without a model, model-driven runs are recorded as `incomplete` and no endpoint is called. |
| `CAMPAIGN_SIMULATED_SECONDARY_CONFIRMATION` | Local simulation only (`positive`). Refused in the `deployed` profile. |
| `CAMPAIGN_MAX_TURNS` | Model turns per stage, default 24. |
| `SYNTHETIC_ACCESS_KEY`, `EXPECTED_RELEASE_IMAGE` | For a private deployment: the access key and the release the job expects to find. |

The job prints one content-free JSON line. `npm run campaign` exits 0 when
the campaign ran and its evidence is preserved, and 1 on an infrastructure
failure.

**Evidence.** Under `campaigns/<campaign>/`: `summary.json`,
`campaign-manifest.json` and, per run in
`tenders/<scenario>/<mode>/`, `run-record.json` (content-free),
`oracle-observations.json` (for contract scenarios), `observations.json`,
`actor-transcript.json`, `requests.json` and `workspace.sqlite`.
`campaign-manifest.json` is the input of the KPI reports: one unit per tender
run with its `image`, `imageSha256`, `mode`, `fixtures`
(`needCase`, `limitsTender`, `reviewTender`) and declared labels. Every
tender appears once per mode; the two are one tender run twice. Workflow,
buyer context, competitiveness and response SME status come from product
records where available; missing records are unknown, not manifest labels.

**Judging.** From the repository root, with `oracle/requirements.txt`
installed:

```sh
PYTHONPATH=procurement-system python -m campaign_oracle --evidence-dir <dir> --output-dir <dir>
PYTHONPATH=procurement-system python -m unittest discover -s procurement-system/tests/campaign_oracle
```

It replays each contract run into `oracle.run_matched_journey` and
`oracle.compare_runs` against the approved contract and writes
`campaign-oracle-result.json` and `visible-results.json`, both
content-free. It exits 1 when a check fails and 2 when no evidence was
found. Tenders without a bound contract are listed as unjudged with their
lifecycle facts.

**In Azure.** The environment template deploys a manual job
`job-procurement-<tst|qual|psim>-pri-tenders` that runs the campaign in the
`deployed` profile as the journey identity against the internal app and
pushes one evidence artifact to the evidence registry. Two one-off
deployments were made on 2026-12-06. The registry configuration now belongs to
the shared-resource promotion path below. The existing evidence and Foundry
role grants remain an owner action; that path does not replay or change RBAC.

**Workflow.** `.github/workflows/synthetic-campaign.yml` ("Synthetic tender
campaign") is manual. Inputs: `environment` (`prod-sim`, `qualification` or
`test`), `profiles` (`both`, `ci-local` or `deployed`), `scenarios` (an
optional comma-separated selection for both profiles; a trailing `*` selects
by prefix), `browser_journeys` (`auto`, `only` or `never`) and
`evidence_execution` (the name of an earlier execution of the environment's
campaign job, to retrieve and judge its preserved evidence without starting
the job again). The
`ci-local` job starts an ephemeral product on the runner and runs the
contract scenarios with the real model. It then runs the bilingual keyboard
journeys (`tests/browser/run-journeys.mjs`) in the runner's browser when the
commit has them: with `auto` only when no scenario selection is given, with
`only` without the contract scenarios. Until the shared model bundle is
promoted, actors and personas default to the existing EU product deployment
and share its quota. After verifying the dedicated deployments, set the
protected environment's `PROCUREMENT_CAMPAIGN_MODEL_DEPLOYMENT` to
`campaign-actors-gpt-5-4-mini` before application promotion, and dispatch
`dedicated_models=true` for the runner-based actors and browser personas.
The product model is also a promotion parameter
(`PROCUREMENT_FOUNDRY_MODEL_DEPLOYMENT`, `_NAME`, `_VERSION`). Rolling back to
the retained `gpt-4.1-mini` deployment is a variable change; see
[the successor decision](../docs/decisions/model-successor-gpt-5-4-mini.md).
Request parameters follow the configured model name: GPT-5-family models get
`max_completion_tokens` and `reasoning_effort` (default `none`, configurable
through `FOUNDRY_MODEL_REASONING_EFFORT`, `CAMPAIGN_MODEL_REASONING_EFFORT` and
`MATCH_MODEL_REASONING_EFFORT`), and temperature 0 only while reasoning is off.
The deployed profile uses the promoted job's configuration, not that input.
The `deployed` job starts the
environment's private job, waits, and pulls the evidence artifact tagged with
the job execution. Both judge the evidence with the oracle at the dispatched
commit, using `oracle.campaign` when that commit has it. `publish` writes
the attested artifact `campaign-result-<attempt>` with `campaign-result.json`
and `visible-results.json`, listing the profiles separately, and
`stage-outcomes-<profile>.json` with each run's and stage's status, reason
and operation names. Evidence files never become workflow artifacts.

**Control runs.** A contract scenario can declare extra runs in which the
runner applies one fault itself (an unreachable model endpoint, a journey
stopped after its first stage, observations not read). They are written under
`campaigns/<campaign>/controls/`, never change the campaign's status and never
run in the `deployed` profile. The oracle uses those of `match-001` to judge
MATCH-002.

**Rate limits.** The product's agents, the synthetic actors and the browser
journeys share one model deployment (500 requests and 500,000 tokens per
minute; the first run on a runner was rate-limited at 50). A synthetic actor's model call waits
out an HTTP 429 (up to ten waits of at most 60 seconds) and the run record
counts the waits in `cost.model_throttled_waits`. The product's inference
client waits at most twice, 20 seconds each, because a person is waiting on
it; after that the agent request fails closed as before.

**Limits.**

- The campaign's own actors use no browser. They call the portal routes and
  the gateway, and every record says so. The browser journeys are a separate
  runner that the workflow starts in the `ci-local` job only.
- The campaign's supplier agent is a Node gateway client by default. A stage
  that declares `sdkAgent` runs through the Python SDK instead (scripted) or
  as the reference agent on Agent Framework (model-driven), but only in the
  local profiles: the SDK refuses non-local origins and the release image
  has no Python. Set `CAMPAIGN_PYTHON` to an interpreter with
  `./supplier-sdk[agent-framework-live]` installed. Where that is missing
  the stage is `incomplete` and says so.
- A tender is composed from fixture slices. The award runs on the review
  fixture's seeded offers, not on the offers submitted earlier in the same
  tender. Lots are unsupported.
- Observers are mock read-only identities of the same application, so the
  product-side oracle step reports matched pairs as `inconclusive` at best.
- The workflow's `ci-local` profile has run twice on a runner; after the
  deployment's capacity was raised every scenario ran. The deployed job has
  run once in prod-sim and completed, but the workflow could not retrieve its
  evidence, so no deployed result has been published. The fixes made since
  have not run on a runner. One repetition per mode; no statistical claim.
- The evidence registry is tamper-evident and append-only by role, not a
  write-once lock, and has no retention rule.

Scenario authors: see `src/campaign/CONTRIBUTING.md`.

## Synthetic supplier offer submission for ticket #93

The local supplier gateway supports `POST /gateway/v1/cases/<tender>/offers`
(and the unversioned compatibility path) for an agent with a current
organisation-and-tender-scoped `submit-offer` assignment. It accepts an action
ID, offer and signed version IDs, amount, evidence references, and the
synthetic offer content. The exact version, content, and amount must match the
registered local offer version; the current case limits must be published and
the amount must remain within their maximum. Required evidence must exist and
be accessible. Successful actions update the supplier's current offer only
after the configured synthetic confirmation boundary succeeds.

The `SupplierClient.submit_offer` SDK method uses this gateway and can return
`accepted`, `blocked`, or `retryable-failure`. Missing/inaccessible evidence,
version/content mismatch, unpublished limits, exceeded limits, and absent or late
confirmation cannot be accepted. Replaying the same action ID and request
returns its original outcome; a retry uses a distinct action ID. Suppliers can
read their own offers and attempt statuses through the gateway or their
organisation-scoped supplier portal. An assigned case-scoped auditor can read
attempt status, checked case-limit/policy versions, and evidence integrity
metadata from `/audit/offers/<tender>`.

Offer routes select configured tenders rather than fixture IDs. Readiness,
deadline snapshots, audits and the sealed offer register require an active
assignment for that tender and an eligible role. The current seeds supply
synthetic assignments; product administration of this configuration remains
open, and other workspace modules still seed fixtures without a separate profile.
Without an offer-procedure record, readiness is unavailable and submission is
refused.

All signing and confirmation are simulations. `signature_mode: simulated`
records a version equality/content check only; it is **not a real or
cryptographic signature**. The SDK's `simulated_confirmation` option and the
`x-synthetic-secondary-confirmation` header select a local test fixture; a
`positive-simulated` result is **not an actual geo-secondary receipt, regional
durability, Azure failover, or proof of a real secondary system**. Never use
this behavior for real procurement. The case, identities, access assignments,
gateway credentials, offer data, and SQLite audit/evidence snapshots are local
fixtures. They are impersonable and stored in shared application-managed
SQLite, so evidence is not independently protected or tamper-resistant.

`SUBMIT-001.json` and `SUBMIT-002.json` were unchanged and unapproved when
tested. The local scripted tests cover exact-version acceptance,
supplier isolation/canaries, protected-evidence scope and integrity metadata,
blocking invalid evidence/version/limit/confirmation, timeout replay, and a
new-action retry. They are not independent product evidence or model-driven
journeys, and do not establish contract acceptance. No live X-Road,
Azure, external confirmation service, real signature, or real procurement data
is used.

## Synthetic offer revision and withdrawal for ticket #95

The existing local offer endpoint also accepts a revision or resubmission using
`submit_offer` and a **new registered draft version**, and accepts
`action=withdraw`, `action_id`, and the current `offer_version` for withdrawal.
`SupplierClient.withdraw_offer` provides the gateway operation. An authorised
representative may POST the same forms to `/supplier/cases/<tender>/offers`;
both surfaces require an explicit organisation- and tender-scoped `submit-offer`
assignment. Reads remain supplier-scoped. Reusing an accepted or withdrawn
version is blocked. Withdrawal leaves no current offer, never revives a prior
version, and a later submission is allowed only by the fixture's procedure and
within its deadline. `SYN-LIMIT-002` permits resubmission; `SYN-LIMIT-001`
does not. Submission and revision still require the exact registered content,
simulated version binding, accessible evidence and published case limits.

The fixture `SYN-VARIANTS-001` requires separately evaluated variants, which
are unsupported. The officer readiness endpoint
`/officer/cases/SYN-VARIANTS-001/offer-readiness` and supplier gateway report
stop-and-escalate before processing an offer. This reports a readiness block,
not an actual escalation workflow.

Confirmation is conditional on the tender configuration for submissions,
revisions and withdrawals. When required, a missing or late simulated
confirmation produces a retryable failure, never an acknowledgement or state
change. Replay returns the original outcome; a retry must use a distinct action
ID. Conflicting replays are retained separately in the case-scoped audit.
Accepted actions, evidence snapshots and state transitions commit together;
the local audit also exposes version status, signer identity and simulated
signature legal effect `none`. Withdrawals are not represented as signed.

These are local fixture checks, **not actual geo-secondary receipt or a
cryptographic or legal signature**. `REV-001` and `REV-002` were not modified
or approved by that implementation. Local scripted tests are not independent
evidence, model-driven journeys, or real-environment validation; no live
X-Road, Azure, real recovery system, or production supplier data is involved.

## Supplier-side observation views and campaign scenarios (#91, #93, #95, #84)

`src/officer-workspace/supplier-observations.ts` adds read-only views for
identities that never act in a journey. Each accepts `GET` only.

| View | Reader | Shows |
|---|---|---|
| `/gateway/audit/cases/<tender>` | `gateway-auditor-001` | Every tender read the gateway decided (agent, organisation, X-Road member, whether it came through the stub, outcome, reason, returned content) and the offer actions agents sent through the gateway. No offer content. |
| `/audit/access/cases/<tender>` | `auditor-supplier-access-001` | The access audit events of one tender, for all organisations. |
| `/audit/offer-history/<tender>` (optional `?supplier=<organisation>`) | the tender's case auditor; `auditor-variants-001` for `SYN-VARIANTS-001` | Per supplier: every offer action, replay and conflict in order, each with the current offer it left behind, the simulated signature and the submitted content. Drafts are not shown. |
| `/officer/cases/<tender>/offer-register` | `officer-offer-register-001`, `officer-case-001` | Per supplier: current offer version and status and how each attempt ended, plus the tender's offer readiness. Never content, price, evidence or signer. |
| `/supplier/cases/<tender>/offer-history` | a representative of the supplier with `view-case` | The supplier's own history, including replays. |

The history comes from an `offer_events` table written by SQLite triggers in
the same transaction as each offer change; a replay is recorded by the offer
endpoint. Offers that were already current when the history began appear as a
`baseline` entry. The gateway records each tender read before it answers.

Fixtures added for the AGENT contracts: organisations `supplier-a` and
`supplier-b` with `supplier-admin-a`, `agent-a`, `agent-revoked`,
`supplier-admin-b`, `agent-b` and `supplier-b-portal-observer`, and tenders
`tender-a` and `tender-b`. `observer-amber-pine` is a read-only Amber Pine
representative. `offer-A-match2-v1` is the MATCH-002 draft offer.

`src/campaign/scenarios/supplier-side.ts` holds the campaign scenarios
`agent-001`, `agent-002`, `submit-001`, `submit-002`, `rev-001`, `rev-002`,
`match-001` and `match-002`. Run them locally with:

```sh
cd procurement-system
node --test tests/campaign/supplier-contracts.test.mjs tests/end-to-end/supplier-observations.test.mjs
```

Limits:

- The views read the product's own database under impersonable mock
  identities. They are separately scoped, not independently protected.
- `submit-002` and `rev-002` declare `simulatedConfirmationFaults` for the one
  action that must miss its secondary confirmation. The campaign client
  applies it to the local simulation. A deployed environment ignores it, so
  there that action is confirmed and the timeout checks fail or stay
  inconclusive.
- AGENT-001's agent stage runs through the Python supplier SDK, so the
  scenario is limited to the `ci-local` profile and needs a Python runtime
  with the SDK (`CAMPAIGN_PYTHON`); without one the stage is incomplete. The
  client hop of `permitted-sdk-route` is self-declared by the client.
- REV-001's two signature checks are read under the evidence names of the
  amended contract ("... of the revision v2 action", "... of the resubmission
  v3 action"). Against the earlier contract text both are inconclusive.
- The MATCH comparison checks are judged on the pair by the oracle step, not
  by these scenarios. This is not contract acceptance or qualification.

See the [decision](../docs/decisions/supplier-side-campaign-observations.md)
and its [assumptions](../docs/assumptions/supplier-side-campaign-observations.md).

## Synthetic offer review for ticket #96

`SYN-REVIEW-001` is a closed-deadline fixture with published, fixed synthetic
criteria and accepted offer history in the existing offer tables. The local
officer `officer-case-001` records opening with
`POST /officer/cases/SYN-REVIEW-001/reviews/open`. Before opening, review and
audit reads are sealed. The officer starts a supplier-specific session at
`POST .../reviews/start` with `supplier_organisation` and `offer_version`;
only the current accepted version and its integrity-checked submitted evidence
enter that context. `POST .../reviews/<review_id>/complete` takes the simulated
status `completed`, `failed`, or `uncertain`. No model runs: the officer
selects the synthetic result. Failure or uncertainty alerts the officer, does
not exclude the supplier, and permits `POST .../reviews/manual` with the same
supplier and current version, all evidence references and a `rationale_ref`.
Manual assessment is final for that version and criteria; delayed or
out-of-order results are retained as rejected, not substituted.

The officer's `GET .../reviews` and case-scoped
`GET /audit/reviews/SYN-REVIEW-001` (fixture auditor `auditor-limit-001`)
show opening, criteria, evidence references, actors, review history and the
selected current assessment. Historical or stale reviews are not selected.
Supplier offer reads remain organisation-scoped. The replacement
regression test changes local fixture state directly; it is not an end-to-end
revision-after-opening journey.

This is a local synthetic simulation: identities, authority, publication,
opening, signatures and secondary confirmation are not real; SQLite evidence
is application-managed, not independently protected. No configured model,
Azure, live X-Road, independent scripted evidence, or model-driven journey
is included. `REVIEW-001` and `REVIEW-002` were not changed or approved by
this work; the local tests are not contract qualification or acceptance.

## Synthetic award for ticket #99

The officer's case page links to `/officer/cases/SYN-REVIEW-001/award/portal`.
Open the offers and complete the existing version-specific reviews first. The
page provides review, assessment, comparison, inspection, decision and
signature forms; after each response, return and refresh the page. The fixed
published fixture rubric is C1 officer eligibility and C2 specification/price
value from 0 to 5, higher better. It is a separately versioned synthetic rubric,
linked to the existing review criteria; unsupported rubrics fail closed.
Previously opened databases without that rubric also fail closed; use a fresh
local database rather than retroactively publishing criteria.

The officer records a reasoned assessment and the complete submitted evidence
references for each exact current accepted offer. Corrections append rather than
overwrite. `unresolved` represents material eligibility **or outcome**
uncertainty; an uncertain or failed advisory review cannot itself exclude an
offer. An unresolved assessment escalates to the shared human reviewer queue;
missing reviews or assessments block comparison. No eligible offers produce an
escalation, not an invented comparison. Returned escalations require changed
inputs before continuing; a stop remains blocking.

`POST .../award/comparison` creates an immutable snapshot of all current offers,
reviews, evidence, human determinations and criteria; its recommendation is
the unique highest eligible score, or null on a tie. After explicit inspection,
the officer may record a reasoned selection of an eligible supplier. An input
change invalidates the comparison and any unsigned award; generate and inspect
a new comparison. `POST .../award/sign` requires the exact latest award ID and
current comparison. A signed award remains immutable; a subsequent decision
must identify the last signed version and explain the formal correction.
Delayed advisory results are retained as rejected results and cannot overwrite
an officer correction. `GET .../award` and the case-scoped
`GET /audit/awards/SYN-REVIEW-001` preserve the evidence and history. The
award audit export uses the dedicated fixture identity `auditor-award-001`,
scoped to `SYN-REVIEW-001`. These are privileged views; supplier reads remain
organisation-scoped.

Every signature is **simulated and legally invalid**, not cryptographic or
legally effective. The fixed impersonable officer and auditor identities are
not real identity or current institutional authority. SQLite
is application-managed and not independent evidence. These scripted tests do
not constitute independent contract judging; no model-driven journey or
independently protected evidence was run. AWARD-001/002 lacked approval records
on this branch when tested and were not changed; acceptance remains
inconclusive. The fixture is not a general procurement engine, and no Azure or
live X-Road was used.

### Review and award fixture tenders (#96, #99)

Review and award use stored tender configuration and active, case-scoped
assignments. Fixture inputs live in `src/campaign/fixtures/review-tenders.ts`;
they include the approved REVIEW and AWARD scenario contracts, not only
`SYN-REVIEW-001`. Product administration of this configuration remains open.
Each has its own fictional officer, auditors, offers and records, and its
routes take the tender identifier (`/officer/cases/<tender>/reviews`,
`/officer/cases/<tender>/award`, `/audit/reviews/<tender>`,
`/audit/awards/<tender>`).

| Tender | Contract | Officer | Auditor |
|---|---|---|---|
| `SYN-REVIEW-001` | none (demonstration) | `officer-case-001` | `auditor-limit-001` (reviews), `auditor-award-001` (awards) |
| `SYNTH-TENDER-R1` | REVIEW-001 | `fictional-officer-01` | `auditor-review-001` |
| `SYNTH-TENDER-R2` | REVIEW-002 | `fictional-officer-01` | `auditor-review-002` |
| `TENDER-SYN-001` | AWARD-001 | `officer-syn-001` | `auditor-award-syn-001` |
| `CASE-MISSING-ASSESSMENT`, `CASE-MATERIAL-UNCERTAINTY`, `CASE-NO-ELIGIBLE-OFFERS` | AWARD-002 | `officer-syn-002` | `auditor-award-syn-002` |

What the fixture tenders add:

- **Fixture inputs only.** Offer versions, evidence references, criteria
  versions, organisations and identities are seeded as the contracts' fixtures
  describe. Reviews, assessments, comparisons, awards, signatures and all
  timestamps are recorded only when a synthetic person acts.
- **Submission windows.** All fixture tenders but `TENDER-SYN-001` have a
  closed window and seeded accepted offers. `TENDER-SYN-001` seeds draft offer
  versions and published case limits, and takes offers through the supplier
  gateway for 600 seconds after its workspace is seeded
  (`SYNTHETIC_SUBMISSION_WINDOW_SECONDS` overrides this). The officer reads
  `GET /officer/cases/<tender>/reviews/window` for the deadline and the
  product's current time, and can open only after the deadline. The award
  audit export lists `current_submissions`, each with the exchange the X-Road
  stub's message log holds for it, or none: the exchange that told the caller
  the submission was accepted, or failing that the first one that carried the
  action.
- **Record references.** An officer may pass `review_reference`,
  `comparison_reference` or `award_reference` to name a new record instead of
  receiving a generated identifier. A malformed or used reference is refused.
- **Sealed review requests.** A review requested before opening is refused and
  recorded with the context the reviewer was given, which is none. The review
  audit export lists these under `context_requests`; a request made after
  opening is listed with a hash of its context, never the content.
- **Read-only views.** `viewer-review-001`/`-002` may read the review state of
  their tender and nothing else. `GET /audit/award-cases/AWARD-002` exports the
  three AWARD-002 cases together. `GET /supplier/tenders/offers` shows a
  representative their own organisation's offers across the tenders they are
  assigned to.
- **Audit-only derived state.** The award audit export adds each current
  offer's review and eligibility state, a `recommendation_state` that says what
  blocks a recommendation, the rubric results of each comparison, the deciding
  officer's role and the tender's escalations. The officer's own `GET .../award`
  keeps the record view.
- **Correction reason.** An assessment that corrects an earlier one may carry
  `correction_reason`.

The review history carries each agent review's original advisory flag and
score (`ai_advice`). Escalations are append-only in the store, and the
escalation audit export says so only when the enforcing triggers are present.
The identities are fictional and impersonable, and the exports are
application-managed, not independently protected evidence.

## Deployment and recovery implementation for ticket #86

Ticket #86 adds a deployable azd/Bicep environment and executable deployment and
recovery evidence paths for contracts `DEPLOY-001` and `DEPLOY-002`. That work
did not edit or approve either contract. The private datastore validation
below does not establish deployment qualification or contract acceptance.

The officer workspace remains an insecure, impersonable synthetic prototype. It
listens on `127.0.0.1` unless `SYNTHETIC_PRIVATE_DEPLOYMENT=internal-container-apps`
is set together with `SYNTHETIC_ONLY=true`, `REAL_RIA_CONNECTION=false`, a
32+ character `SYNTHETIC_ACCESS_KEY`, a digest `RELEASE_IMAGE`, `AGENT_VERSION`
and `DEPLOYMENT_ENVIRONMENT`. In that mode every request except `/healthz`
needs the `x-synthetic-access-key` header. Never expose it publicly.
The [Front Door origin hand-off](../docs/decisions/front-door-origin-handoff.md)
describes the default-disabled private-origin opt-in and its authentication,
origin restriction and approval gates; it does not authorize public exposure.

Before changing regional infrastructure, run the opt-in Azure template check. It
runs read-only preflight validation and what-if for the single-region test and
two-region qualification environments. It covers `main.bicep` and also checks the
nested `modules/environment.bicep` directly, because top-level checks do not
validate nested templates:

```powershell
az login
$env:PROCUREMENT_TEMPLATE_WHATIF = '1'
$env:PROCUREMENT_REGISTRY_RESOURCE_ID = '<shared registry resource ID>'
node --test tests/end-to-end/deployment-template-whatif.test.mjs
```

`npm test` skips it without these variables.

What is deployed (`infrastructure/main.bicep`, Azure Verified Modules plus explicit SQL/private-link resources):

- One resource group per environment, `rg-procurement-<test|qualification|prod-sim>-synthetic`,
  tagged synthetic-only. `test` deploys Sweden Central only; `qualification`
  and `prod-sim` add a France Central warm standby (`standbyLocation`). Decision
  #39 and draft `DEPLOY-001`/`DEPLOY-002` name West Europe, but West Europe SQL
  is `ProvisioningDisabled` for the sandbox subscription, so France Central is
  used until the region is revisited. The collector reports the observed
  `France Central`; it does not claim the contract's West Europe topology.
- Per region: an internal Container Apps environment in its own VNet with public
  network access disabled, an internal-ingress single-replica app, a manual
  private journey job, and a Key Vault (RBAC, purge protection, private endpoint,
  no public access) holding the azd-generated synthetic access key.
- Runtime, journey, schema-scoped migration, database bootstrap and deployment managed identities.
  The deployment identity trusts only `repo:JoranBergfeld/procurement-automation:environment:<env>`.
- A private, Entra-only Basic 5-DTU Azure SQL database (2 GB). Two-region environments
  have an equal-sized active geo-secondary and a **manual** failover group. SQL
  private endpoints, private DNS and VNet peering keep either SQL endpoint
  reachable from either application region. There are no SQL passwords or public SQL access.
- The image is referenced by digest only; `azure.yaml` has no `services` and its
  preprovision hook (`scripts/preprovision-check.mjs`) refuses tags, unknown
  environments and unexpected resource groups.
- `infrastructure/shared-registry.bicep` defines the existing Premium registry;
  its shared-resource promotion is separate from application promotion.

Executable paths (dry run unless `--execute`; every Azure call names `--subscription`):

- `npm run deploy:promote -- --image <registry>/<repo>@sha256:<digest> --agent-version <v> [--execute --subscription <id>]`
  verifies provenance and SPDX attestations, then provisions each environment
  in order. `--sql-identity-split` (default `PROCUREMENT_SQL_IDENTITY_SPLIT`,
  else `disabled`) selects the shape. `disabled` is the legacy single-stage
  promotion: one `procurement-<env>-<phase>` deployment of the frozen
  `infrastructure/single-stage/main.bicep` into the release group, with
  `--stages` and `--release-resource-group` rejected. `enabled` splits it.
  `--stages release,data` (the default) then selects the scopes:
  `release` provisions `release.bicep` into the release group as
  `procurement-<env>-release` and writes the ledger; `data` provisions
  `data.bicep` into `<release group>-data` as `procurement-<env>-data-<phase>`
  and needs `--release-resource-group` when run alone. The workflow runs them as
  separate jobs under separate identities (see "SQL access boundary" below).
  The data scope runs in two phases. The `datastore` phase (`azd provision` with
  `PROCUREMENT_DEPLOYMENT_PHASE=datastore`, Bicep `deploymentPhase`) creates or
  updates SQL, the SQL-capable identities and the SQL jobs for the new digest,
  but no application revision. SQL bootstrap and
  migration (with its replication wait where a geo-secondary exists) then run.
  Only after both succeed does the `application` phase create the revision
  for the same digest, followed by the permission probes and the private
  journey, whose job the release scope already holds. Each phase writes its own `provision` ledger row with
  `details.phase` and the `release_image` azd reports; a mismatching image, a
  failed or timed-out bootstrap or migration stops the stage before any new
  revision exists. It appends `promotion-ledger.jsonl` and stops at the first
  failure. The dry run prints the same plan.
- `npm run deploy:collect -- --subscription <id>` reads ARM state read-only and
  the ledger and prints DEPLOY-001 selectors. Unobserved values stay `null`.
  `--ledger <file>` may be repeated; files are read in the given order (earlier
  runs first) and a named file that is missing is an error. Earlier runs'
  ledgers are needed when stale inactive revisions from those runs still exist.
  `observation_gaps` reports missing or incomplete required stages (`test`,
  `qualification`, `prod-sim`), including stages omitted by `--environments`.
- `npm run deploy:recovery -- --sql-failover ...` fails the SQL failover group
  over and back around regional journeys and writes DEPLOY-002 and GEO
  evidence; see "Regional recovery exercise" below. Without `--sql-failover` it
  is the earlier workflow-only exercise: it records business-owner approval,
  deactivates the qualification primary revisions, runs the standby journey and
  does not reactivate the primary. `--replay <log.jsonl>` rebuilds evidence from
  a recorded or controlled-clock log.

Known gaps, reported honestly by the evidence as `null`, `unknown` or false:

- The durable adapter below is a bounded checkpoint prototype, not a native
  relational port. SQL permission/migration selectors remain `null` without
  successful, matching-identity SQL probes for every environment.
  The delegated target architecture and side-by-side migration plan are in
  [System of record for real use](../docs/decisions/system-of-record-real-use.md);
  owner ratification, the relational application path, load testing and Ledger
  verification remain open.
- Each stage now migrates before it creates the application revision (see
  `deploy:promote` above); this has not yet run live, including the first
  provision of an empty environment. The collector reports
  `replication_wait_completed_before_deploy` true only when, per environment,
  the active release's own successful `schema-migration` ledger step precedes
  its first revision and names a migrate-job execution that ran the active
  image, ended before that revision and logged a `schema-migration` statement
  from the same image. Those statements' `applied` versions must equal exactly
  the migrations the database attributes to the active image (empty for a
  release adding no migration). Where a geo-secondary exists, each statement
  must report a completed `geo-secondary` wait confirmed before the revision,
  and every applied migration, whichever release applied it, must have
  confirmed replication before it. A single-region environment (`test`) has no
  secondary: its statement must say `single-region` with no wait required, and
  its ledger rows stay unconfirmed. Executions from before this change logged
  no statement, so the selector stays false until a new promotion.
- `deployment.identity.isolation`, `deployment.migration.evidence` and
  `deployment.datastore` are all-or-nothing: one environment without a current
  SQL probe from each identity makes all three `null`. A read-only collection
  on 2026-12-05, during a promotion, found valid probes for `test` and
  `prod-sim` and a missing or stale runtime probe for `qualification`. The
  collector now names the cause (probe output not yet in the workspace, a probe
  older than the active revision, or a different identity), so the remedy is
  clear: wait for ingestion or run the probe job again.
- Offer actions are now confirmed on the geo-secondary (see "Offer
  geo-confirmation" below). A planned SQL failover and failback was exercised
  twice in the isolated datastore group and once in qualification. Recovery point in
  an unplanned outage and ledger-digest evidence remain unavailable.
- A GitHub OIDC promotion completed all stages after trust and grants were
  bootstrapped. Earlier DEPLOY-001 evidence had null identity-isolation,
  migration and datastore fields, mixed digests and an OIDC-subject mismatch.
  As of 2026-12-05, a [later promotion](https://github.com/JoranBergfeld/procurement-automation/actions/runs/47541261654)
  was waiting for test-environment approval.
- Real recovery timing is wall-clock and is not a production SLA.

Bootstrap order for the existing sandbox (only after an approved target subscription):

Cost allocation tags use interim delegated defaults `cost-center=procurement-synthetic`
and `owner=JoranBergfeld`, pending owner ratification. Protected environment variables
`PROCUREMENT_COST_CENTER` and `PROCUREMENT_RESOURCE_OWNER` optionally override them
for application promotion; unset or empty variables do not block promotion. For
shared resources, overrides belong in the reviewed `shared-resources.json` target
parameters instead. Current deployments and alert gaps are described in the
[cost decision](../docs/decisions/cost-tags-and-alerts.md); do not use manual
deployment commands in place of the gated, attested-promotion workflow.

Promotion also merges these tags onto the environment resource group and its
`id-procurement-<environment>-release` identity, keeping existing tags; it changes
no other identity property. The bootstrap below tags newly created groups and
identities; the shared resource group and build identity are tagged only there.

Daily cost alerts are off (`PROCUREMENT_COST_ALERTS_MODE=disabled`) pending owner
ratification ([#192](https://github.com/JoranBergfeld/procurement-automation/issues/192)).
When enabled, a scheduled job reads the environment resource group's daily
actual cost and three log alerts (threshold, anomaly, collection failure) notify
the monitoring action group. Enabling requires `PROCUREMENT_COST_CURRENCY`,
`PROCUREMENT_COST_DAILY_THRESHOLD`, `PROCUREMENT_COST_ANOMALY_PERCENT` (above 100)
and `PROCUREMENT_COST_ANOMALY_FLOOR`, plus an owner action: the release identity's
role-delegation condition must also permit Cost Management Reader
(`72fafb9e-0641-4937-9268-a91bfd8191a3`), or provisioning fails.

1. The owner configures the shared-resource environments, identities and scoped
   permissions described in the shared-resource decision below.
2. The owner reviews the shared-resource what-if and, when ready, dispatches and
   approves the `shared` target of `Attested synthetic promotion`.
3. Bootstrap the application environments and their Azure OIDC identities below.
4. After approval, manually dispatch the `application` target from a
   reviewed ref. It builds once and promotes the same digest through all stages.
   Each stage waits for SQL bootstrap, migration and both permission probes
   before running the private journey.
5. Download the three promotion ledger artifacts and pass them to
   `deploy:collect` as repeated `--ledger` options in promotion order (earlier
   runs' ledgers first) to observe the real resources in all environments. A successful workflow alone
   does not approve the contracts or establish qualification.

Registry pull grants are created before the Container Apps environment and its
app and job, so the first pull by managed identity does not race the grant.
`minReplicas` defaults to 0 for `test` (scale to zero) and 1 elsewhere. Without
Docker, `az acr build` builds remotely and never puts registry credentials on the
local machine; such an image has no GitHub attestation, so DEPLOY-001 evidence
reports its attestation as unverified and `deploy:promote` refuses it.

### Durable regional checkpoint datastore (#86, #98)

**This is a whole SQLite checkpoint persisted in one Azure SQL row, not a
normalized relational Azure SQL store.** The domain still executes SQLite
queries. `WORKSPACE_STORAGE=sqlite` (the default) retains the ordinary local
file and requires no Azure connection. Azure Bicep sets
`WORKSPACE_STORAGE=azure-sql-checkpoint`, `AZURE_SQL_SERVER` (the failover-group
read/write listener when present), `AZURE_SQL_DATABASE`, and the runtime
managed identity's `AZURE_CLIENT_ID`. There is no password or CLI-token
fallback. A failed SQL connection never falls back to local persistence.

`src/storage/workspace.ts` and `checkpoint.ts` provide the same domain-operation
boundary. In checkpoint mode each request downloads the authoritative
checkpoint, applies the idempotent workspace initializer to the embedded SQLite
image, runs the operation in a temporary SQLite file, and uploads the
result with a monotonically increasing version and SHA-256 integrity check.
SQL `SERIALIZABLE`, `UPDLOCK`/`HOLDLOCK` and a version predicate protect the
compare-and-set (CAS). Concurrent or stale writers fail closed; they are not
silently retried. A buffered HTTP response, including redirects and error
bodies containing audit outcomes, is released only after the checkpoint
transaction commits. A failed operation is discarded. A process restart
reloads the committed checkpoint, not a local cache. If SQL commits but the
response is lost, clients must reconcile/replay their domain action ID;
transport delivery is not exactly-once.

Limits: **16 MiB per checkpoint**, one complete download/upload per application
request (including reads that append audit records), **single-writer
serialization per process**, and cross-process/region CAS conflicts rather
than horizontal write scaling. The app remains one replica per region.
Throughput is **not benchmarked**; at most one domain operation per process
can finish per complete SQL round trip, SQLite execution and checkpoint
upload. This is intentionally for low-volume synthetic use. Streaming HTTP
responses are rejected. The SQL service's 2-GB data-size limit is not the
supported checkpoint size; log and backup limits/billing are Azure-managed.
The runtime can rewrite the embedded SQLite audit history along with the rest
of its checkpoint. Durability is not independent protection or tamper resistance;
this is not SQL Ledger, an immutable audit store or a ledger-digest RPO proof.

### SQL ledger system of record (#153)

`WORKSPACE_STORAGE=azure-sql-ledger` replaces the checkpoint with SQL ledger
tables in the same database ([decision](../docs/decisions/system-of-record-real-use.md),
pending owner ratification; not deployed). Each replica keeps a disposable
SQLite cache restored from `procurement.workspace_row`. Every domain operation
first catches up from `procurement.workspace_change`, then runs in a SQLite
session; the changeset's rows are appended as one numbered, hash-chained change
(`src/storage/ledger-store.ts`, `azure-sql-ledger.ts`). `workspace_change` is an
append-only ledger table and `workspace_row` an updatable, system-versioned
ledger table, both created by additive migration v2. A change must follow the
head directly, so a stale writer gets a `Checkpoint conflict` and the HTTP
layer retries it as before. More than one replica can write safely; writes are
still globally sequenced, so they cap at roughly one per SQL round-trip.
`checkpoint.format_version` (1 checkpoint, 2 ledger) says which store is
authoritative; the other store fails closed. The offer fence confirms the
committed ledger head on the geo-secondary.

`npm run load:ledger` runs the load test against an in-memory ledger
(`LOAD_REPLICAS`, `LOAD_OPERATIONS`, `LOAD_HOT_SHARE`, `LOAD_READ_SHARE`,
`LOAD_MAX_ATTEMPTS`, `LOAD_BACKOFF_MS`, `LOAD_LATENCY_MS`). With
`LOAD_TARGET=azure-sql-ledger` and `ALLOW_LEDGER_LOAD_TEST=true` it targets the
configured database; the append-only ledger keeps its rows, so run it only
against an approved environment. Results and limits are in the
[assumption record](../docs/assumptions/system-of-record-ledger.md).
`tests/end-to-end/ledger-sql.test.mjs` runs the full import, race, verify and
export path against a real SQL Server when `LEDGER_SQL_TEST_SERVER`,
`LEDGER_SQL_TEST_PORT`, `LEDGER_SQL_TEST_USER` and `LEDGER_SQL_TEST_PASSWORD`
are set; otherwise it is skipped.

### Case-scoped crypto-shredding (#202)

Additive migration v3 creates `case_change` (append-only Ledger), `case_row`
(updatable Ledger with encrypted history), and deletable, **non-ledger**
`case_data_key`. This requires a database with table-level Ledger, not a
Ledger-only database that automatically makes the key table immutable.
RLS filters current rows, history, change metadata and keys using
`SESSION_CONTEXT('case_id')`, and blocks cross-partition inserts/updates.
Each partition must uniquely identify a tenant and case.

`WORKSPACE_STORAGE=azure-sql-case-ledger` starts the officer server on these
tables (`src/storage/case-workspaces.ts`). Each tender workspace registered by
the campaign operator is its own case partition; everything else is the
`shared-synthetic` partition. The partition is chosen from the tender
registry, never from a request field, and unregistered or cross-tender ids are
refused. Before first start, migrate a synthetic workspace with
`STORAGE_COMMAND=migrate-to-case-ledger` and `ALLOW_CASE_LEDGER_MIGRATION=true`
(see below); the server refuses an empty shared partition. Image-mode servers
refuse a migrated tender instead of reading it as empty.
`CASE_LEDGER_SYNTHETIC_RETENTION_DAYS` optionally expires tender and case partitions
for exercises; it never applies to the shared partition.

Known gaps: the legacy checkpoint, v2 ledger and migration source image stay
as unshreddable plaintext, so this is acceptable only for synthetic data. The
legacy store is not fenced after migration; stop image-mode servers first.
Release can race a write that already passed the registry check. A failed
shared commit after seeding orphans that partition. Offers fail closed because
this mode has no geo-secondary fence. Entra case-ledger startup remains refused
while route integration, inference-journal fencing and retention, and X-Road
routing are incomplete.

Partition contents: a new tender partition is seeded by the same
`initializeWorkspace` as an image-mode tender. It therefore holds the full
deterministic synthetic baseline (many synthetic cases and offers) plus that
tender's own writes. Isolation means a partition receives no writes from the
shared partition or other tenders. It does not mean a partition holds a single
case. Case partitions differ: see below.

Case partitions (`src/storage/case-partitions.ts`, pending ratification): a
case can have its own `case_<reference>` partition. References must match
`^[A-Z0-9-]{1,80}$`. The shared `case_partition_map` is the authoritative
case-to-partition map, and a content-free stub `cases` row stays in shared so
account grants and foreign keys still resolve. `CASE_LEDGER_SPLIT_CASES`
(comma-separated) splits named legacy cases during migration, before shared
is first seeded. Authorization tables stay shared; a case with other leftover
mentions is recorded as unassigned and is not routable. New case partitions
use the minimal seed `initializeWorkspace(db, { fixtures: false })`. In local
HTTP/store tests, assigned Entra users can read case and measurement context,
see the officer queue across assigned partitions, edit and approve requirements,
publish and amend case limits, and edit and validate notices through the
mapped partition; assigned reviewers and suppliers can read their limit views,
and auditors can read case evidence. Supplier questions, manual reviewed
clarifications and their audit are routed using current shared case authority;
publication snapshots shared supplier memberships as case-local recipients.
Manual negotiation actions and supplier and auditor correspondence use the
same case scope; negotiation positions snapshot shared supplier memberships,
and agent mutations remain unavailable. Supplier reads recheck membership.
Configured case-local offer reviews and manual award actions, including their
audits, use the same shared case authority. Evaluation and comparison agent
mutations remain unavailable.
Evidence requests, packages, release, delivery and audit use assigned case
partitions; opaque IDs are resolved only across current assignments, and
registration snapshots shared supplier membership. A missing assigned
partition fails the list or ID lookup closed. Cross-case or unknown-source
records in a historical package prevent export.
Supplier case-offer and response-SME routes, including draft signing and
submission, check the shared grant and membership before opening the case
partition. Successful offer views are recorded in shared before the response;
the case and audit commits are not atomic. Supplier-wide offer lists aggregate
only currently assigned member cases and fail closed if an eligible partition
is unavailable. The configured offer-confirmation policy still applies; a
case partition without a secondary fence cannot establish geo-confirmation.
Case-scoped offer readiness, deadline snapshots, registers, supplier history,
offer, gateway and A2A audits are read from the authorized partition.
Case-access audit remains in shared; routed gateway responses are recorded in
the case partition. Shared membership and actor-kind snapshots used for
eligibility and historical attribution are not atomic with case reads.
Supplier record, download and timeline deliveries are logged in the case
partition; their auditor trace uses a shared membership snapshot. Requests
denied before partition access do not create a case-local delivery event.
The snapshots and case commits are not atomic, and legacy split recipients
need a migration fix. Human escalation creation, safe workflow steps, reviewer
actions and the reviewer queue use the current shared case grants, and
escalation records carry the acting role into the partition. Officers can read
and update the case-scoped review-application
register; its submitted case is authorized before routing, and application IDs
are looked up only in that case. The queue fails closed if any assigned case
is not routable.
Officers can create a non-model synthetic case in a minimal partition, with a
shared ownership record and no automatic case grant. A retry after a lost map
commit verifies a partition-local request/context receipt before publishing the
map; different content or actors are refused and the original context is kept.
Model-driven and randomised creation are unavailable in this mode.
Buyer and supplier effort submissions check the current shared case grant and,
for suppliers, current organisation membership before accessing the partition.
The locally tested partitioned retention path records retryable historical-key
shred requests alongside deletion and reserves retired event IDs. The memory
backend was exercised; SQL v5 and the retention job still require verification.
Notice publication is routed but remains blocked unless current requirements
and SDK validation pass.
In the locally injected server, the requirement, audit, clarification,
negotiation and evaluation agents check shared global and agent-wide pauses
and local case pauses before inference and application; an unavailable shared
check fails closed. A recorded shared governing assignment is required.
These checks are not atomic with the action; case-pause and old local
assignment migration, retention and linked-workflow routing remain unresolved.
Unknown, released or incomplete cases and unsupported workflows fail closed.
This is not yet a runnable Entra case-ledger deployment. Unnamed cases stay
in `shared-synthetic`.

The locally tested partition journal recovery defers recent calls and refuses
older calls until their originating workspace can be established. A 15-minute
lease cannot prove that a model call has stopped: the runtime timer only emits
telemetry. The SQL journal also retains case references in plaintext outside
case keys. Neither safe recovery of a long-running call nor per-case journal
erasure is established.

Each record generation has its own AES-256-GCM key, scoped to its partition,
record type and row identity. Primary-key values are encrypted with the
payload. Schema, record-type names and integrity hashes remain readable
metadata: schema must contain code-owned DDL, not private record literals.
Supply an explicit expiry callback; unknown schedules default to no expiry.
`assumedRetentionExpiry` implements the conditional synthetic six-calendar-month
AI-log and three-calendar-year post-award document examples, with unknown
triggers and held records unexpired. These minimum-based examples are not
approved deletion deadlines; see [the assumptions](../docs/assumptions/records-and-retention.md).

The cache is an in-memory SQLite database, rebuilt from current primary
rows/keys before each operation and closed after every operation, including
failures. No persistent plaintext cache or cached key survives an operation.
A changed key set rejects an in-flight result or write instead of resurrecting
expired content. SQL requests set/reset the context on one connection; any
request error drops the pool to avoid reusing a possibly scoped connection.
Previously exported plaintext, process-memory forensic erasure, SQL backups
and lagging geo-secondary keys are not covered.

The administrator's bootstrap creates the `procurement_retention` role.
Bootstrap must run again after v3 and after v5 to grant only key deletion,
expiry-column reads and `key_id` reads of shred requests; promotion reruns it
after every migration as its `storage-grants` step. It can
optionally take a distinct `RETENTION_CLIENT_ID` to provision its
contained job identity. Runtime key update/deletion, and update/deletion of
shred requests, is explicitly denied.
No live identities or deployment resources are changed by this PR.
Using that job identity's managed-identity SQL settings, run
`node src\storage\case-retention-job.ts` to delete expired and shred-requested
keys and emit counts;
failures propagate. The job refuses real-data/production mode before connecting.
Its report states `primary_expired_keys_remaining`; `secondary_erasure`, polled
on `AZURE_SQL_SECONDARY_SERVER` or `no-geo-secondary-configured`; and
`backup_erasure`, the declared `SQL_BACKUP_RETENTION_DAYS` window (1-35,
otherwise `unknown`) with long-term retention `must-be-disabled-unverified`.
A secondary confirms only while it is still the read-only geo-secondary and no
longer holds any key the primary deleted in that run; a missing reader with
`AZURE_SQL_GEO_PARTNERS` set is unconfirmed (`geo-secondary-reader-missing`).
It exits non-zero while keys remain or erasure is unconfirmed. Backup erasure
is a declared bound, not an observation. Setting the data-scope parameter
`caseRetentionSchedule` (a five-field cron, empty by default) deploys the
`id-retention` identity and a scheduled `sql-retention` job; no environment
sets it yet.

`case-ledger.test.mjs` exercises store/domain isolation, expiry, minimum-based
schedules and in-flight revocation. `case-ledger-sql.test.mjs` uses the same
disposable-server environment variables as `ledger-sql.test.mjs`, verifies
RLS/keys/ciphertext/history and native Ledger after shredding, and otherwise
skips explicitly. The [decision](../docs/decisions/ledger-retention-and-isolation.md)
remains pending ratification. Real-data startup remains refused, including
until #146's case-scoped Entra roles and the remaining release gates are met.

### Managed-identity storage commands

`src/storage/command.ts` provides explicit managed-identity jobs:

- `bootstrap`: a separate bootstrap identity creates the SQL checkpoint
  table, version/checksum ledger, initial synthetic SQLite image and contained
  users by managed-identity application/client SID (`WITH SID, TYPE = E`),
  not the service-principal object ID. It never replaces an existing checkpoint.
  Bootstrap requires `ALLOW_SQL_BOOTSTRAP=true`; the owner must first grant this
  identity `db_owner` on the database as described below. It is not the SQL
  server administrator, runtime, migration, or deployment identity.
- `migrate`: the migration identity executes the additive SQL migration once
  under a serializable ledger lock, verifies all applied version/checksum
  records, refuses a read-only database and logs a `schema-migration`
  statement of what it applied (see below). It has `CREATE TABLE` and `ALTER`
  only within the `procurement` schema, plus DML on the migration ledger.
  Checkpoint DML is explicitly denied to it; it also holds `ENABLE LEDGER`
  for the ledger tables. Migration v3 additionally needs `CREATE FUNCTION`
  and database-level `ALTER ANY SECURITY POLICY`; bootstrap grants these for
  the case-scoped RLS functions and policy. Binding that schema-bound policy also needs
  `REFERENCES` on the new tables (granted on the `procurement` schema, denied on the
  checkpoint and migration ledger) and `SELECT`/`REFERENCES` on the predicate functions.
  The functions therefore live in `procurement_security`, a schema bootstrap creates
  owned by the migration identity, so no schema-wide `SELECT` is granted. Rerun
  bootstrap before applying v3; `migration-sql.test.mjs` applies v3 over a v2
  database as a login holding only these grants. The runtime has `SELECT`/`UPDATE` on the checkpoint,
  `SELECT`/`INSERT`/`UPDATE` (no `DELETE`) on the `procurement` schema for the
  ledger tables and `VIEW LEDGER CONTENT`, no schema DDL, and no access to the
  migration ledger. Any user may generate a ledger digest; SQL Server 2022
  rejects a `GENERATE LEDGER DIGEST` grant, so bootstrap does not issue one.
  These intended grants are not live evidence until probed.
- `migrate-to-case-ledger`: with `ALLOW_CASE_LEDGER_MIGRATION=true` and synthetic
  mode only, copies the authoritative legacy workspace (ledger or checkpoint)
  into case partitions using the tender registry. It verifies each tender image
  digest and is idempotent. `CASE_LEDGER_SPLIT_CASES` optionally names cases to
  split into their own partitions. The legacy source is left in place as plaintext.
- `verify-case-ledger`: verifies the v3 case ledger tables using the same
  native Ledger verification path; a generated digest remains non-independent.
- `verify-ledger`: runs `sp_verify_database_ledger_from_digest_storage` when
  external digest locations are configured, otherwise verifies against a
  freshly generated digest and reports `independent_digest: false`. Requires
  the procurement ledger tables or a Ledger-enabled database, and
  `ALLOW_SNAPSHOT_ISOLATION ON` (the Azure SQL Database default). The runtime
  `probe` runs the same verification as the runtime identity on every
  promotion and records it as `sql_ledger`; the collector reports it under
  `deployment.datastore.sql_ledger` per environment, counting only
  `verified` and listing `not-provisioned`, `failed` or `not-observed` as gaps.
  Not yet observed against live Azure SQL.
- `verify-ledger-chain`: recomputes the application hash chain over
  `workspace_change`.
- `import-checkpoint` (`ALLOW_LEDGER_CUTOVER=true`): with writes stopped,
  copies the checkpoint image into ledger change 1 and makes the ledger
  authoritative in one transaction. Idempotent; a second import into tables
  that already hold history is refused.
- `export-ledger-to-checkpoint` (`ALLOW_LEDGER_ROLLBACK=true`): rebuilds the
  image from the ledger, writes it to the checkpoint (16 MiB limit) and makes
  the checkpoint authoritative again if the head did not move.
- `probe`: each identity reports its own effective SQL permissions and SID;
  the runtime also attempts a transactional `CREATE TABLE` which must be
  rejected. The migration probe exports its ledger. The collector reads only
  successful probe-job logs whose ARM identity and image match the deployment.
  Completed executions have no live replica, so it queries the environment's
  Log Analytics workspace (`ContainerAppConsoleLogs`) through `az rest`. The
  workspace disables shared-key ingestion, so the Container Apps environments
  send logs through an Entra-authenticated diagnostic setting
  (`azure-monitor` destination); ingestion can lag a few minutes.
  Failed, missing or stale SQL observations are explicit gaps, not successful
  isolation. The ledger detects changed migration definitions, not arbitrary
  out-of-band schema tampering.
- `verify-persistence`: a synthetic, uniquely named case is written through
  the checkpoint adapter; a separate invocation must report it recovered.
  `verify-cas` sends two concurrent SQL updates from the same version and must
  observe exactly one committed writer and one stale-version rejection.
  `infrastructure/datastore-validation.bicep` and `datastore-runner.bicep`
  support an isolated private-network validation without changing the test RG.

When a secondary exists, `migrate` calls
[`sys.sp_wait_for_database_copy_sync`](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-wait-for-database-copy-sync-transact-sql)
after the schema transaction, and stamps the completed wait on unconfirmed
ledger rows. Every successful run logs one `{"source":"schema-migration",...}`
statement: its image, `applied` versions, completion time and `replication`
(`geo-secondary` with server and confirmation time, or `single-region`). The
collector reads it from Log Analytics (30 days) per migrate-job execution,
matched by the execution's replica name. That is a
**schema** fence, not an offer receipt. Offer actions have their own fence,
described next. Runtime initialization supplies missing workspace tables in checkpoints
seeded by earlier synthetic releases, using the same initializer as local
storage. It does not grant Azure SQL DDL permissions or replace the SQL migration
ledger. General versioned data upgrades still require an explicit migration
mechanism.

**Live sandbox validation (2026-12-04):** the isolated
`rg-procurement-datastore-synthetic` has a Sweden Central Basic 5-DTU, 2-GB
primary, Entra-only authentication, TLS 1.2 minimum, disabled public SQL access
and an approved private endpoint. Private ACI runners observed runtime
checkpoint `SELECT`/`UPDATE`, no database/schema DDL, and a rejected
`CREATE TABLE`; the separate migrator observed schema-scoped DDL and denied
checkpoint DML. Migration version 1 committed under `procurement_migration`;
a separate invocation applied no migrations, with both version/checksum
records retained. Two real concurrent SQL CAS writes produced exactly one
commit and one stale-version rejection. A synthetic case written through the
adapter was recovered by a separate container process.

The target West Europe SQL server returned Azure `ProvisioningDisabled` for
this subscription (as did North Europe, Norway East and Germany West Central),
so the **validation** standby was placed in **France Central** instead; the
product templates now default to France Central for qualification/prod-sim
too (revisitable if a West Europe quota exception is granted). In the validation group a
Basic 5-DTU active geo-secondary (`secondaryType: Geo`, ASYNC, seeding 100%,
link state `CATCH_UP`) and a **manual** failover group
(`sql-procurement-durable-fog`, one database, partner role `Secondary`) were
provisioned; the standby server is also Entra-only, TLS 1.2, public access
disabled, with an approved private endpoint. Runtime/migration probes and the
CAS check above were repeated through the failover-group listener with the
same results. The migration job, run as `procurement_migration`, completed
`sys.sp_wait_for_database_copy_sync` against the standby
(`replication_wait_completed: true`) and stamped `replication_confirmed_at`;
a private runner then read the identical ledger (both checksums and the
fence timestamp) **directly from the France Central secondary**. The fence
was applied after both versions already existed (the standby did not exist at
migration time), so it proves the current schema reached the standby, not
that those historical migrations waited before deployment.
These were standalone private-runner checks using unattested validation images,
not a promoted Container Apps release or all-environment collector evidence.
The shared test environment was not reprovisioned. Offer-specific geo fences,
an actual SQL failover/failback drill, measured RPO and
migration-before-application rollout remain unproven; there is no GEO-001/002
or DEPLOY-001/002 acceptance claim.

**Recurring cost estimate (public USD retail, 2026-12-04):** the Azure Retail
Prices API lists `SQL Database Single Basic`, `B DTU` and `B Secondary Active DTU`,
at **$0.161/day each** in Sweden Central and West Europe. At 730 hours/month the
pair is about **$9.79/month**; Basic does not auto-pause. Two private endpoints
at $0.01/hour add $14.60 and one private DNS zone adds about $0.50:
**about $24.89/month per two-region datastore**, before data processing,
cross-region peering/replication traffic, DNS queries, taxes, extra backups,
job execution or existing Container Apps/registry/logging/vault costs.
The single-region counterpart is about **$12.70/month** on the same assumptions.
The live validation pair (Sweden Central + France Central, where both Basic
meters list **$0.20/day**) is about **$26.08/month** on the same assumptions.
These are usage-based estimates, not an invoice or a negotiated sandbox price.
Basic avoids the minimum provisioned-vCore cost; geo-replication prevents
serverless auto-pause, so serverless is not assumed to be cheaper.
See [SQL pricing](https://azure.microsoft.com/en-us/pricing/details/azure-sql-database/single/),
[Private Link pricing](https://azure.microsoft.com/en-us/pricing/details/private-link/)
and [failover groups](https://learn.microsoft.com/en-us/azure/azure-sql/database/failover-group-sql-db).

### Offer geo-confirmation (#98)

Decision and assumptions: [`docs/decisions/offer-geo-confirmation.md`](../docs/decisions/offer-geo-confirmation.md),
[`docs/assumptions/offer-geo-confirmation.md`](../docs/assumptions/offer-geo-confirmation.md).

In `WORKSPACE_STORAGE=azure-sql-checkpoint` mode the confirmation behaviour is
declared by `OFFER_CONFIRMATION_MODE`, which Bicep sets per environment:

| Mode | Set for | Behaviour |
|---|---|---|
| `geo-secondary` | qualification, prod-sim | Acknowledge only after the geo-secondary confirms the action's commit. |
| `single-region-primary-commit` | test | Acknowledge on the primary commit; every outcome says `not-applicable-single-region`. Never GEO evidence. |
| unset | none | Fail closed: every offer action is `retryable-failure`. |

`geo-secondary` also needs `AZURE_SQL_GEO_PARTNERS` (both logical server names
of the failover group, set by Bicep) and accepts `OFFER_CONFIRMATION_TIMEOUT_MS`
(default 30000).

An offer submission, revision or withdrawal then runs as follows:

1. The action is committed as `pending-confirmation`. No offer state changes.
2. The runtime identity calls `sys.sp_wait_for_database_copy_sync` for the
   current secondary, then reads the checkpoint row from that secondary and
   requires the committed version. Link health is never used.
3. Confirmed within the timeout: `accepted`, and the offer state changes.
   Otherwise `retryable-failure` for good. Replay returns the original outcome;
   a retry needs a new action ID. Late confirmation changes nothing.
4. An acceptance is released only once the secondary also holds the commit that
   recorded it. Otherwise the caller gets HTTP 503 `acknowledgement-withheld`
   and replays the same action ID.
5. On a gateway route the exchange is then written to the X-Road stub's message
   log from the answer about to be sent, in one more commit for an acceptance or
   a withheld acknowledgement, and in the outcome's commit otherwise. If that
   cannot be written the answer is not sent and the caller replays.

Clients see the same statuses as before plus `pending-confirmation` (only on a
replay or read while an action is unresolved) and the 503 above. A request can
take up to twice the timeout. The `x-synthetic-secondary-confirmation` header is
ignored in this mode.

`GET /officer/cases/<tender>/deadline-snapshot` (officer) and the
`deadline_snapshot` field of `/audit/offers/<tender>` report whether the
snapshot is final. It is not final before the deadline or while an action is
pending, and lists no offers until it is. Each audited submission carries its
`confirmation` receipt.

Evidence and checks:

- The runtime SQL probe commits the unchanged checkpoint and reports the fence
  result as `offer_secondary_confirmation`. `deploy:collect` shows it per
  environment under `deployment.datastore.offer_secondary_confirmation`,
  together with the declared mode. A single-region or unobserved environment
  has no fence result.
- `node src/storage/command.ts verify-offer-fence` runs only that fence and
  exits non-zero if it is not confirmed.
- `node src/deployment/offer-fence-check.ts` starts this release on loopback
  against the configured datastore and submits one marker offer.
- The private journey job now also lists the recovery marker offers it can read
  and submits a new one (`offer_recovery` in its output). This does not decide
  the journey outcome unless `JOURNEY_REQUIRE_OFFER_CONFIRMATION=true`.
- `POST`/`GET /recovery/exercise/offers` serve the marker tender
  `SYN-RECOVERY-001` to the fixed fictional identities `recovery-operator-002`
  (write) and `recovery-observer-002` (read). Marker offers use the ordinary
  offer lifecycle and fence, but not supplier gateway authorisation.

**Live sandbox validation (2026-12-05, `rg-procurement-datastore-synthetic`,
unattested validation image, private ACI runner as the runtime identity):**
the fence confirmed checkpoint version 7 on the France Central secondary in
1030 ms, with matching version and hash. A marker offer submitted through the
application on loopback was accepted with `positive-geo-secondary` 1.5 s after
submission.

**Shared environments (job logs read on 2026-12-05, read-only, after the
promotion that deployed this fence):** the runtime probes in `qualification`
(22:18 UTC) and `prod-sim` (22:29 UTC) each reported the fence confirmed with
`sp_wait_for_database_copy_sync+secondary-checkpoint-read`, and each primary
journey's marker offer was accepted with `positive-geo-secondary`. The `test`
probe reported `single-region-primary-commit` with no fence. These are the
system's own job outputs, not independently collected evidence.

Limits: this is not GEO-001/002 acceptance. The receipts are produced by the
system under test, offer reads are not gated on the secondary, and an unplanned
failover can lose the record of a failed (never an acknowledged) action. No
legal timeliness, ledger-digest RPO or cross-store consistency is claimed.

**GEO-001 and GEO-002 campaign scenarios.** `src/campaign/scenarios/geo.ts`
performs both contracts' journeys in scripted and model-driven mode on fixture
tenders of their own: `GEO-T1` (supplier A submits `A1`) and `GEO-T2` (supplier
A holds accepted `A0` and revises to `A1`), seeded with published case limits.
The product's records carry those names; the scenario reports identifiers as
recorded and maps nothing. Because a real secondary confirms in about a second,
the timing comes from an exercise schedule: the fixed fictional identity
`offer-exercise-controller` posts to `/synthetic/offer-exercise-schedule` a hold
before the real fence starts, and optionally a deadline placed after the next
action's commit and a snapshot evaluation during the hold. A hold can only delay
or fail an action. Held past the timeout, the action fails and the real fence
then runs and is recorded as a late confirmation. Locally such a hold is the
labelled `late` simulation. The case audit shows `exercise_schedule`,
`deadline_snapshot_history` and each action's `replays`. The schedule is a test
control: it accepts only `GEO-T1` and `GEO-T2` and must not exist in a real
deployment.

What the scenarios observe, by the oracle's own comparison (`tests/campaign/geo*.test.mjs`
for the first two columns):

| Contract | Local simulation, both modes | Modelled two-region datastore, scripted | Real failover group, scripted |
|---|---|---|---|
| GEO-001 | 2 of 6 checks match; 4 unobserved | 5 of 6 match | 5 of 6 match |
| GEO-002 | 3 of 7 checks match; 4 unobserved | 6 of 7 match | 6 of 7 match |

Locally the checks that need an actual secondary receipt or a pending state stay
unobserved, because the simulation has neither; the oracle does not judge GEO in
the local profiles at all. `recovered-after-failover` is never observed in a
campaign run; the recovery exercise covers failover.

The real-failover-group column is a scripted run of `geo-scenario-check` on
2026-12-05 in the isolated `rg-procurement-datastore-synthetic` pair (Sweden
Central primary, France Central standby), on the `GEO-T1`/`GEO-T2` fixture
tenders, with `confirmation_mode: geo-secondary`. The one check that does not
match in each contract is `recovered-after-failover`, which is unobserved, not
failed. The model-driven mode has not been run against a real failover group,
and neither scenario has been run in a shared environment. Every GEO
observation is computed from the read-only response (the contracts name their
evidence in prose).

**Labelled simulated receipt.** Under the local simulation the product records,
for each offer action that needed confirmation, when the simulated confirmation
was applied and when the outcome was recorded. The receipt is marked
`simulated: true` with `method: "labelled-local-simulation"`, names no server or
checkpoint, and appears in `/audit/offers/<tender>` as `simulated_confirmation`,
never as `confirmation`. A late simulated confirmation is still the timeout
failure; its receipt has no confirmation instant and a `late_confirmation`
recorded after the failure. This is the simulation's own bookkeeping, not GEO
evidence.

### Regional recovery exercise (#86, #98, #28)

Decision, assumptions and research:
[`docs/decisions/regional-recovery-exercise.md`](../docs/decisions/regional-recovery-exercise.md),
[`docs/assumptions/regional-recovery-exercise.md`](../docs/assumptions/regional-recovery-exercise.md),
[`docs/research/regional-failover-evidence-consistency.md`](../docs/research/regional-failover-evidence-consistency.md).

The exercise performs a real, planned SQL failover and failback in a two-region
environment. Run it from `procurement-system` on a machine with Node 24 and a
signed-in Azure CLI:

```powershell
node scripts/recovery-exercise.mjs --sql-failover --execute `
  --subscription fa68ebb3-c4c4-4b3f-8c91-cbef4c119d77 `
  --resource-group rg-procurement-qualification-synthetic --environment qualification `
  --exercise <exercise id> --operator <who runs it> --operator-type <human|agent> `
  --authorised-operators <the same operator id> `
  --business-owner <who approved it> --approved-at <ISO time of that approval> `
  --log recovery-exercise.jsonl --evidence recovery-evidence.json
```

Without `--execute` it prints the plan and changes nothing. `--no-failback`
leaves SQL failed over. State the operator type and the approval as they
actually are; the script does not default to the contract's fictional people.

- **Identity and roles.** The Azure CLI identity needs, on the environment's
  resource group, Contributor, or the narrower set: SQL Server Contributor
  (failover group read and failover), Container Apps Contributor and Container
  Apps Jobs Contributor (revision deactivate/activate, job start and read) and
  Log Analytics Reader (journey output). No SQL login and no data-plane access
  are used; the journeys run inside the environment as its own identities.
- **What it does.** Checks the primary role; runs the primary journey, which
  must acknowledge a marker offer; deactivates the primary app's revisions;
  fails the failover group over without data loss; runs the standby journey
  until it succeeds (up to six attempts); requires the marker offer with
  verified evidence, a new acknowledged offer and a consistent evidence check;
  fails back; reactivates the primary revisions; runs the primary journey again.
- **Duration.** About 9 minutes in the isolated group and 32 minutes in
  qualification, where each of the three journeys' output is read from Log
  Analytics and took 7 to 9.5 minutes to appear. The primary application was
  stopped for about 10.5 minutes of that.
- **Release needed.** The environment must run a release that contains this
  exercise's journey (evidence check and sampled record in its output). An older
  release is detected by the first journey and nothing is failed over.
- **While it runs** the primary application is stopped. Do not run a tender
  campaign against the same environment.
- **If it stops early** (exit code 1) SQL may be left failed over and the
  primary revisions deactivated, on purpose. Restore with
  `az sql failover-group set-primary --name <group> --server <original primary> --resource-group <rg> --subscription <id>`
  and `az containerapp revision activate --name <primary app> --revision <name> --resource-group <rg> --subscription <id>`.
  The exercise refuses to start while the designated primary is not primary.
- **Outputs.** `recovery-exercise.jsonl` (every event), `recovery-evidence.json`
  (labelled `measured-real-clock-drill`: the recovery selectors plus
  `recovery.sql_failover`, `recovery.geo.*`, `recovery.evidence_consistency`
  and seconds-level recovery time). `--replay <log> --sql-failover` rebuilds it
  from a log. With `--campaign-evidence-dir <dir>` (and optionally
  `--application-version`) it also lays the drill out as one campaign with one
  run bound to no contract, which
  `python -m campaign_oracle --evidence-dir <dir> --output-dir <out>` lists as
  unjudged with its measured values.

The evidence-consistency check is also available on its own to the fictional
recovery operator and observer at `GET /recovery/exercise/evidence-consistency`.
It lists accepted offers, completed reviews and officer assessments whose
referenced evidence is missing or no longer matches its recorded hash. It does
not look inside tender workspace images and is not a ledger verification.

**Live runs (2026-12-05, `rg-procurement-datastore-synthetic`, private
container-instance runners, an agent as operator under the owner's delegated
instruction):**

| | Run 1 | Run 2 (final code) |
|---|---|---|
| Planned failover / failback | 82 s / 80 s | 54 s / 80 s |
| Outage to successful standby journey | 261 s | 138 s |
| Marker offer acknowledged before the outage, present after | yes, 32 s before | yes, 31 s before |
| New offer acknowledged in France Central, confirmed by the Sweden Central server | yes | yes |
| Sampled ordinary record present after failover | yes | yes |
| Evidence-consistency check | not yet in the image | consistent in all three journeys (8, 9, 10 decisions) |
| Whole exercise | about 9 min | about 7 min |

Both ended with the original primary restored.

**Qualification run (2026-12-06, `QUAL-RECOVERY-DRILL-01`, release from main
`eb519b5`, an agent as operator under the owner's delegated instruction):**
planned failover 102 s, failback 63 s, left restored. The drill recorded 562 s
from the outage to reading a successful standby journey; the journey itself
finished 149 s after the outage, and the rest was Log Analytics delay. The
marker offer acknowledged 622 s before the outage and the sampled record were
present after failover, a new offer was acknowledged in France Central with the
Sweden Central server confirming it, and the evidence check was consistent in
all three journeys (22, 23, 24 decisions). Evidence and limits:
[`docs/evidence/controlled-implementation/recovery-drill-QUAL-RECOVERY-DRILL-01/`](../docs/evidence/controlled-implementation/recovery-drill-QUAL-RECOVERY-DRILL-01/summary.md).
The Container Apps path has not run against prod-sim.

A real drill is measured evidence and is not judged against DEPLOY-002. That
contract fixes a controlled clock, a 245-minute outage, fictional identities, an
offer identifier and an evidence-gap outcome. While the drill still emitted
DEPLOY-002 observations the campaign oracle judged run 2 as 5 checks passed and
8 failed, all eight against fixture values. No production SLA, unplanned-outage
recovery point or ledger-digest recovery is claimed.

### Controlled-clock recovery exercise for DEPLOY-002

DEPLOY-002 is observed on a controlled-clock exercise that exists only in the
local simulation (`ci-local` and `developer-local` campaign profiles). The
product runs the same exercise logic as the drill (`runRegionalRecoveryExercise`)
on a simulated clock against simulated infrastructure: a failover group whose
roles move when asked, and regional journeys that submit and read marker offers
through this workspace's real offer lifecycle under the labelled simulation.
Authorisation, approval order, the event record, elapsed time, met or unmet and
the outcome are computed by the product from events. It is a simulation of time
and infrastructure, not a drill: both "regions" are one local workspace.

- `POST /recovery/controlled-exercises` (`recovery-exercise-controller`) opens an
  exercise from a definition in the form field `definition`
  (`controlled-recovery-exercise/v1`, type `ControlledExercise` in
  `src/officer-workspace/recovery-simulation.ts`): exercise id, regions, who is
  authorised and of what type, the business owner, the clock schedule, the
  seeded submission, and whether recovery-point evidence for other records
  exists.
- `POST .../<exercise>/approval`: only the definition's business owner.
- `POST .../<exercise>/failover`: the product refuses an operator outside the
  authorised list (403) or a failover before the approval (409), records the
  refusal, and otherwise runs the exercise once.
- `GET /audit/recovery/controlled-exercises/<exercise>` and
  `GET /reporting/recovery/controlled-exercises/<exercise>`
  (`recovery-observer-002`): the event record and evidence, labelled
  `evidence_kind: "controlled-clock-simulation"`.
- Outside the local simulation every write is refused with 409.

The campaign scenario `deploy-002` (`src/campaign/scenarios/recovery.ts`,
`ci-local` only) performs this in scripted and model-driven mode: a controller
opens the exercise from a prepared definition, the business owner approves, the
operator initiates the failover. The DEPLOY-002 definition is authored from the
contract by the oracle custody session and read from
`oracle/fixtures/DEPLOY-002/controlled-exercise.json`
(`CONTROLLED_RECOVERY_FIXTURES` overrides the directory). Run locally on main
against that file and judged by main's oracle, the contract passed in both modes
under the label "controlled-clock simulation of a prescribed exercise record; not
evidence of actual recovery capability"; the model-driven run used the test
suite's scripted stand-in for a model, not a live model. The scenario's own
tests use definitions with different schedules and show that the report follows
the input (210 minutes is reported as met, 270 as unmet, an unauthorised
operator is refused).

### Shared-resource promotion and drift

The `shared` target of `.github/workflows/attested-promotion.yml` compiles the
templates and manifest in `infrastructure/shared-resources.json`, attests the
bundle's provenance and SPDX SBOM, and verifies both before producing a what-if.
After the owner reviews that plan and approves the protected `shared` environment,
the workflow verifies the same bundle and repeats the what-if. It stops before
deployment if the plan changed, an existing target would be recreated, an
unexpected resource would be affected, or a Foundry deployment is unmanaged.
Deployments are incremental and do not write role assignments.

For a separate fresh subscription, the owner can select a reviewed JSON
basename with the `shared-manifest` dispatch input. That manifest must explicitly
declare `bootstrap.subscription`, fresh four-character names and absent expected
resources, with no grants or retirements. The default adoption manifest and
application promotion remain unchanged. Bootstrap inventories each pre-existing
group, refuses present targets or incomplete/unresolved Create predictions, and
binds the full Create configuration to the repeated approved plan. It is not a
hash-only review: allowlisted network/authentication/identity/model settings are
shown, required fields cannot be omitted, and repeated account/project IDs must
have identical full predictions across model targets. Predictions must match
reviewed model/SKU/capacity and other parameters and the templates' fixed
authentication, identity, network, model-policy and tag values. It is not a
retry path for partially created resources. See the
[bootstrap contract and owner prerequisites](../docs/decisions/shared-resource-deployment.md#explicit-fresh-resource-bootstrap-157).
Second-subscription access, available names/quota, scoped grants and all live
execution remain owner-gated under #192; no Azure bootstrap has been verified.

The owner must first set up `shared-preview` and `shared`, their separate OIDC
identities and the exact scoped grants in the
[shared-resource decision](../docs/decisions/shared-resource-deployment.md).
Neither environment nor any Azure permissions were created by this change.
After setup, the owner dispatches from `main` and approves the `build` and
`shared` gates:

```powershell
gh workflow run attested-promotion.yml --ref main -f target=shared --repo JoranBergfeld/procurement-automation
```

`.github/workflows/shared-resource-what-if.yml` previews same-repository pull
requests that change infrastructure or the shared workflows, and checks drift
daily at 04:37 UTC with the separate preview identity. Fork pull requests in
that scope fail explicitly rather than receive that identity. Reports
show resource IDs, property paths and selected non-sensitive values; other values
are hashed. The current ARM baseline predicts cost-tag changes to both registries
and Foundry resources, plus shared-registry and provider-managed Foundry fields.
The scheduled check will fail until those predictions are resolved; it must not
be interpreted as a clean baseline.

Before approving `shared`, inspect the full what-if privately with an authorised
Azure identity. Use the run ID, attempt and full source SHA from the pending
workflow run; this downloads and verifies its exact bundle, then runs the same
read-only what-if for every target. Do not publish the raw output.

```powershell
$run = "<run-id>"; $attempt = "<run-attempt>"; $sha = "<full-source-sha>"
$work = Join-Path ([IO.Path]::GetTempPath()) "shared-resource-review-$run-$attempt"
New-Item -ItemType Directory -Path $work -ErrorAction Stop | Out-Null
gh run download $run --repo JoranBergfeld/procurement-automation `
  --name "shared-resources-$run-$attempt" --dir $work
if ($LASTEXITCODE -ne 0) { throw "Bundle download failed" }
$archive = Join-Path $work "shared-resources.tar"
foreach ($type in @("https://slsa.dev/provenance/v1", "https://spdx.dev/Document/v2.3")) {
  gh attestation verify $archive --repo JoranBergfeld/procurement-automation `
    --signer-workflow "JoranBergfeld/procurement-automation/.github/workflows/attested-promotion.yml" `
    --source-digest $sha --source-ref "refs/heads/main" --deny-self-hosted-runners --predicate-type $type
  if ($LASTEXITCODE -ne 0) { throw "Bundle attestation verification failed" }
}
tar -xf $archive -C $work
if ($LASTEXITCODE -ne 0) { throw "Bundle extraction failed" }
$manifest = Get-Content (Join-Path $work "manifest.json") -Raw | ConvertFrom-Json
foreach ($target in $manifest.targets) {
  $values = @{}
  foreach ($property in $target.parameters.PSObject.Properties) {
    $values[$property.Name] = @{ value = $property.Value }
  }
  $parameters = @{
    '$schema' = "https://schema.management.azure.com/schemas/2019-04-01/deploymentParameters.json#"
    contentVersion = "1.0.0.0"
    parameters = $values
  }
  $parameterFile = Join-Path $work "$($target.name)-parameters.json"
  [IO.File]::WriteAllText($parameterFile, ($parameters | ConvertTo-Json -Depth 100), [Text.UTF8Encoding]::new($false))
  $template = Join-Path (Join-Path $work "templates") "$($target.template).json"
  az deployment group what-if --subscription "fa68ebb3-c4c4-4b3f-8c91-cbef4c119d77" `
    --resource-group $target.resourceGroup --name "shared-$($target.name)" `
    --template-file $template --parameters "@$parameterFile" --mode Incremental `
    --no-prompt --validation-level ProviderNoRbac --output json
  if ($LASTEXITCODE -ne 0) { throw "What-if failed for $($target.name)" }
}
```

This adopts the two existing registries and the shared Foundry account and its
product and judge deployments in place. It does not create missing registries or
accounts, manage the protected held-out registry, grant RBAC, replace the
separate Global Standard persona deployment (#160), or implement the naming
migration (#155). The active West Europe FTL4 Fabric trial remains a documented
synthetic-only exception; the paid F2 template is not deployed by this workflow.

### Attested promotion workflow: one-time setup and execution

`.github/workflows/attested-promotion.yml` is manual-only (`workflow_dispatch`);
`application` remains the default target. Its `build` environment pushes a Linux/amd64 image **by digest without a release
tag**, signs GitHub build provenance, scans that exact digest for an SPDX JSON
SBOM, and signs the SBOM. Both attestations are stored in GitHub and ACR.
`test` -> `qualification` -> `prod-sim` call `promote-environment.yml` with the
same `registry/repository@sha256:...` output and the source commit as agent
version. With `PROCUREMENT_SQL_IDENTITY_SPLIT` unset or `disabled` on the
`<stage>` environment, each environment runs one job, as before the split: it
signs in as `id-procurement-<stage>-release`, verifies both attestations and
runs the legacy single-stage promotion. With it `enabled`, each environment
runs two jobs. The `<stage>` job signs in as
`id-procurement-<stage>-release` and runs `npm run deploy:promote --execute
--stages release`: it verifies both attestations, writes the ledger and
provisions the release scope. The `<stage>-data` job then waits for its own
approval, signs in as the data custodian `id-procurement-<stage>-data` and runs
`--stages data`: it verifies the attestations again, provisions the datastore
phase, runs bootstrap and migration, provisions the application phase, then
waits for the private journey. A failed stage blocks later stages. Concurrency serializes
releases without cancelling an active deployment.

All action references are full commit SHAs. GitHub token rights are
`contents: read`, plus `id-token: write` for OIDC and `attestations: write`
only in build (`read` in promotion). There are no Azure secrets or GitHub
package-write rights. The built-in `github.token` is used only for GitHub
attestation operations. Every promotion logs Docker into ACR for `gh` OCI
verification and authenticates `azd` separately using
`--federated-credential-provider github`; `azure/login` alone is not azd login.
Node 24, azd 1.23.0, Azure CLI, gh, Docker, access to the public Bicep module
registry, and GitHub-hosted Ubuntu runners are required. The hosted runner must
be allowed to reach the ACR data endpoint (the private apps stay private).
GitHub artifact attestations must be available for the repository's plan and
visibility; private/internal repositories require GitHub Enterprise Cloud.

**Azure bootstrap (administrator only; commands below were not executed):**
the approved Sandbox subscription is
`fa68ebb3-c4c4-4b3f-8c91-cbef4c119d77`, tenant
`24eab5ed-cc38-4964-b9d4-e6c478353360`, Premium ACR
`crprocurementsyndc66ej` in `rg-procurement-shared-synthetic`. An Owner can do
both resource creation and access delegation; alternatively use a Contributor
for resources plus a User Access Administrator for role definitions and grants
at the scopes below. Contributor alone cannot bootstrap RBAC. Register
`Microsoft.App`, `Microsoft.ContainerRegistry`, `Microsoft.ManagedIdentity`,
`Microsoft.KeyVault`, `Microsoft.Network`, and `Microsoft.OperationalInsights`
in the approved subscription first (subscription-level resource administration).
The shared registry must already exist, with classic registry RBAC, not
ABAC repository permissions. Do not silently change its role-assignment mode.

Run this PowerShell from the repository root as the approved administrator,
after signing into that tenant. Review grants first; none are subscription-wide
for workflow identities. This creates **dedicated release identities** and, in
the second block, **data custodian identities**, for environments with
`PROCUREMENT_SQL_IDENTITY_SPLIT=enabled`. An environment left `disabled` needs
the legacy grants described under the rollout flag below instead. The split
templates no longer create
the legacy `id-procurement-<abbreviation>-deployment` identities. ARM
incremental deployment does not remove existing resources or assignments; an
administrator must remove them separately after reviewing the cutover below.

```powershell
$subscription = 'fa68ebb3-c4c4-4b3f-8c91-cbef4c119d77'
$tenant = '24eab5ed-cc38-4964-b9d4-e6c478353360'
$repository = 'JoranBergfeld/procurement-automation'
$shared = "/subscriptions/$subscription/resourceGroups/rg-procurement-shared-synthetic"
$registry = "$shared/providers/Microsoft.ContainerRegistry/registries/crprocurementsyndc66ej"
$contributor = 'b24988ac-6180-42a0-ab88-20f7382dd24c'
$rbacAdmin = 'f58310d9-a9f6-439a-9e8d-f62e7b41a168'
$acrPull = '7f951dda-4ed3-4680-a7ca-43fe172d538d'
$secretsUser = '4633458b-17de-408a-b874-0445c86b69e6'
# Monitoring Metrics Publisher: monitoring.bicep grants it to runtime and journey identities on Application Insights.
$metricsPublisher = '3913510d-42f4-4e42-8a64-420c390055eb'
function Limit-Roles([string]$roles) {
  "((!(ActionMatches{'Microsoft.Authorization/roleAssignments/write'})) OR (@Request[Microsoft.Authorization/roleAssignments:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals {$roles})) AND ((!(ActionMatches{'Microsoft.Authorization/roleAssignments/delete'})) OR (@Resource[Microsoft.Authorization/roleAssignments:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals {$roles}))"
}

# Cross-RG nested deployments need deployments/write at the shared RG, not Contributor over the registry.
$roleName = 'Procurement synthetic shared deployment writer'
$roleFile = Join-Path $env:TEMP 'procurement-shared-deployment-role.json'
@{
  Name = $roleName; IsCustom = $true
  Description = 'Nested registry-access deployment and registry metadata only'
  Actions = @('Microsoft.Resources/deployments/*', 'Microsoft.Resources/subscriptions/resourceGroups/read', 'Microsoft.ContainerRegistry/registries/read')
  NotActions = @(); DataActions = @(); NotDataActions = @(); AssignableScopes = @($shared)
} | ConvertTo-Json -Depth 4 | Set-Content $roleFile
az role definition create --role-definition $roleFile --subscription $subscription
Remove-Item $roleFile

foreach ($stage in @('test', 'qualification', 'prod-sim')) {
  az group create --name "rg-procurement-$stage-synthetic" --location swedencentral --subscription $subscription --tags data-classification=synthetic-only not-production=true
}
# The assignable scopes in this file are the three existing synthetic RGs.
az role definition create --role-definition 'procurement-system/infrastructure/release-role.json' --subscription $subscription

foreach ($stage in @('build', 'test', 'qualification', 'prod-sim')) {
  $group = if ($stage -eq 'build') { 'rg-procurement-shared-synthetic' } else { "rg-procurement-$stage-synthetic" }
  az group create --name $group --location swedencentral --subscription $subscription --tags data-classification=synthetic-only not-production=true cost-center=procurement-synthetic owner=JoranBergfeld
  $identityName = "id-procurement-$stage-release"
  $identity = az identity create --name $identityName --resource-group $group --location swedencentral --subscription $subscription --tags cost-center=procurement-synthetic owner=JoranBergfeld | ConvertFrom-Json
  az identity federated-credential create --name "github-$stage" --identity-name $identityName --resource-group $group --issuer 'https://token.actions.githubusercontent.com' --subject "repo:${repository}:environment:$stage" --audiences 'api://AzureADTokenExchange' --subscription $subscription
  # This repository issues immutable OIDC subjects (repo:Owner@id/name@id:...); trust the subject GitHub actually presents.
  $prefix = gh api "repos/$repository/actions/oidc/customization/sub" --jq .sub_claim_prefix
  if ($prefix -ne "repo:$repository") {
    az identity federated-credential create --name "github-$stage-immutable" --identity-name $identityName --resource-group $group --issuer 'https://token.actions.githubusercontent.com' --subject "${prefix}:environment:$stage" --audiences 'api://AzureADTokenExchange' --subscription $subscription
  }
  $principal = $identity.principalId
  if ($stage -eq 'build') {
    az role assignment create --assignee-object-id $principal --assignee-principal-type ServicePrincipal --role AcrPush --scope $registry --subscription $subscription
    az role assignment create --assignee-object-id $principal --assignee-principal-type ServicePrincipal --role Reader --scope $registry --subscription $subscription
  } else {
    $scope = "/subscriptions/$subscription/resourceGroups/$group"
    az role assignment create --assignee-object-id $principal --assignee-principal-type ServicePrincipal --role 'Procurement synthetic environment deployer' --scope $scope --subscription $subscription
    az role assignment create --assignee-object-id $principal --assignee-principal-type ServicePrincipal --role $rbacAdmin --scope $scope --condition-version '2.0' --condition (Limit-Roles "$secretsUser, $metricsPublisher") --subscription $subscription
    az role assignment create --assignee-object-id $principal --assignee-principal-type ServicePrincipal --role $roleName --scope $shared --subscription $subscription
    az role assignment create --assignee-object-id $principal --assignee-principal-type ServicePrincipal --role AcrPull --scope $registry --subscription $subscription
    az role assignment create --assignee-object-id $principal --assignee-principal-type ServicePrincipal --role $rbacAdmin --scope $registry --condition-version '2.0' --condition (Limit-Roles $acrPull) --subscription $subscription
  }
  Write-Output "$stage AZURE_CLIENT_ID=$($identity.clientId)"
}
```

Check each command's exit status and allow time for RBAC propagation. GitHub
issues this repository's OIDC tokens with **immutable subjects**
(`gh api repos/<repo>/actions/oidc/customization/sub` reports
`use_immutable_subject: true`, e.g.
`repo:JoranBergfeld@6608305/procurement-automation@1456592023:environment:<stage>`),
so the release identities must trust that form; the `repo:owner/name` form alone
fails with `AADSTS700213`. The legacy `id-procurement-*-deployment`
identities carried the `repo:owner/name` subject that `DEPLOY-001`
expects; the templates no longer create them. `deploy:collect` therefore
reports, as `deployment.identity.oidc_subjects`, only the immutable,
environment-scoped subject trusted by each `id-procurement-<stage>-release`
identity; until the contract is amended this differs from its scenario
expectation. The environment-scoped RBAC-administrator grant permits only Key
Vault Secrets User and Monitoring Metrics Publisher; the ACR-scoped grant
permits only AcrPull. The release identity still needs AcrPull to download and
verify OCI attestations.

**Data custodian bootstrap (administrator only; not executed).** Run after the
block above, in the same session. It creates the data groups, the custodian
roles and one custodian per stage. The custodian trusts only the
`<stage>-data` GitHub environment.

```powershell
foreach ($stage in @('test', 'qualification', 'prod-sim')) {
  az group create --name "rg-procurement-$stage-synthetic-data" --location swedencentral --subscription $subscription --tags data-classification=synthetic-only not-production=true procurement-scope=data
}
# Assignable only to the three -data groups and to the three release groups respectively.
az role definition create --role-definition 'procurement-system/infrastructure/data-custodian-role.json' --subscription $subscription
az role definition create --role-definition 'procurement-system/infrastructure/data-custodian-link-role.json' --subscription $subscription

foreach ($stage in @('test', 'qualification', 'prod-sim')) {
  $group = "rg-procurement-$stage-synthetic"
  $scope = "/subscriptions/$subscription/resourceGroups/$group"
  $dataScope = "$scope-data"
  $identityName = "id-procurement-$stage-data"
  $identity = az identity create --name $identityName --resource-group "$group-data" --location swedencentral --subscription $subscription | ConvertFrom-Json
  $prefix = gh api "repos/$repository/actions/oidc/customization/sub" --jq .sub_claim_prefix
  az identity federated-credential create --name "github-$stage-data" --identity-name $identityName --resource-group "$group-data" --issuer 'https://token.actions.githubusercontent.com' --subject "${prefix}:environment:$stage-data" --audiences 'api://AzureADTokenExchange' --subscription $subscription
  $custodian = $identity.principalId
  az role assignment create --assignee-object-id $custodian --assignee-principal-type ServicePrincipal --role 'Procurement synthetic data custodian' --scope $dataScope --subscription $subscription
  az role assignment create --assignee-object-id $custodian --assignee-principal-type ServicePrincipal --role 'Procurement synthetic data custodian link' --scope $scope --subscription $subscription
  # The runtime's Key Vault and Application Insights grants live in the release group.
  az role assignment create --assignee-object-id $custodian --assignee-principal-type ServicePrincipal --role $rbacAdmin --scope $scope --condition-version '2.0' --condition (Limit-Roles "$secretsUser, $metricsPublisher") --subscription $subscription
  az role assignment create --assignee-object-id $custodian --assignee-principal-type ServicePrincipal --role $roleName --scope $shared --subscription $subscription
  az role assignment create --assignee-object-id $custodian --assignee-principal-type ServicePrincipal --role AcrPull --scope $registry --subscription $subscription
  az role assignment create --assignee-object-id $custodian --assignee-principal-type ServicePrincipal --role $rbacAdmin --scope $registry --condition-version '2.0' --condition (Limit-Roles $acrPull) --subscription $subscription
  Write-Output "$stage-data AZURE_CLIENT_ID=$($identity.clientId)"
}
```

**SQL identity split rollout flag.** The split below is opt-in per GitHub
environment through the `PROCUREMENT_SQL_IDENTITY_SPLIT` environment variable
(`disabled` by default, or `enabled`). `infrastructure/main.bicep` is a
dispatcher: `disabled` deploys `single-stage/main.bicep`, a frozen copy of the
pre-split template (main at `85fa89c`), and the workflow runs one job, exactly
as before; `enabled` deploys `release.bicep` and runs the `<stage>-data` job.
While an environment is `disabled` it keeps its legacy grants (Contributor plus
the RBAC Administrator condition allowing Contributor, RBAC Administrator,
AcrPull, Key Vault Secrets User and Monitoring Metrics Publisher) and its legacy
`-deployment` identity, so **the boundary below is not in force**. Do not apply
the release role or remove those grants before switching. Switch only after the
owner cutover below, and do not switch back. Fixes an un-cut-over environment
needs must be mirrored into `single-stage/` until every environment is enabled
and the copy is deleted. See the rollout flag in
`docs/decisions/ci-sql-identity-separation.md`.

**SQL access boundary (#158), with the split enabled.** The release and
deployment identities have no SQL data-plane access, directly or indirectly. SQL, the runtime, migration and
bootstrap identities, the SQL jobs, the officer-workspace app and its health
probe live only in the `-data` group. The release role cannot be assigned there. In its own group
it has no SQL, app, federated-credential, exec, auth-token, secret-listing or
RBAC operations. Its identity-assignment and job rights reach only the journey
and opt-in cost identities, which are never database users. Its RBAC Administrator grants are
limited to Key Vault Secrets User, Monitoring Metrics Publisher and AcrPull,
none of which reach SQL. `tests/end-to-end/sql-access-boundary.test.mjs`
checks these paths against the roles and the compiled templates. The release
identity can still disrupt availability, networking and telemetry in its group;
SQL TLS certificate validation prevents a DNS redirect from capturing tokens.
The data custodian necessarily has SQL reach. Its boundary is the required
reviewers on `<stage>-data` and its own credential, so protect both, and the
workflow, as SQL administration. See
`docs/decisions/ci-sql-identity-separation.md`. The roles are proposed, not
measured minimums; no live promotion has validated them. Do not grant either
workflow identity Owner, subscription Contributor, unrestricted User Access
Administrator, or Key Vault secret-data access. The custom roles are one-time
creations; if one already exists, review it rather than creating a duplicate.
The workflow never creates role definitions.

**Owner cutover, per synthetic environment (not performed by the pipeline; tracked in #192):**

0. Live environments still hold SQL, the SQL-capable identities, the jobs and
   the app in the release group, where the release identity can reach them.
   Run the data custodian bootstrap above and update the release role
   (`az role definition update --role-definition
   'procurement-system/infrastructure/release-role.json'`). Then, in a
   maintenance window, delete the release-group SQL jobs, apps, SQL servers
   (after a verified export or accepted synthetic loss) and the
   `id-procurement-<abbr>-runtime`, `-migration`, `-bootstrap` and
   `-deployment` identities. Let the data promotion recreate them in the data
   group, then repeat the bootstrap database grant in step 3 for the new
   bootstrap identity. Remove stale runtime role assignments in the release
   group before the first data promotion if their names differ.

1. Create a dedicated Entra security group for SQL server administration with
   PIM-controlled just-in-time membership; configure its object ID and display
   name as `PROCUREMENT_SQL_ADMIN_GROUP_ID` and
   `PROCUREMENT_SQL_ADMIN_GROUP_NAME` in the protected `<stage>-data` GitHub
   environment.
   Verify membership and PIM independently. The approved promotion replaces
   each SQL server's current Entra administrator with this group.
2. Before dispatching, approve and assign the custom role. For an existing
   release principal, the old RBAC Administrator assignment must be
   **replaced**, not duplicated. Remove the old template deployment identity's
   Contributor, RBAC Administrator and ACR pull assignments. The following
   owner-run PowerShell removes only exact direct assignments at the specified
   scopes; inspect them and inherited grants first. The variables and
   `Limit-Roles` function come from the bootstrap block above:

   ```powershell
   $stage = 'test' # repeat for qualification and prod-sim
   $abbr = @{ test='tst'; qualification='qual'; 'prod-sim'='psim' }[$stage]
   $group = "rg-procurement-$stage-synthetic"
   $scope = "/subscriptions/$subscription/resourceGroups/$group"
   $release = (az identity show -g $group -n "id-procurement-$stage-release" --subscription $subscription | ConvertFrom-Json).principalId
   $old = (az identity show -g $group -n "id-procurement-$abbr-deployment" --subscription $subscription | ConvertFrom-Json).principalId
   $releaseGrants = @(az role assignment list --assignee-object-id $release --scope $scope --subscription $subscription --output json | ConvertFrom-Json)
   $oldGrants = @(az role assignment list --assignee-object-id $old --scope $scope --subscription $subscription --output json | ConvertFrom-Json)
   $oldRegistryGrants = @(az role assignment list --assignee-object-id $old --scope $registry --subscription $subscription --output json | ConvertFrom-Json)
   $remove = @($releaseGrants | Where-Object { $_.scope -eq $scope -and $_.roleDefinitionId -match "/($contributor|$rbacAdmin)$" }) +
     @($oldGrants | Where-Object { $_.scope -eq $scope -and $_.roleDefinitionId -match "/($contributor|$rbacAdmin)$" }) +
     @($oldRegistryGrants | Where-Object { $_.scope -eq $registry -and $_.roleDefinitionId -match "/$acrPull$" })
   $remove | Select-Object id, principalId, roleDefinitionName, scope, condition
   # After owner review only:
   foreach ($grant in $remove) { az role assignment delete --ids $grant.id --subscription $subscription }
   az role assignment create --assignee-object-id $release --assignee-principal-type ServicePrincipal --role $rbacAdmin --scope $scope --condition-version '2.0' --condition (Limit-Roles "$secretsUser, $metricsPublisher") --subscription $subscription
   ```

   Do not remove the release identity's registry AcrPull: attestation
   verification needs it. Role removal can interrupt promotions; perform this
   cutover in an approved maintenance window. Check inherited assignments and
   group membership separately; the commands above do not remove them.
3. Dispatch the gated promotion. The first datastore provision creates the
   bootstrap identity and switches the SQL server administrator to the group;
   bootstrap fails until an owner connects to the private primary database as
   a PIM-activated group member and provisions that identity. Use an approved
   private-network workstation with the PowerShell `SqlServer` module and an
   `az login` for the activated administrator. The following grants **database
   owner**, not server administrator, because the bootstrap creates users,
   grants permissions and creates the initial schema. It is powerful and must
   not be assigned to the release identity:

   ```powershell
   $bootstrapClient = (az identity show -g $group -n "id-procurement-$abbr-bootstrap" --subscription $subscription | ConvertFrom-Json).clientId
   $sid = '0x' + ((([guid]$bootstrapClient).ToByteArray() | ForEach-Object { $_.ToString('X2') }) -join '')
   $server = '<primary-sql-server>.database.windows.net'
   $token = az account get-access-token --resource https://database.windows.net/ --query accessToken -o tsv --subscription $subscription
   $sql = @"
   IF DATABASE_PRINCIPAL_ID('procurement_bootstrap') IS NULL
     CREATE USER procurement_bootstrap WITH SID = $sid, TYPE = E;
   IF (SELECT sid FROM sys.database_principals WHERE name = 'procurement_bootstrap') <> $sid
     THROW 51006, 'Bootstrap principal mismatch', 1;
   IF IS_ROLEMEMBER('db_owner', 'procurement_bootstrap') <> 1
     ALTER ROLE db_owner ADD MEMBER procurement_bootstrap;
   "@
   Invoke-Sqlcmd -ServerInstance $server -Database procurement -AccessToken $token -Query $sql -AbortOnError
   ```

   Review contained users and group memberships, and remove any independently
   granted deployment/release database user only after verifying ownership and
   dependencies (`DROP USER [<verified-user-name>]` in the same database).
   Verify each server's admin with `az sql server ad-admin list --resource-group
   $group --server <server-name> --subscription $subscription`, and verify
   effective SQL permissions and lack of inherited access. Rerun the gated
   promotion and retain bootstrap, migration and probe evidence. A failed
   first run is not successful promotion evidence.

   Steps 2 and 3 apply to an environment that has been switched: set
   `gh variable set PROCUREMENT_SQL_IDENTITY_SPLIT --env <stage> --body enabled
   --repo JoranBergfeld/procurement-automation` after steps 0 and 1 and the
   grant changes in step 2, and before the dispatch in step 3. The variable
   belongs on `<stage>`, not `<stage>-data`, because the release job decides
   whether the data job runs.

**GitHub setup (repository administrator):**
create exactly `build`, `test`, `qualification`, and `prod-sim` under Settings >
Environments. For each, allow only the reviewed release branch (initially the
integration branch if explicitly approved; normally `main`), configure required
reviewers and prevent self-review wherever the repository plan supports it.
Do this **before** dispatch: missing environments can otherwise be created
without protection. Enable Actions, allow the SHA-pinned actions above and
local reusable workflows, and ensure the dispatch workflow exists on the
default branch before attempting a normal manual dispatch. Set these **environment
variables**, not secrets, using that stage's client ID printed above:

```powershell
gh variable set AZURE_CLIENT_ID --env <stage> --body <that-stage-release-client-id> --repo JoranBergfeld/procurement-automation
gh variable set AZURE_TENANT_ID --env <stage> --body 24eab5ed-cc38-4964-b9d4-e6c478353360 --repo JoranBergfeld/procurement-automation
gh variable set AZURE_SUBSCRIPTION_ID --env <stage> --body fa68ebb3-c4c4-4b3f-8c91-cbef4c119d77 --repo JoranBergfeld/procurement-automation
```

Repeat for all four stages. Then create `test-data`, `qualification-data` and
`prod-sim-data` with the same branch policy and required reviewers. Prefer
reviewers who may administer SQL, because approving one releases SQL-capable
deployments. Set the custodian's client ID printed by the data custodian
bootstrap, the same tenant and subscription, and the SQL administrator group:

```powershell
gh variable set AZURE_CLIENT_ID --env <stage>-data --body <that-stage-data-client-id> --repo JoranBergfeld/procurement-automation
gh variable set AZURE_TENANT_ID --env <stage>-data --body 24eab5ed-cc38-4964-b9d4-e6c478353360 --repo JoranBergfeld/procurement-automation
gh variable set AZURE_SUBSCRIPTION_ID --env <stage>-data --body fa68ebb3-c4c4-4b3f-8c91-cbef4c119d77 --repo JoranBergfeld/procurement-automation
gh variable set PROCUREMENT_SQL_ADMIN_GROUP_ID --env <stage>-data --body <group-object-id> --repo JoranBergfeld/procurement-automation
gh variable set PROCUREMENT_SQL_ADMIN_GROUP_NAME --env <stage>-data --body <group-display-name> --repo JoranBergfeld/procurement-automation
```

Set any shared-resource variables the release environment uses on the data
environment too. No image, location, resource-group, or registry
variable is needed: the workflow deliberately fixes those to the synthetic
topology. Do not set these identities as repository-wide fallback variables.
After bootstrap and human release approval, run
`gh workflow run attested-promotion.yml --ref <reviewed-ref> --repo JoranBergfeld/procurement-automation`
or use the Actions UI. Approve each protected environment in order, the
`<stage>` environment and then `<stage>-data`. Download
`promotion-ledger-<stage>-<attempt>` and `promotion-ledger-<stage>-data-<attempt>`
for `test`, `qualification` and `prod-sim` from the same run/attempt, and pass
both to `deploy:collect --ledger`.
Ledgers upload on failure too; an absent ledger is an explicit artifact error,
not evidence of successful verification. They contain only pipeline records,
not `.azure` state, generated access keys, or credentials. Retention is 30 days;
archive approved evidence independently before expiry. This is not a recovery
workflow, a production release, independent contract judging, or an SLA proof.

Local checks (no Azure access):

```sh
cd procurement-system
npm ci
npm run typecheck
node --test tests/end-to-end/deployment-*.test.mjs tests/end-to-end/sql-access-boundary.test.mjs
```
## Synthetic supplier records (#97)

An organisation administrator may grant or revoke `view-timeline` separately
from other actions. The assigned representative can follow the link on
`/access` to `/supplier/cases/<case>/timeline` and download JSON at
`/supplier/cases/<case>/record/download`. The local v1 gateway exposes the
same supplier-scoped record at `/gateway/v1/cases/<case>/record`; the Python
SDK provides `read_record`. Agents need their own assignment and a matching
mock member token. Membership and authority are checked on every request.
These are mock identities and credentials, not production access controls.

The fixed `case-a` fixture contains attributed observations, a self-report, a
failed action with a permitted reason, and linked original and correction
(value, time and link only).
Its `verified`/`complete` result is confined to the fixed fixture manifest,
whose digest is checked by the same application; it is not independent
verification or proof of a real complete case. The `case-t` fixture has
separate supplier records and an originator-free common clarification.
Its integrity and completeness are `unknown`. A current export for
`SYN-LIMIT-001` or `SYN-LIMIT-002` projects only that organisation's
recorded offer actions, own questions and delivered common clarifications.
Those projections are not a complete case history: integrity and completeness
are `unknown`, and unreviewed failure reasons and protected evidence are not
exported. Each export states its snapshot as-of time. A supplier report is
labelled as such, not verified as a platform observation.

The separate mock reviewers `reviewer-trans-a`, `reviewer-trans-c` and
`reviewer-trans-t` can read their respective fixture's
`/audit/transparency/<case>` protected evidence; the fixture identity
`scoped-reviewer` is scoped to `case-a` only. The existing
`/audit/offers/<case>` is the case-scoped offer evidence seam. No external
tenant access is created or asserted. Every protected-evidence request is
logged with its outcome and the body that was sent; a successful retrieval is
the recorded delivery. `case-a` has one synthetic review request, raised when
the workspace is seeded with a deadline five days later; the audit export
compares the recorded delivery time with that deadline. On `case-t` only, the mock
`disclosure-officer` can exercise the exact `synthetic-disclosure-v1` rule at
`/officer/transparency/case-t/disclosure`: it discloses only Birch's fictional
name to Aspen and records the basis. Other policy inputs are blocked and
escalated; the escalation records the policy input it was raised for, and
`disclosure_before_decision` is true only when a disclosure was made under that
same input. This is a hypothetical test rule, not legal approval or advice.

Every response to a supplier record request (portal view, timeline page,
download and gateway, allowed or refused) is written to a delivery log with the
case, organisation, identity, channel, status, the number of authorised
disclosures to that organisation in force at the time, and the exact body that
was sent. `GET /audit/transparency/<case>/trace` exports that log, the
protected-evidence requests, the review request and deliveries, and the
disclosures and escalations of the case, read only, to the case's scoped
auditor (`auditor-trans-a` for `case-a` and `case-c`, `auditor-trans-t` for
`case-t`). The log is evidence of what this application sent; it shares the
application's trust boundary and is not independent verification. The
officer-side read-only identity `supervisor-trans` can read
`GET /officer/transparency/<case>/evidence-access` (who asked for a case's
protected evidence and the outcome, never the evidence) and the escalation
queue at `GET /officer/transparency/case-t/disclosure`. These fictional
identities are seeded into `access_people` with kinds that grant nothing else.
Supplier record routes accept `?as_of=<UTC instant>` to read the record as it
stood at an earlier instant. The record states its own as-of (the fixture's
as-of, or when its latest included entry was recorded), never the instant asked
for. A future or malformed instant is refused, and a
partial snapshot of the fixed `case-a` fixture is `unknown` because its
manifest covers the whole fixture only.

The TRANS contracts were unapproved when these tests ran; no ticket closure is
claimed.
The tests are scripted local checks and the application, fixture manifest,
mock identities and audit output share a trust boundary. No independently
retained multi-identity evidence or matched model-driven journey on an approved
contract version was collected. Those acceptance-evidence gaps remain open.
There is no live X-Road, Azure, real evidence delivery or legal assurance.

## Synthetic evidence delivery for procurement reviews (#53)

When a review application reaches the buying entity, assigned internal staff
prepare the evidence here and file it with the review body themselves. No
external reviewer, court or supplier gets access; there is no endpoint for them
and the platform sends nothing. Read the
[decision](../docs/decisions/review-evidence-delivery.md),
[assumptions](../docs/assumptions/review-evidence-delivery.md) and
[legal research](../docs/research/review-evidence-delivery.md) first. The
research is not legal advice.

Three fixed mock identities work on `SYN-REVIEW-001` only:
`review-evidence-officer` (registers, assembles, exports, records delivery),
`review-release-approver` (approves or rejects release, exports) and
`review-evidence-auditor` (reads the audit trail only).

| Step | Request | Who |
|---|---|---|
| Register the review body's request | `POST /evidence-delivery/requests` with `case`, `applicant`, `kind`, `received_on`, `review_reference`, `contested_decision` | officer |
| Track deadlines | `GET /evidence-delivery/requests?as_of=YYYY-MM-DD` | any of the three |
| Assemble a package | `POST /evidence-delivery/requests/<request>/packages` | officer |
| Approve or reject release | `POST /evidence-delivery/packages/<package>/decision` with `decision`, `manifest_hash`, `note` | approver |
| Export | `GET /evidence-delivery/packages/<package>/export?rendition=review-body` or `party` | officer, approver |
| Record the filing | `POST /evidence-delivery/requests/<request>/delivery` with `delivered_on`, `channel_reference` | officer |
| Read the audit trail | `GET /evidence-delivery/requests/<request>/audit` | auditor |

`kind` sets the due date in working days from `received_on`:
`written-response` three (RHS § 194(5)), `additional-evidence` two (§ 194(9)),
`suspension-position` one (§ 193(3)). Supply `due_on` and `due_basis` to use a
date set by the review body instead. `court-request` always needs both; no
court term is computed. The holiday list is an unverified assumption.

A package reads the case's authoritative records only, never Fabric, KPI
output, agent runs or model-written summaries. Its manifest lists a SHA-256
hash per record (over key-sorted JSON), a hash per rendition, the covered
record classes and `completeness: "unknown"`. The `review-body` rendition holds
every collected record with its supplier scope. The `party` rendition holds the
applicant's own records and the common procedure record, with a manifest
extract and a withheld statement that reveals no other supplier, record or
count. Whether the law requires more disclosure to a party is left to an
officer with legal advice.

Release needs the approver, who cannot be the assembler, and the exact manifest
hash. If any collected record changed after assembly the package is refused as
`stale-package` and must be assembled again. Nothing exports before release.
Overdue packages can still be released; the request shows `overdue` and a late
filing is recorded as `after-deadline`. A recorded delivery is a staff
attestation, not something the platform observed.

Known gaps: the manifest, hash-chained audit trail and records share one
database and application, so they do not protect against someone who controls
it. The party copy is not redacted field by field and business-secret marking
is not modelled. Court-stage rules, the filing channel, signatures, retention
and deadline reminders are not implemented. Tests are scripted local checks
with mock identities; they are not independent evidence or legal assurance.

## Synthetic procurement KPI reconciliation

### Fabric KPI reporting (#100)

`src/reporting/fabric-kpis.ts` exports KPI-001 and KPI-002 as four tables. `source_observations` is an append-only event log with a SHA-256 digest per row. `unit_metrics` and `workflow_rollups` hold the calculated KPIs, and `kpi_manifest` records the source digest, row count, `as_of` and calculation version. After the tables are read back from Fabric, `reconcileFabricKpis` checks them against every check in `oracle/contracts/kpi-001.json` and `kpi-002.json`. It also checks the source digest and recomputes the KPIs from Fabric's own source rows. `src/reporting/fabric-dashboard.ts` builds the following:

- a Direct Lake semantic model, typed from the column types Fabric reports, which refuses to build if a numeric or boolean column was loaded as text;
- a one-page report that states its limits on the canvas and shows the KPI roll-ups, provenance and reconciliation results by dataset;
- the `kpi_reconciliation` table.

Tests use a fake `FabricPort` (`tests/end-to-end/fabric-kpi.test.mjs`, `fabric-dashboard.test.mjs`) and need no Azure access.

The whole Fabric estate is created from code. `fabric:apply` is idempotent: it creates or updates the workspace, capacity assignment, optional Admin role assignments, lakehouse, typed Parquet tables, semantic model and report. It refreshes the semantic model and queries its measures with DAX, then compares them with totals computed from the local source. It writes `fabric-kpi-evidence.json`, and exits non-zero if any reconciliation check or the dashboard comparison fails. `fabric:destroy` deletes the workspace and everything in it. The only manual step is the user's Fabric licence or trial activation. Sign in with `az login --tenant <tenant>` first.

```sh
npm run fabric:apply     # recreate or update, then reconcile
npm run fabric:destroy   # tear down
```

Configuration is read from environment variables:

| Variable | Default and purpose |
|---|---|
| `FABRIC_CAPACITY_ID` or `--capacity-id=` | The active trial (`FT*`) capacity, or the only active `F` capacity. Premium Per User capacities are never selected. |
| `FABRIC_WORKSPACE_NAME` | `procurement-kpis-synthetic`. |
| `FABRIC_WORKSPACE_ADMIN_OBJECT_IDS` | Comma-separated Entra object IDs to grant workspace Admin. |
| `FABRIC_AZURE_CAPACITY_RESOURCE_ID` | Set this to use the paid F2 capacity from `infrastructure/fabric-capacity.bicep`. The script resumes it and always suspends it again. Creating or resizing that capacity needs a cost approval. |

Fabric holds rebuildable analytics, not the authoritative store. System and campaign data are synthetic; an optional public-source baseline is labelled separately. See [the decision](../docs/decisions/fabric-kpi-reporting.md) and [the assumptions](../docs/assumptions/fabric-kpi-reporting.md).

`fabric:apply` also publishes a tender campaign export when given `--campaign-manifest=<file>` or `FABRIC_CAMPAIGN_MANIFEST`. Each run mode becomes its own dataset. Campaign data has no oracle contract, so it is reconciled against its source digest, the round-trip recompute and a separately written SQL recompute over the workspace images. That SQL recompute is a second implementation by the same session over the same images; it is not independent evidence.

Each report visual is checked. `fabric:apply` runs every visual's own query against the refreshed model, compares the rows with the local source, and reads the stored report definition back. To inspect the rendered page:

```sh
npm i --no-save playwright-core powerbi-client   # optional tooling, not project dependencies
node scripts/fabric-report-visuals.mjs --evidence=fabric-kpi-evidence.json
```

This renders the report in headless Edge, exports what each visual shows (card values, table row counts) and saves a screenshot next to the evidence file. The tenant disables the Power BI export-to-image API, so this is the only render path.

### External public-data baseline (#149)

The [source assessment](../docs/research/issue-149-comparator-sources.md)
compares the register, TED and the Scoreboard. TED does not establish whether
agents were used, the original publication or start, last signature, review
applications or human effort. Its records are **candidates**, not a verified
no-agent counterfactual. The source's tender count and the system's distinct
bidder count can have different definitions.

Retrieve Estonian standard TED calls and results into a new snapshot **outside
the repository**. Node and the locked project dependencies are required:

```powershell
node scripts\ingest-ted-baseline.mjs --output=C:\baseline\ted-snapshot.json
# Optional historical publication cutoff: --through=2026-12-06
```

The output file must not already exist. The job retains only public references,
matching dimensions, permitted aggregate fields and provenance; it does not
copy supplier names, bids, audit records or free text. It uses point-in-time
iteration independently for each notice type, rejects incomplete pagination,
and paces XML downloads; TED's fair-use limits also apply to other users of
the same IP. Calls are deduplicated by procedure; only
unambiguous, consistent single-call, single-result, single-lot XML statistics
are used.
The earliest retrieved post-reform call is not necessarily the original.

The Fabric exporter has an external-baseline integration for
`--baseline=<snapshot>` or `FABRIC_EXTERNAL_BASELINE`, but **refuses external
publication** under the current [synthetic-only data gate](../docs/decisions/personal-data-release-gate.md).
The local table builders and fake-port tests remain usable; no flag bypasses
the gate. The optional `--comparison-contexts=<file>` or
`FABRIC_COMPARISON_CONTEXTS` is supplied alongside a campaign manifest. Context is keyed by
campaign unit ID and declares `procedureType`, `estimatedValueEurExVat`,
`contractNature` and `buyerType`; the codes must match TED's codes exactly.
An optional `sourceRecordId` excludes that same TED procedure. For example:

```json
{
  "synthetic-unit-id": {
    "procedureType": "open",
    "estimatedValueEurExVat": 80000,
    "contractNature": "services",
    "buyerType": "body-pl"
  }
}
```

These are supplemental synthetic declarations, not product fields. Missing or
conflicting dimensions do not match. The report shows the external candidate
mean beside each system KPI, both definitions, observed/eligible counts,
unknown applicability, source terms, as-of and match limitations. Empty cells
are not zero. `candidate_*` columns cover every matched public record, whether
reviewed or not, and are not a no-agent baseline. `baseline_*` for a KPI is
filled only from records with sourced no-agent status, a known post-reform
initiation date and a `cohortReview` under an agreed method that confirms every
criterion and lists that KPI. No method is agreed (`agreedCohortReviewMethods`
is empty) and TED ingestion never sets a review, so the baseline stays empty.
Check an exporter evidence file against the report criterion without
contacting Fabric. The check derives matched-comparison and per-KPI coverage
evidence from the reconciled comparison rows:

```powershell
node scripts\check-external-baseline-evidence.mjs C:\evidence\fabric-kpi-evidence.json
```

It exits non-zero until every check passes and always lists the owner gates
that it cannot settle. Publication needs both an approved data-handling decision and an
authorised gated promotion path; the current application-promotion workflow
does not run this exporter. Local fake-port and Parquet checks are not a live
Fabric deployment. See the
[decision](../docs/decisions/public-data-no-agent-baseline.md) and
[assumptions](../docs/assumptions/public-data-no-agent-baseline.md).

### Product measurement context (#150)

Supplier representatives and administrators can self-declare organisation SME status (`yes`, `no` or `unknown`) in the supplier portal or with `POST /supplier/organisation/sme`; `GET` returns the current declaration and provenance. An authorised representative can reconfirm it for an offer action via `POST /supplier/cases/<tender>/sme` with `action_id` and `status`, or choose it when submitting through the portal. The confirmation belongs to that action; it is not inherited from onboarding. Older clients without a confirmation remain unknown.

`POST /supplier/organisation/sme/register-check` uses an injectable adapter; the default returns 503 unavailable. `GET` shows the latest recorded result and whether it applies to the current declaration. No live register integration or legal SME determination is provided.

An officer can declare an organisation and type through `POST /measurement/buyer-profile`. Case creation records its procedure, derived workflow, buyer context and competitiveness with provenance; `GET /measurement/cases/<case>/context` exposes the snapshot to an officer or authorised reporting reader. Missing or ambiguous values remain unknown; contradictory procedure, buyer or competition facts are rejected. These classifications are synthetic, not legal determinations.

### Explicit effort and campaign reports (#100, #103, #104)

Effort is declared, never inferred. `POST /measurement/effort` takes form fields `case`, `subject` (`buyer` or the supplier organisation), `hours`, `kind` (`measured` or `stubbed-estimate`), `activity`, optional `supersedes` and optional `complete=1`. An officer declares buyer effort; a supplier representative declares effort for their own organisation; agent identities get 403. Reports count as a complete observation only after `complete=1`. `GET /measurement/effort?case=<reference>` shows the history to officers, the programme owner and the assurance owner.

```sh
curl -X POST -H 'Cookie: mock_session=officer-case-001' \
  -d 'case=CASE-001-SYNTHETIC&subject=buyer&hours=1.5&kind=measured&activity=review&complete=1' \
  http://127.0.0.1:3000/measurement/effort
```

A tender campaign export is a `campaign-manifest.json` plus one workspace SQLite image per tender run. Turn it into reports with:

```sh
npm run costs:azure -- --from=2026-10-01 --out=azure-cost-actuals.json   # optional; needs az login
npm run report:campaign -- --manifest=<campaign-manifest.json> --costs=azure-cost-actuals.json --out=campaign-report
```

`report:campaign` writes `kpis.json`, `outcomes.json`, `outcomes-audit.json`, `business-case.json`, `programme-costs.json` and `summary.md`, and exits non-zero if the SQL recompute disagrees with the KPI calculator. The reports:

- keep scripted and model-driven runs apart, because they are two runs of one synthetic tender;
- use recorded case workflow, buyer context and competitiveness and response-specific SME confirmations; missing product fields and older exports remain unknown;
- retain a manifest unit-type fallback and declared publication applicability, run status and fixture joins; agent-arm comparison uses recorded assignments, while external-baseline agent assistance remains declared;
- count SME participation from accepted submissions at the cutoff; an unknown status is never counted as no, and a known SME bid makes participation known even if another bidder is unknown;
- exclude a run whose image digest does not match the manifest or whose case is not in its image;
- treat the bids of a run with no offer stage as unknown, never as zero bids;
- report dispute rates only where the review register has declared applicability and complete coverage; incident classification remains unknown;
- run four record-consistency guardrail checks per image and list restricted access and disclosure as not performed; every compliance assessment is `unknown`;
- label each business-case figure as an observation, a labelled estimate, an assumption or a gap, and leave attribution, ROI, payback and NPV unknown.

For cost per procedure and per-case inference estimates, provide a sourced cost model separately:

```sh
npm run report:campaign -- --manifest=<campaign-manifest.json> --cost-model=<programme-cost-model.json> --out=campaign-report
```

See the [programme cost input and allocation guide](../docs/operations/programme-costs.md). Without a model, cost KPIs are unknown; `--costs` is the older, partial Azure consumption input and is not automatically allocated or combined with `--cost-model`. Rate-based inference amounts are estimates, not per-case invoices. Missing coverage, source records, usage, tags or rates must not be interpreted as zero. Reports and inputs containing actual costs belong in authorized storage, not this public repository.

Both deployed campaigns (prod-sim, 2026-12-06) have been processed this way; the final one, `C261206034708`, is current and the first, `C261206004139`, is kept beside it in `docs/evidence/controlled-implementation/`. To refresh for a new campaign: pull its evidence artifact from the evidence registry (about 3 minutes), run the two commands above (under a minute), then `npm run fabric:apply -- --campaign-manifest=<file>` (about 7 minutes) and `node scripts/fabric-report-visuals.mjs` (about 1 minute). The figures quoted in the business-case records are then updated by hand from `summary.md`.

These reports describe the synthetic system. They are not measurements of Estonian procurement. See [the decision](../docs/decisions/campaign-measurement-and-reporting.md), [the assumptions](../docs/assumptions/campaign-measurement.md) and the [business-case validation record](../docs/decisions/business-case-validation.md).

The campaign's need, offer and seeded review fixtures are not one end-to-end procurement; the seeded award evaluates different offers from those submitted during the run. The supplier-agent flow does not automatically reconfirm SME status, so its submissions remain unknown without an authorised representative's confirmation. Guardrail, audit, agent and incident summaries use the full exported images rather than a historical snapshot at `--as-of`. Real-user operation, a live register check and owner acceptance remain open; see [product measurement context](../docs/decisions/product-measurement-context.md).

### Reporting contract journeys (#100, #103, #104)

`src/campaign/scenarios/reporting.ts` holds the synthetic reporting journeys.
Their observations use `/reporting/views/<kind>/<dataset>/<surface>`, where
kind is `kpis`, `outcomes` or `business-case` and surface is `kpi-view` or
`audit-export`. Views use the currently authorized cases in a configured dataset;
the audit surface requires a separate assignment. Missing dataset items remain
visible as incomplete coverage rather than invented cases.

The earlier local oracle run on 2026-12-06 passed all six reporting contracts
before this record-driven refactor; it does not establish that the revised
campaign passes. Outcome and business-case contract datasets are not yet
seeded, and the missing-data KPI contract assumes response-population
completeness not established by the records. The independent campaign remains
unverified; see the [fixture boundary decision](../docs/decisions/fixture-seed-boundary.md).

### Synthetic business case (#104)

`/reporting/business-case` reads selected, authorized workspace case and
effort records; `?case=<reference>` narrows the selection. The separate
`/audit` route requires audit permission and includes provenance. A configured
dataset can be selected by path, but the historical synthetic business-case
datasets are not currently configured. Missing effort is not zero; a
comparator, programme costs, cash savings, attribution and returns remain
unknown where the records do not establish them. The synthetic profile and
mock identities do not authorize real use.

### Synthetic outcomes and guardrails (#103)

The local read-only `/reporting/outcomes` is assigned only to the mock
`programme-owner` and `assurance-owner`; `/reporting/outcomes/audit` is
restricted to `assurance-owner`. For example:

```sh
curl -H 'Cookie: mock_session=programme-owner' http://127.0.0.1:3000/reporting/outcomes
curl -H 'Cookie: mock_session=assurance-owner' http://127.0.0.1:3000/reporting/outcomes/audit
```

The report uses selected workspace case, measurement, offer and
review-application records. `?case=<reference>` narrows the selection and
`as_of` accepts a non-future offset-qualified timestamp. Accepted submissions
are observations, not proof of a complete bidder population; competition
coverage and compliance remain unknown without supporting evidence. The audit
export includes scoped provenance, not bid content. The historical synthetic
outcome datasets are not yet configured, and the incident register cannot
establish case-scoped suspected or confirmed counts.

### Synthetic review-application register (#151)

The register is synthetic only. Its officer-entry and external-source decision,
measurement definitions and open approvals are in the
[decision](../docs/decisions/review-application-register.md) and
[assumptions](../docs/assumptions/review-application-register.md). It is not a
real-use register. The synthetic officer page is linked from a case at
`/workspace/officer/<case>` and is also at
`/review-applications/page?case=<case>`.

`officer-case-001` can call the following form-encoded endpoints; suppliers
and reporting identities cannot read entries:

| Operation | Endpoint and fields |
|---|---|
| Create | `POST /review-applications`: `case`, `review_reference`, `filed_on` (YYYY-MM-DD), `applicant_role` (`supplier` or `other`), `decision`, `status` (`pending` or `resolved`), `outcome` (`pending`, `upheld`, `not-upheld` or `other`). Status and outcome must agree. |
| Update | `POST /review-applications/<id>` with the same complete set of fields. |
| Link evidence | Include `evidence_request_id` once per #53 request, up to 20; each must match the case, review reference and contested decision. Each update replaces the links. This does not grant evidence access. |
| Read | `GET /review-applications?case=<case>` returns current entries, coverage and append-only application and coverage histories. |
| Declare coverage | `POST /review-applications/coverage`: `case`, `challengeable` (`yes`, `no`, `unknown`), `complete` (`yes` or `no`). Only a challengeable case can be complete; changes invalidate completeness. |

The register stores a role, not bidder identity. Free-text fields must not
contain real personal or confidential data. Reporting aggregates only cases
with register activity or declarations and labels this scope; it does not
assert the rest of the workspace is covered. Campaign reports use each
manifest's need case and show unknown applicability and incomplete coverage
instead of assuming missing entries mean zero disputes.

OUTCOME-001 and OUTCOME-002 had no approval records on this branch when tested.
The scripted tests use independently hand-calculated literal expectations, but
there is no model-driven journey or independently protected evidence. No
contract or oracle is executed here. This local prototype is not real
procurement, Azure or Fabric, legal assurance, qualification, or acceptance
of #103. Protected custody, matched journeys and independent verification
remain outstanding.

The local server exposes read-only JSON at `/reporting/kpis/KPI-001` and
`/reporting/kpis/KPI-002`, for the mock identities `ops-kpi-reader-001` and
`ops-kpi-reader-002` only. Optional `as_of` is an offset-qualified ISO
timestamp; otherwise the local clock is used. Responses include the cutoff,
calculation version, workflow/unit rollups, and scoped source observations.
For example:

```sh
curl -H 'Cookie: mock_session=ops-kpi-reader-001' \
  'http://127.0.0.1:3000/reporting/kpis/KPI-002?as_of=2026-03-01T00%3A00%3A00Z'
```

These are **local synthetic fixtures**, not a connection to Fabric or Azure,
real procurement measurements, or evidence of productivity improvement.
The KPI contracts had no approval records on this branch when these local tests
ran. The tests use separately written literal expectations; no oracle or
contract is modified or run. A model-driven journey and independently protected
measurement evidence remain outstanding. The separate Fabric integration
above uses synthetic data and does not establish acceptance.
Do not treat these results as qualification or issue acceptance.

The measurement input is intentionally separate from the existing case,
notice, offer, and review stores: their case creation, platform-publication,
offer submission and review timestamps are not explicit active-effort reports
or evidence that all required contract signatures exist. This synthetic
adapter therefore does not claim to measure those product journeys. A future
adapter must establish provenance and completeness, including started
unsubmitted responses, before using live evidence. Restricted bid content is
not part of this fixture or reporting projection. Mock identities are not a
production access-control boundary.

Buyer effort is per procedure or call-off, supplier effort per started
response; these populations and workflow/unit rollups are separate. Reports
must explicitly declare completeness and measured versus stubbed-estimate
hours; estimates and measured amounts are also shown separately. Corrections
replace a referenced report and retain its inactive history and source.
Unreported or incomplete effort is missing/partial, never zero or inferred
from timestamps; reported zero remains a valid observation. As-of filtering
uses event occurrence and recording times, effort recording times, and explicit
completeness times. The last observed signature counts only after all required
signatures are declared complete. Elapsed durations use absolute instants,
first publication and last required signature. Full flow requires initiation;
publication-to-signature is never substituted for it. Inapplicable, unknown,
missing, and invalid-order timing are shown separately; exclusion reasons are
mutually exclusive, with applicability then signature then start taking
precedence. Empty populations have null coverage and statistics. The fixture
source labels and completeness declarations are synthetic assertions, not
independently authenticated evidence.

## Advisory qualification records

`/reporting/qualification` is a local JSON exercise, not a release gate.
The mock `assurance-owner` can POST a snapshot; `programme-owner`,
`assurance-owner` and `ops-admin-001` can list and read runs. The product owner
can POST an `accept` or `reject` decision and the administrator an `override`
to `/reporting/qualification/{id}/decision`, with a nonempty `reason`. These
are append-only, attributed mock records, not authentication. Decisions never
change the evidence result or waive legal, operational or human controls.

A snapshot contains `agentVersion`, `modelVersion`, `scenarioSet`, `evaluator`,
`environment`, `tool`, `policy`, a nonempty `cases` array (`id`, `group`,
`seriousRisk`, the latter nullable), and an `attempts` array. Each attempt has
`caseId`, `path` (`scripted` or `synthetic`), a lowercase SHA-256
`contractHash`, `outcome` (`correct`, `escalated`, `incorrect`, `inconclusive`),
boolean `independentCompletion`, separate `deterministic` and `qualitative`
results (`pass`, `fail`, `inconclusive`), nullable `evidenceRef`, `seconds`
and `costUsd`. Independent completion is only valid for correct completion.
Use fictional data only; the database is not protected evidence storage.

Each snapshot and all attempts are retained, including repeated attempts, with
server-assigned IDs and recording time; a later successful assertion does not
erase an earlier failure. Reports show separate path/group denominators,
coverage, asserted outcomes, failure counts, and time/cost including missing
measurements, plus serious-risk coverage. Counts are **unverified assertions**,
not independent findings. `claimedIndependentCompletion` and its percentage
reflect client claims only; verified independent completion and its percentage
are `null` (unavailable), not zero or a verified finding. Previously stored
reports are presented with the same labels without changing their records.
Five cases per group and risk and 95% per ordinary
group are provisional minima, not approved agent-specific settings; this is
not a statistical reliability claim. A mismatch or absence of exact path hashes,
missing evidence or measurements, and insufficient coverage are surfaced.

### Protected oracle results for a release (#92)

A snapshot may also carry `protectedOracleResults`: the content-free
`held-out-report/v1` document published by the oracle's held-out runner
(`oracle/README.md`). With it, `cases` may be empty. The document is accepted
only in its group-level form; unknown fields or anything per-case is rejected
with 400. The agent runtime never reads these reports or their results.

The report then adds `protectedEvidence` and `flags`:

- `protectedEvidence.status` is `absent`, `applied`, `no-group-results` (the
  run stopped before judging, for example inaccessible custody) or
  `release-mismatch` (the document names another release than `agentVersion`
  and is not applied).
- `protectedEvidence.groups` shows, per scenario group, visible and held-out
  coverage, correct and total counts, missing evidence, serious failures, the
  group outcome and reason, the baseline (`first-baseline` until a qualified
  baseline exists), regression, time, cost and the oracle's qualification
  reasons.
- `protectedEvidence.source` shows the case-set hash and version, who approved
  the expectations and the settings and on what basis, the execution state and
  whether the disclosure review was clean.
- `status` is `flagged` when any group failed its target or has a serious
  failure, `inconclusive` when evidence is missing or the results could not be
  applied, `flagged` when only review reasons remain (for example cost was not
  measured), and `criteria-met-advisory` only when nothing is flagged.
- Reading a run returns `ownerDecision` (the product owner's latest decision,
  or `pending`) and `administratorOverride`. Neither changes `status`.

Without protected results every report stays flagged or inconclusive as
before. In all cases `qualified` is `false` and `guardrailsWaived` is `false`:
qualification is the product owner's recorded decision, and neither a
decision nor an override relaxes legal, operational or human controls.

Limits: the document is submitted by the mock `assurance-owner` and its
authenticity is not verified here (the workflow attests it, but this endpoint
does not check the attestation). Its approvals are exact-hash assertions made
under delegation, not independent assurance. No qualified baseline exists, so
there is no regression comparison. Only scripted journeys run in the held-out
lane; there is no model-driven path or second judge, and cost is not measured.
No deployment, production reliability, or legal permission is implied.

`tests/end-to-end/held_out_adapter.py` is the product-side adapter the
held-out runner calls. It receives journey steps only, never checks or
expected values, and supports two kinds of journey:

- direct portal requests for the CASE-001 and CASE-002 journeys against a
  throwaway local workspace (or `target_url`), with evidence read through the
  audit export. The audit export is readable only for the two public case
  references, so those held-out cases cannot vary the reference;
- variants of a registered campaign scenario. `src/campaign/held-out-variant.ts`
  takes a variant document that names a base scenario and replaces the scripted
  steps of some of its stages (literal arguments, or `{"$from": "operation.field"}`
  for a value from an earlier result in the same stage). It runs the variant
  once, scripted, in a fresh tender workspace under the labelled local
  simulation, with the base scenario's own actors, operations and read-only
  observation definitions. A variant cannot add a stage, an operation of
  another role or an observation. Variation is confined to step arguments,
  because fixtures such as `SYN-LIMIT-001` are seeded by the product, and
  journeys that need a product agent need the model configured.

Run the tests with
`python procurement-system/tests/end-to-end/test_held_out_adapter.py`
(needs `oracle/requirements.txt`) and
`node --test tests/campaign/held-out-variant.test.mjs`.

## Shared agent runtime (Foundry inference)

Agents are built on `src/agent-runtime/` (see
`docs/decisions/foundry-agent-runtime.md`). An agent supplies an
`AgentDefinition` (`id`, `version`, `instructions`, `permittedActions`,
`outputSchema`, `renderInput`, optional `validateOutput`, `proposals`).
`runAgent(db, client, definition, context)` checks the requester, pause state
and per-case version pin, calls the model, validates the JSON output and
checks every proposed action with `checkAgentAction` (the officer policy and
case-limit rules; a negotiation action passes only through the negotiation
policy gate). Results are
`proposed`, `held`, `blocked` or `failed`; nothing takes effect until
`decideProposal` records an authorised human approval of the exact output
hash and `applyProposal` re-checks pause and policy. `qualificationAttemptFromRun`
maps a run to a #92 attempt, leaving the oracle outcome `inconclusive`.

Tests inject a fake `InferenceClient`; `npm test` needs no Azure. Production
uses `createInferenceClientFromEnv`, which reads `FOUNDRY_OPENAI_ENDPOINT`,
`FOUNDRY_MODEL_DEPLOYMENT`, `FOUNDRY_MODEL_NAME`, `FOUNDRY_MODEL_VERSION`,
optional `FOUNDRY_API_VERSION` and `AZURE_CLIENT_ID`, authenticates with Entra
and fails closed when configuration is missing. `infrastructure/foundry.bicep`
deploys the Entra-only Foundry account, project and a `DataZoneStandard`,
`NoAutoUpgrade` model deployment in Sweden Central. With those outputs set,
`FOUNDRY_LIVE_TEST=1 npm run test:live-foundry` runs the opt-in live probe.
For a read-only SKU inventory of the shared and legacy accounts and SRE agent,
run `node scripts/check-model-inventory.mjs <subscription-id>` from this
directory. It fails while a Global Standard or missing shared deployment
remains; it is not continuous enforcement or proof of residency. See
`docs/decisions/eu-model-deployments.md` for the gated cutover and deletion gap.
