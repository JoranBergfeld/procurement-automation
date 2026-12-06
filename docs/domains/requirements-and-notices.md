# Requirements and notice validation

**Status:** synthetic mode only; [real mode](../../README.md#operating-modes) is under construction and refused at startup. Implemented: model-driven Requirement Structuring proposals, versioned requirements with human approval, one synthetic notice draft per case, local eForms validation with the pinned SDK (subtype 16 only), three hand-encoded Estonian checks and the platform publication gate. Not implemented: submission to the Estonian register or TED, other notice subtypes, the Estonian field matrix, formal amendments after publication. Engine and rule choices are delegated implementation decisions pending owner ratification; nothing here is legally reviewed.

## Why this domain

Every procurement starts with a buyer's need that has to become something suppliers can respond to: a structured requirement and a notice. This is the first point where an agent produces content that later binds the procurement, so it is where the project's rule "agents propose, humans approve" is first enforced.

The notice also carries legal form. The [eForms research](../research/eforms-publication.md) (Wayfinder [#49](https://github.com/JoranBergfeld/procurement-automation/issues/49)) found that Estonian notices must follow the EU eForms standard plus national rules in the Public Procurement Act (RHS). The [publication resolution #31](https://github.com/JoranBergfeld/procurement-automation/issues/31) separates **platform publication** (availability to eligible suppliers inside this platform, see [GLOSSARY.md](../../GLOSSARY.md)) from publication in a public register. This domain makes sure no draft reaches platform publication unless it is approved by an authorised human and has a current local validation pass. It does not, and cannot, give official assurance.

## What this domain really is

Three linked artefacts per case, each versioned in SQLite:

- **Requirements version**: a quantity plus a description, either written by the officer (agents-off cases) or applied from an accepted agent proposal. Every edit creates a new version; approval attaches to one version only.
- **Notice draft**: one row per case with a version number, an officer-editable title, a *validation context* key and the requirements version it is bound to.
- **Notice events**: an append-only history of drafts, validations, approval attempts, blocks and publication.

Around them sit two engines:

- The **Requirement Structuring agent** (`requirement-structuring@1.0.0`) turns the free-text need into a description, a quantity, a notice title and a list of uncertainties. It runs at autonomy level L2 per the [autonomy decision](../decisions/agent-autonomy.md); its pinned prompt still says "L3", a recorded label discrepancy that grants no extra authority.
- The **local notice validator** generates eForms XML from the draft and returns `pass`, `failed` or `inconclusive`. A pass means "every encoded required check ran and passed"; it is a local prediction, not TED approval, register acceptance, official publication or legal compliance ([decision](../decisions/eforms-notice-validation.md), item 11).

The *validation context* is a versioned synthetic fixture holding buyer, review body, procedure, CPV, NUTS and deadline facts. Two exist: `fixture` (complete, above-threshold open procedure for supplies) and `simple-unresolved` (below-threshold simple procurement whose eForms subtype is unknown, so it always validates inconclusive). Any other key, including `missing`, means missing context.

Case creation also snapshots procedure, workflow and buyer context from the selected notice context for measurement ([product measurement context](../decisions/product-measurement-context.md), pending owner ratification). That snapshot belongs to [measurement and business case](measurement-and-business-case.md); this domain only supplies the notice facts it reads.

## Flow

From need to platform publication on an agent-assisted case:

```mermaid
flowchart TD
    A["Officer creates case with need and validation context"] --> B["Requirement Structuring agent run"]
    B --> C{"Output schema valid and local notice validation pass?"}
    C -- no --> D["Run recorded without applicable proposal"]
    C -- yes --> E["Proposal shown to officer"]
    E --> F{"Approver accepts exact output hash?"}
    F -- reject --> D
    F -- accept --> G["Apply: new requirements version and notice draft, both unapproved"]
    G --> H["Officer corrects requirements and notice title"]
    H --> I["Approver approves current requirements version"]
    H --> J["Officer runs local eForms validation"]
    J --> K{"Result"}
    K -- "failed or inconclusive" --> H
    K -- pass --> L{"Publish gate"}
    I --> L
    L -- blocked --> M["publication-blocked event"]
    L -- ok --> N["Platform publication; requirements locked"]
```

The validator itself:

```mermaid
flowchart LR
    A["Draft + context key"] --> B{"Context known?"}
    B -- no --> X["inconclusive"]
    B -- yes --> C["Estonian checks RHS 45(6), 93, 125"]
    B -- yes --> D{"Subtype established?"}
    D -- no --> X
    D -- yes --> E["Generate subtype 16 XML"]
    E --> F["SDK worker: XSD + static Schematron"]
    F -- "not executed" --> X
    F -- executed --> G["Collect errors and warnings"]
    C --> H{"Any failure?"}
    G --> H
    H -- yes --> Y["failed"]
    H -- "no, but something missing" --> X
    H -- "no, nothing missing" --> Z["pass"]
```

`failed` takes precedence over `inconclusive`; SDK warnings never fail a notice.

## Technical architecture

```mermaid
flowchart LR
    subgraph WS["Officer workspace server"]
        R["server.ts case and notice routes"]
        RA["requirements.ts agent routes"]
        NV["notice-validation.ts"]
    end
    AG["agents/requirements.ts agent definition"]
    RT["agent-runtime"]
    NX["eforms/notice-xml.ts"]
    EE["eforms/estonian-checks.ts"]
    SDK["eforms/sdk.ts"]
    W["eforms/sdk-worker.ts child process"]
    ART[(".eforms-sdk/ prepared artefacts")]
    DB[("cases.sqlite")]
    R --> NV
    RA --> RT --> AG --> NV
    NV --> NX
    NV --> EE
    NV --> SDK --> W --> ART
    R --> DB
    RA --> DB
```

| Component | File | Role |
|---|---|---|
| Agent definition | [agents/requirements.ts](../../procurement-system/src/agents/requirements.ts) | Instructions, JSON output schema (description up to 4000 chars, integer quantity, title up to 200 chars, up to 20 uncertainties), `validateOutput` that runs the notice validator, and two proposed actions. |
| Agent routes and apply | [officer-workspace/requirements.ts](../../procurement-system/src/officer-workspace/requirements.ts) | `/cases/<ref>/requirements-agent` with `propose`, `approve`, `reject`, `apply`; snapshot and stale-draft checks; tables `requirement_proposal_inputs`, `structured_requirements`, `manual_requirement_descriptions`. |
| Case and notice routes | [officer-workspace/server.ts](../../procurement-system/src/officer-workspace/server.ts) | Case creation, requirements edit and approve, `/cases/<ref>/notice/{edit,validate,publish}`, notice history rendering. |
| Validator | [officer-workspace/notice-validation.ts](../../procurement-system/src/officer-workspace/notice-validation.ts) | Context registry, three-valued result, evidence record, disclaimer and known gaps. |
| XML generator | [eforms/notice-xml.ts](../../procurement-system/src/eforms/notice-xml.ts) | Builds a subtype 16 contract notice modelled on the SDK's `cn_24_minimal` example; empty fields are omitted so SDK mandatory rules report them. |
| Estonian checks | [eforms/estonian-checks.ts](../../procurement-system/src/eforms/estonian-checks.ts) | Ruleset `ee-rhs-procedure-checks@2026-11-01.1`, `legal_review: "not performed"`, plus five reported known gaps. |
| SDK client and worker | [eforms/sdk.ts](../../procurement-system/src/eforms/sdk.ts), [eforms/sdk-worker.ts](../../procurement-system/src/eforms/sdk-worker.ts) | Long-lived child process per artefact directory running xmllint-wasm (XSD) and SaxonJS (compiled Schematron). |
| Pin and preparation | [eforms/eforms-sdk.lock.json](../../procurement-system/src/eforms/eforms-sdk.lock.json), [scripts/prepare-eforms-sdk.mjs](../../procurement-system/scripts/prepare-eforms-sdk.mjs) | eForms SDK 1.16.1 and SchXslt 1.10.1 from Maven Central with SHA-256 pins; compiled at build or `pretest` time. |
| Tests | [tests/eforms/](../../procurement-system/tests/eforms/) | SDK conformance against published example reports, validator results, Estonian checks. |

**Data stores.** All state lives in the officer workspace SQLite image (`cases.sqlite`, or `CASE_DB`): `cases`, `versions`, `approvals`, `approval_attempts`, `notices`, `notice_events` (schema in [storage/initialize.ts](../../procurement-system/src/storage/initialize.ts)) plus the three agent tables above. Agent runs, proposals and decisions are stored by the shared [agent runtime](agent-runtime.md). This is a synthetic prototype schema, not the real-use ledger described in [ledger and evidence](ledger-and-evidence.md).

**Prepared artefacts.** `procurement-system/.eforms-sdk/` (or `EFORMS_SDK_DIR`) holds the SDK XSDs, one compiled SaxonJS stylesheet per subtype, English rule texts and `manifest.json` with every hash. It is ignored by Git and rebuilt from the pin: `npm run eforms:prepare`, automatically by `npm test` via `pretest` (with `--with-examples`), and in a Docker build stage. Preparation needs outbound HTTPS to `repo1.maven.org`; nothing is downloaded at validation time.

**Azure.** Inference goes through the shared Foundry runtime configured by `FOUNDRY_*` settings (see [agent runtime](agent-runtime.md)). Validation runs inside the officer container; the decision records local measurements only (about 345 MB for the worker under a 1 GiB, 0.5 vCPU limit) and has not been measured in Azure Container Apps ([assumption 9](../assumptions/eforms-notice-validation.md#9-build-and-runtime-environment)). Deployment is covered by [deployment and operations](deployment-and-operations.md).

**Interfaces to other domains.** Access roles (`edit`, `approve`, case assignment) come from [identity, access and privacy](identity-access-privacy.md). A published notice is what suppliers see in the [workspace and portals](workspace-and-portals.md) domain and is the starting point for [limits, negotiation and escalation](limits-negotiation-escalation.md). Campaign scenarios `notice-001` and `notice-002` drive these routes and are judged as described in [scenario oracle and campaigns](scenario-oracle-and-campaigns.md). `notice_events` of type `platform-publication` feed the publication timestamps used in measurement reports.

## Deep dives

### 1. Proposal, acceptance and application of agent drafts

`proposeRequirements` refuses a case whose notice is published, runs the agent through the shared runtime and records a `requirement_proposal_inputs` row with the requirements version and notice version it started from, plus the chosen validation context.

The agent's `validateOutput` is the important guard. Besides schema validation by the runtime, it calls the same `validateNotice` the officer route uses, with a placeholder case reference and the output's title and description. Only a `pass` returns no problems; otherwise the run carries the validator's message and up to ten failures and ten missing items, and no proposal can be accepted. So missing context (`missing`) or the `simple-unresolved` context always yields no applicable proposal.

Acceptance (`decideProposal`) binds a named approver to the exact output hash shown on the page. Application (`applyRequirementProposal`) then:

1. refuses agent actors, non-approvers, unknown runs and runs already applied;
2. refuses if the notice was published meanwhile (`published-requirements-locked`);
3. refuses if either the requirements version or the notice version changed since the run started (`stale-draft`);
4. revalidates the stored output against the schema, then in one transaction inserts a new requirements version authored by `requirements-agent-<case>`, its `structured_requirements` row with uncertainties, an upserted notice draft at the next version bound to that requirements version, and an `agent-draft-applied` notice event.

Nothing is approved by this step. The officer still corrects and approves the requirements version, and approves publication separately. Edits to a structured or manual requirement copy the description into a new version, so any later edit needs a fresh approval. Agents-off cases skip the agent entirely and store the officer's need text in `manual_requirement_descriptions`.

### 2. Running the pinned eForms SDK locally

The [decision record](../decisions/eforms-notice-validation.md) chose to execute the SDK's own artefacts rather than hand-write eForms rules. `prepare-eforms-sdk.mjs` downloads the SDK and SchXslt jars, checks their SHA-256 against the lock and the SDK's `VERSION` file, extracts XSDs, transpiles `schematrons/static/complete-validation.sch` for phase `eforms-16` with SchXslt, compiles the XSLT to a SaxonJS export with `xslt3`, and writes `manifest.json` recording the lock hash, engine versions and the hash of every schema and stylesheet.

At validation time `sdk.ts` keeps one worker process per artefact directory. Requests go to the worker as one ASCII-escaped JSON line each, so no character in a title or description can split a message; answers must arrive in order with the expected id, or the worker is killed. A start failure, exit, unreadable answer or 120-second timeout resolves every waiting request as `executed: false`. The worker exits 120 seconds after its last request.

The worker (`sdk-worker.ts`) refuses to run unless the manifest matches the current lock file hash and SDK pin, the subtype is prepared, the installed SaxonJS version matches the one the rules were compiled with, and the stylesheet and every schema match their recorded hashes. It then validates XSD with xmllint-wasm and runs the Schematron stylesheet, parsing SVRL output for active patterns, fired rules and failed asserts. If no pattern or rule fired the run is "not executed". Failed asserts carry the SDK rule id and its English text from the SDK translations.

Fidelity evidence is narrow: [sdk-conformance.test.mjs](../../procurement-system/tests/eforms/sdk-conformance.test.mjs) checks that for the twelve subtype-16 example notices shipped with SDK 1.16.1 the engine reports exactly the failed rule ids in the SDK's published reports. Whether TED and the register accept 1.16.1, and whether subtype 16 is the right form for the synthetic context, are open assumptions ([1](../assumptions/eforms-notice-validation.md#1-sdk-1161-is-an-acceptable-version-to-validate-against), [2](../assumptions/eforms-notice-validation.md#2-notice-subtype-16-is-the-right-form-for-the-complete-synthetic-context), [7](../assumptions/eforms-notice-validation.md#7-the-prepared-engine-behaves-like-the-sdks-reference-toolchain)). Dynamic SDK rules, TED's Central Validation Service and libxml2-versus-Xerces differences are not covered.

### 3. Estonian checks, the three-valued result and the publication gate

`evaluateEstonianChecks` encodes three provisions from the research's working translations, each with its source:

- **RHS § 45(6)**: the threshold or voluntary-transmission marking must be set; whether it is correct for the value is not checked.
- **RHS § 93**: the open-procedure deadline is decided only where all listed minimums agree. With no reduction basis, under 30 days fails and 45 or more passes; with a prior information notice or urgency, under 15 fails and 25 or more passes. Anything between is inconclusive because the category-specific minimum is not encoded.
- **RHS § 125**: a simple-procurement deadline needs 15 days (supplies, services) or 25 days (works).

Other procedure types add an inconclusive "no rule encoded" check. The figures and the § 93 approach are unreviewed assumptions ([4](../assumptions/eforms-notice-validation.md#4-the-encoded-rhs-figures-are-correct), [5](../assumptions/eforms-notice-validation.md#5-deciding-rhs--93-only-where-every-listed-minimum-agrees-is-sound)). The dispatch date is the validation day and the deadline is dispatch plus the context's tender period at 10:00 UTC ([assumption 10](../assumptions/eforms-notice-validation.md#10-dates-generated-at-validation-time-are-adequate-for-the-synthetic-journeys)).

`validateNotice` merges SDK and Estonian outcomes: any failure gives `failed`, otherwise anything missing gives `inconclusive`, otherwise `pass`. Every result records validator version `notice-validator-2`, context and context version, SDK version and hash, engine versions, schema verdict, rule counts, up to 25 errors and 10 warnings, every Estonian check, the five Estonian known gaps plus two engine limits, the disclaimer, and the generated XML with its SHA-256. Reporting a pass while the Estonian field matrix is unknown rests on [assumption 6](../assumptions/eforms-notice-validation.md#6-a-pass-may-be-reported-while-the-estonian-field-matrix-is-unknown), pending owner review.

The officer route stores each result as a `local-validation-<result>` notice event, generating the notice from the requirements version the draft is bound to, not the newest one. Edit, validate and publish all require the submitted notice version to equal the current one and the notice to be unpublished. Publication is allowed only when, at that moment:

- the actor has approve authority (otherwise an `approval-denied` event is recorded);
- the latest validation of the current notice version is a pass from `notice-validator-2` with `sdk_executed: true`, so passes from the earlier fixture validator no longer count;
- the notice's context is still a known context;
- the notice is bound to the current requirements version and that version is approved.

Failing any condition records `publication-blocked`. Passing writes `authorised-officer-approval`, sets `published = 1` and writes `platform-publication` in one transaction. After that, requirement edits and new agent proposals are refused; formal amendments are not implemented. The full notice history stays on the case page so an earlier failed or inconclusive result remains visible after correction.
