# Officer workspace and supplier portal

**Status:** synthetic mode only; [real mode](../../README.md#operating-modes) is under construction. A single server-rendered Node.js application serves the officer workspace, a supplier portal and many older role pages from one listener. Real-data mode and `NODE_ENV=production` are refused at startup. The bilingual Estonian/English review centre (`/workspace`) is implemented for two officer journeys and two supplier journeys. The planned separate public-HTTPS supplier portal, the Veera/e-Gov component library, the steering console and the full bilingual coverage are not implemented yet.

## Why this domain

People need somewhere to make the decisions that the agents must not make. The specification ([#57](https://github.com/JoranBergfeld/procurement-automation/issues/57), "Interfaces, transparency and security") asks for a private officer workspace and an authenticated supplier portal. Officers approve requirements, case limits, negotiation envelopes, offer reviews and the award there. A **supplier representative** reviews their organisation's offer and simulates signing the exact version there. The UI decision ([#41](https://github.com/JoranBergfeld/procurement-automation/issues/41)) settles the scope:

- **Two front ends:** an officer workspace and a supplier portal, sharing one project-built API.
- **Language:** Estonian is the default and English is fully supported.
- **Notifications:** shown in the site only.
- **Supplier requests:** tender-specific request threads, not general chat.
- **Supplier agents:** they never use the human portal. They go through the X-Road boundary ([supplier agents and X-Road](supplier-agents-and-xroad.md)).

This domain is where those human decisions take effect. It is also where every other domain becomes reachable over HTTP. That makes the server's startup refusals and request guards the main safety layer of the controlled implementation.

## What this domain really is

There is no separate front-end application. [`server.ts`](../../procurement-system/src/officer-workspace/server.ts) is a plain `node:http` server with no web framework. It builds HTML with template strings and returns JSON for API and audit routes. The runtime dependencies in [`package.json`](../../procurement-system/package.json) contain no UI library. "Officer workspace" and "supplier portal" are therefore groups of routes in one process:

| Surface | Routes | Language | State |
|---|---|---|---|
| Bilingual review centre, officer side | `/workspace`, `/workspace/officer`, `/workspace/officer/<case>` | ET (default) / EN | Implemented for requirement correction and approval |
| Bilingual review centre, supplier side | `/workspace/supplier`, `/workspace/supplier/<case>/<offer>` (`/sign`, `/submit`) | ET / EN | Implemented for assigned draft offer review, simulated signing and submission; organisation-level SME self-declaration remains mock-only |
| Older officer pages | `/`, `/cases`, `/cases/<ref>`, notice, requirements agent, limits, escalations, offers, reviews, award, transparency | Mostly English | Implemented; outside the review centre |
| Older supplier pages | `/supplier/notices`, `/access` (organisation administration) | English | Implemented |
| Reporting and audit APIs | `/reporting/...`, `/audit/...`, `/campaign/tender-workspaces` | JSON | Implemented for synthetic data |

The review centre follows variant B ("Ülevaatuskeskus", review centre) of the throwaway [design prototype](../prototypes/procurement-website/index.html), switched with `?variant=A`, `B` or `C`. The specification names variant B as the preferred visual starting point, not a finished design. The blue-and-white styling, horizontal navigation and shared decision queue follow the Veera/e-Gov direction in spirit. They do not use the Veera component library and claim no conformance to it ([accessibility observations](../../procurement-system/docs/bilingual-accessibility.md)).

Everything in this domain is synthetic:

- **Identities:** mock and harness identities are fictional and impersonable by anyone with access. Entra accounts receive generated principals, but the workspace remains synthetic-only.
- **Signing:** simulated (`mode = 'simulated'` in `workspace_signatures`). It is not a qualified electronic signature.
- **Branding:** pages carry a "Synthetic procurement workspace — local demonstration only" banner, and the review centre shows a local-demonstration notice in its header.

Who may sign in, and how, belongs to [identity, access and privacy](identity-access-privacy.md). This document covers only how the server applies it.

## Flow

How one request reaches a handler (mock sign-in mode):

```mermaid
flowchart TD
    A["Browser request"] --> B{"Signed gateway transport?"}
    B -- "yes, on product listener" --> X["Socket destroyed"]
    B -- no --> C{"Front Door ID header wrong?"}
    C -- yes --> F["403"]
    C -- no --> D{"Runtime guard"}
    D -- "/healthz" --> H["200 synthetic_only"]
    D -- "private deployment, no access key" --> K["401"]
    D -- pass --> E{"Tender workspace header?"}
    E -- yes --> T["Tender image store"]
    E -- no --> S["Shared workspace store"]
    T --> R["serveStoredRequest: buffered response in one commit"]
    S --> R
    R --> HD["handle(): route chain"]
    HD --> W["handleWorkspace: /workspace pages"]
    HD --> O["Domain handlers: limits, offers, award, ..."]
```

The officer journey in the review centre, including the stale-version refusal that the browser tests drive on purpose:

```mermaid
sequenceDiagram
    participant O as Officer
    participant W as "/workspace"
    participant C as "/cases/ref/edit or approve"
    O->>W: Choose language (POST /workspace/language)
    O->>W: Enter as officer (/login?identity=...&workspace=1)
    W-->>O: Decision queue and assigned cases
    O->>W: Open /workspace/officer/ref
    O->>C: Save new quantity (hidden version id)
    alt version changed meanwhile
        C-->>O: 409, one reason, link "Open the current version"
    else current
        C-->>O: 303 back, outcome cookie, focus on status
    end
    O->>C: Approve this version
```

The supplier journey: list draft offers → open offer → simulate signing (exact version and content hash) → submit. Submission goes through `recordOfferAction` in [`offers.ts`](../../procurement-system/src/officer-workspace/offers.ts). The offer rules themselves belong to [offers, review and award](offers-review-award.md).

## Technical architecture

```mermaid
flowchart LR
    subgraph Process["Node.js process (server.ts)"]
        P["Product listener :PORT"]
        HL["Harness listener :HARNESS_PORT (optional)"]
        XR["X-Road adapter :XROAD_ADAPTER_PORT (optional)"]
        G["Guards: gateway refusal, Front Door, runtime-guard"]
        HS["serveStoredRequest"]
        RT["handle() route chain"]
        WS["workspace.ts review centre"]
    end
    P --> G --> HS --> RT --> WS
    HL --> G
    HS --> ST{"WorkspaceStore"}
    ST --> L["SQLite file (cases.sqlite)"]
    ST --> CK["Azure SQL checkpoint"]
    ST --> LG["Azure SQL ledger"]
```

**Key files**

- [`server.ts`](../../procurement-system/src/officer-workspace/server.ts): startup checks, the fixed mock identity table, the Entra route allowlist and case checks, `handle()`, `createOfficerServer`, `createEntraServer`, and listener wiring.
- [`workspace.ts`](../../procurement-system/src/officer-workspace/workspace.ts): the bilingual review centre. It holds the `words` dictionary (`et`, `en`), `locale()`, the shared `page()` layout, `officerError()`, the officer and supplier handlers, and the `workspace_signatures` table.
- [`runtime-guard.ts`](../../procurement-system/src/officer-workspace/runtime-guard.ts): data-handling mode refusals, loopback versus private deployment, `/healthz`, the synthetic access key and `/deployment/release`.
- [`front-door-origin.ts`](../../procurement-system/src/officer-workspace/front-door-origin.ts): an optional `X-Azure-FDID` check ([Front Door hand-off decision](../decisions/front-door-origin-handoff.md), a conditional design that does not authorise exposure).
- [`storage/workspace.ts`](../../procurement-system/src/storage/workspace.ts), [`storage/http.ts`](../../procurement-system/src/storage/http.ts) and [`storage/tender-workspaces.ts`](../../procurement-system/src/storage/tender-workspaces.ts): the store interface, the per-request commit boundary and campaign tender isolation.
- Domain handlers such as `limits.ts`, `offers.ts`, `award.ts`, `escalation.ts` and `access.ts` sit in the same folder. They are documented by their own domains.

**Data stores.** `WORKSPACE_STORAGE` chooses the store, and any other value refuses startup:

- `sqlite` (the default): a local file named by `CASE_DB`, `cases.sqlite` by default.
- `azure-sql-checkpoint`: the whole SQLite file is committed to Azure SQL as a checkpoint.
- `azure-sql-ledger`: row changes are committed to Azure SQL ledger tables.

All three expose the same `WorkspaceStore` (`run`, optional `commit` and `confirmOnSecondary`, `close`). The handlers always see a `node:sqlite` `DatabaseSync`. The durable modes are covered in [ledger and evidence](ledger-and-evidence.md).

**Listeners.** The product listener binds `127.0.0.1` on loopback, or `0.0.0.0` in the internal Container Apps mode. `HARNESS_PORT` adds a second listener that always uses mock identities and always needs the access key. It is refused under `NODE_ENV=production`. With Entra sign-in, the synthetic journeys and campaign identities keep working only through this listener. `XROAD_ADAPTER_CONFIG` and `XROAD_ADAPTER_PORT` add the signed X-Road adapter. All three ports must differ.

**Azure.** The same image runs in an internal Azure Container Apps environment with public network access disabled. Front Door Premium and WAF belong to the landing-zone team and are off by default (`FRONT_DOOR_ORIGIN_MODE=disabled`). See [deployment and operations](deployment-and-operations.md).

**Running locally** (Node.js 24 or later, per [`procurement-system/README.md`](../../procurement-system/README.md)): `cd procurement-system`, `npm ci`, `npm run eforms:prepare` (otherwise every notice validation is inconclusive), then `npm start`. Open `http://127.0.0.1:3000` for the older landing page, or `/workspace` for the bilingual review centre. The prototype runs separately with `node docs\prototypes\procurement-website\server.cjs` on port 4173.

**Tests.** [`tests/browser/harness.mjs`](../../procurement-system/tests/browser/harness.mjs) starts the real server with `PORT=0` and `CASE_DB=:memory:`. It drives Chrome, Chromium or Edge over the DevTools protocol. [`journeys.mjs`](../../procurement-system/tests/browser/journeys.mjs) runs the four keyboard-only journeys, and [`run-journeys.mjs`](../../procurement-system/tests/browser/run-journeys.mjs) keeps evidence for the oracle. They are covered in deep dive 3.

## Deep dives

### 1. Refuse first: startup checks and the per-request guard chain

The module refuses to start before it builds any listener:

- **`resolveRuntimeMode`:** throws unless `DATA_HANDLING_MODE` is `synthetic-only` (it says so explicitly for `real-data`). It also throws when `SYNTHETIC_ONLY` is set to anything other than `true`, or `REAL_RIA_CONNECTION` to anything other than `false`.
- **Production:** `server.ts` throws on `NODE_ENV=production`, even with Entra sign-in.
- **Privacy audit:** enabling it without `AUTH_MODE=entra` throws.
- **Private deployment:** non-loopback binding is allowed only when `SYNTHETIC_PRIVATE_DEPLOYMENT=internal-container-apps`. It also needs `SYNTHETIC_ONLY=true`, `REAL_RIA_CONNECTION=false`, an access key of at least 32 characters, and a `RELEASE_IMAGE` pinned by `@sha256:` digest. All problems are reported together.

These checks look at configuration only. They do not inspect the data. Operators must still supply no real data.

Each request then passes this chain:

1. **`refuseProductGateway`:** destroys the socket for signed A2A/X-Road transport. That means `a2a-version`, `x-road-client`/`x-road-service` or `application/jose` headers, or the `/rpc` and `/r1` paths. On the product listener it also refuses `/gateway` paths other than a few audit and route reads. Supplier agents must use the X-Road adapter, never the human portal ([#41](https://github.com/JoranBergfeld/procurement-automation/issues/41)).
2. **`guardFrontDoorOrigin`:** returns 403 for a request that names a different Front Door profile or several. A request without the header falls through.
3. **`guardRequest`:** answers `/healthz` itself. In private deployment it requires `x-synthetic-access-key`, compared in constant time. `/deployment/release` always needs the key, and the release it reports is labelled `self_reported`.
4. **Entra listener only:** removes `x-synthetic-*`, `x-mock-*` and `authorization` headers (`stripHarnessHeaders`). It returns 404 for `/login` and `/campaign/*`, refuses cross-site writes, and limits the rate of sign-in attempts.

Errors are logged as `application.request.failed` without the message, because a message could carry tender content or token details into monitoring.

### 2. One request, one commit: buffered responses and tender workspaces

`serveStoredRequest` ([`storage/http.ts`](../../procurement-system/src/storage/http.ts)) runs the whole handler inside one store operation:

- **Buffering:** the handler writes to a `BufferedResponse`, which refuses to stream. The answer is sent to the client only after the commit that produced it has succeeded. A handler that does not finish its response fails the commit.
- **Deferred actions:** some handlers wait for a geo-secondary confirmation, using `deferUntilSecondaryConfirmation` or `releaseAfterSecondaryConfirmation`. Their outcome is decided in a second commit, retried up to three times on a checkpoint conflict.
- **Supplier portal:** the review centre has no real geo-secondary. Submission uses `simulatedSecondaryConfirmation()`, a local simulator driven by `SYNTHETIC_SECONDARY_CONFIRMATION` (`positive`, `late` or `missing`) that never receives a real receipt.
- **Ordering:** for the local SQLite store, `openLocalWorkspace` chains all operations on one promise. Requests therefore run one at a time against one database connection.

For synthetic campaigns, `campaign-operator` creates up to 40 isolated tender workspaces (`POST /campaign/tender-workspaces`). Each workspace ID must match `TENDER-…-SYNTHETIC`. A request carrying `x-synthetic-tender-workspace` is served by `tenderWorkspaceStore`. It loads that tender's gzipped SQLite image from the `tender_workspaces` table of the shared workspace, runs the handler against a temporary file and writes the image back in the same shared commit. A tender therefore shares the shared workspace's durability and geo-secondary confirmation. `campaign-evidence-collector` exports an image with its SHA-256, and the operator releases the image afterwards to keep the shared checkpoint small. The code states that this is isolation for synthetic runs, not a security boundary. The tender header is honoured only on mock listeners: the Entra listener strips it. How campaigns use this is covered in [scenario oracle and campaigns](scenario-oracle-and-campaigns.md).

### 3. Bilingual, keyboard-first rendering and how it is checked

Language and accessibility follow a few fixed rules in [`workspace.ts`](../../procurement-system/src/officer-workspace/workspace.ts):

- **Language choice:** `locale()` reads only the `workspace_locale=en` cookie and otherwise returns `et`. Estonian is the default, with no browser negotiation. `POST /workspace/language` sets the cookie and redirects with 303 to a `return` path, which must start with `/workspace` (any other path gets 400).
- **Shared layout:** every page uses one `page()` layout:
  - `<html lang>` matches the chosen language.
  - A skip link leads to `<main id="main" tabindex="-1">`.
  - The navigation offers only routes the role can open. A visitor gets just the way back to the start.
  - Each language has its own button, named in that language, with `aria-current` on the current one.
  - Focus is visible: a 3 px `:focus-visible` outline.
  - Cards wrap long identifiers for reflow (`overflow-wrap:anywhere`).
- **Refused actions:** `officerError` names exactly one reason (changed, published or already approved) and links to "Ava kehtiv versioon" / "Open the current version".
- **Focus after success:** a successful save, approval or signing sets a 60-second `workspace_outcome` cookie (`outcomeCookie`). The next page puts `tabindex="-1" autofocus` on its `role="status"` outcome and clears the cookie, so a refresh leaves focus alone.
- **Safe output:** all values pass through `escape()`.
- **Concurrency:** state-changing forms carry the exact version ID, or the version and its content hash for signing. A stale form therefore gets a 409 instead of overwriting newer data.

The browser journeys check this with axe-core 4.14.1 (rules tagged WCAG 2.0 and 2.1 A and AA) and an accessible-name check from the browser's accessibility tree. They also check for a visible focus outline at every Tab stop, emulated 200% and 400% zoom, and that no page falls back to the other language. Whether a journey reached its goal is judged from the scoped audit exports, such as `/audit/workspace-signatures/SYN-LIMIT-00x`, not from what the participant reports. The choices are recorded in the [decision record](../decisions/bilingual-workspace-accessibility-checks.md). They were taken under delegation and have **not been reviewed by the owner**. The [assumptions](../assumptions/bilingual-workspace-accessibility.md) are unvalidated.

Results in [bilingual-accessibility.md](../../procurement-system/docs/bilingual-accessibility.md):

- **Scripted runs:** pass all four journeys with no axe violation.
- **Model-driven runs:** no run has completed all four journeys.
- **Contracts:** UI-001 and UI-002 (and their supplier versions) are **inconclusive**, not passed. No language reviewer has assessed the Estonian or English wording.

Barriers that remain open include:

- case and offer lists that show identifiers only;
- titles that do not change after approval or signing;
- browser validation messages in the browser's language;
- older pages (`/cases`, `/access`, escalations) that are still English-only and outside `/workspace`.

Nothing here establishes WCAG 2.1 AA, EN 301 549 or legal compliance.
