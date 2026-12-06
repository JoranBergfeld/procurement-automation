# Identity, access and privacy

Synthetic mode only today. [Real mode](../../README.md#operating-modes), for real Entra users and real cases, is the target but is under construction: Entra sign-in is implemented but off by default, case authority is partial, real-data startup is refused and the DPIA remains a draft.

## Why this domain

Knowing who signed in does not establish what they may do in a procurement.
A procurement officer needs current authority for a case; a supplier
representative must not gain another supplier's private information; an
administrator must not turn account administration into procurement approval.
These boundaries also apply to a supplier agent, whose identity and permitted
actions are distinct from those of its supplier representative.

The [scope specification](https://github.com/JoranBergfeld/procurement-automation/issues/57)
and [identity decision](https://github.com/JoranBergfeld/procurement-automation/issues/32)
put assignments in the platform, require current-authority checks and limit
operator and auditor access. These are requirements, not proof that every
route already implements them.

Privacy belongs here because identities, access events and activity observations
can become attributable records. Minimising one log does not make the system
anonymous, establish a lawful basis, or remove copies elsewhere.
The [personal-data release decision](../decisions/personal-data-release-gate.md)
is partial and pending owner ratification. Engineering may proceed on explicit
assumptions, but that is not permission to process real data.

## What this domain really is

There are three connected boundaries:

- **Authentication:** opt-in Microsoft Entra ID sign-in identifies a tenant
  account; mock mode selects fictional principals and is not authentication of
  real people.
- **Authority:** account provisioning gives that identity a generated workspace
  principal. Application checks then determine organisation, case and action scope.
- **Privacy controls:** startup refuses unsupported data modes, while optional
  access auditing and live-record cleanup constrain specific synthetic paths.

Use the [glossary](../../GLOSSARY.md) distinction: a **Buying entity** is the
public organisation conducting procurement; an **Entity role** is a person's
responsibility within it. Code uses `organisation` for both buying entities
and suppliers. An Entra app role such as `Procurement.Officer` is not itself
a grant to every case of that buying entity.

The [Entra decision](../decisions/entra-sign-in.md) records single-tenant member
accounts, including supplier representatives, and one app registration per
environment. Its role mapping and unbindable harness principals await owner
review. It records sign-in as not enabled in any environment; this document
does not claim a successful live sign-in.

Account provisioning is not legal representation verification, and sign-in is
not a qualified electronic signature. Offer and award workflows belong to
[Offers, review and award](offers-review-award.md); signed supplier-agent
transport belongs to [Supplier agents and X-Road](supplier-agents-and-xroad.md).
The [runtime security decision](https://github.com/JoranBergfeld/procurement-automation/issues/33)
also covers hostile input and tool authority; those agent-context controls
belong to [Agent runtime](agent-runtime.md), not the identity cookie.

## Flow

```mermaid
flowchart TD
    Start["Workspace startup"] --> Data{"Synthetic flags valid"}
    Data -->|No| Refuse["Refuse startup"]
    Data -->|Yes| Production{"Production requested"}
    Production -->|Yes| Refuse
    Production -->|No| Mode{"Authentication mode"}
    Mode -->|Mock| Mock["Fictional principal selection"]
    Mode -->|Entra| Config{"Entra configuration valid"}
    Config -->|No| Refuse
    Config -->|Yes| Login["Authorization code and PKCE"]
    Login --> Token["Verify ID token"]
    Token --> Binding["Active account and matching app role"]
    Binding --> Session["Create hashed server session"]
    Mock --> Authority["Application authority checks"]
    Session --> Authority
    Authority --> Allowed["Allow scoped action or deny"]
```

The Entra listener strips harness headers and does not honour mock logins.
The internal harness remains a separate, access-key-guarded synthetic listener;
it is not a fallback when Entra configuration or sign-in fails.

```mermaid
flowchart TD
    Request["Entra workspace request"] --> Early["Transport and early request guards"]
    Early -->|Accepted| Session["Resolve current session"]
    Session --> Audit{"Privacy audit enabled"}
    Audit -->|Yes| Begin["Cleanup and record attempt"]
    Audit -->|No| Handler["Dispatch workspace handler"]
    Begin --> Handler
    Handler --> Answer["Buffer response"]
    Answer --> Finish["Record status when auditing"]
    Finish --> Persist["Complete store operation"]
    Persist --> Release["Release response"]
```

This second diagram describes requests reaching the stored workspace path.
Sign-in routes and early refusals are outside the privacy audit. If recording
fails, the normal response is withheld; local business mutations are not
guaranteed to roll back with that failure.

## Technical architecture

| Component | Key files and responsibility |
|---|---|
| Authentication configuration | [`config.ts`](../../procurement-system/src/identity/config.ts) selects mock or Entra, validates tenant/client IDs and origins, and rejects unsafe credential combinations. |
| OIDC client | [`oidc.ts`](../../procurement-system/src/identity/oidc.ts) performs discovery, PKCE exchange, ID-token verification and encrypted sign-in transactions. |
| Accounts and sessions | [`accounts.ts`](../../procurement-system/src/identity/accounts.ts) manages generated principals, legacy migration, session hashes, privileged MFA checks and account and case-assignment administration. |
| Case authority | [`accounts.ts`](../../procurement-system/src/identity/accounts.ts) stores Entra case roles and case owners; [`access.ts`](../../procurement-system/src/officer-workspace/access.ts) handles synthetic action assignments and checks Entra supplier membership. |
| Access observation | [`access-audit.ts`](../../procurement-system/src/officer-workspace/access-audit.ts) exposes read-only organisation-scoped events, assignments and queue outcomes to fixed synthetic auditors. |
| Request boundary | [`server.ts`](../../procurement-system/src/officer-workspace/server.ts) separates listeners, applies the Entra route allowlist and current assignments, strips harness headers and connects auditing to buffered responses. [`runtime-guard.ts`](../../procurement-system/src/officer-workspace/runtime-guard.ts) enforces synthetic configuration and the deployment access key. |
| Privacy and activity retention | [`privacy-audit.ts`](../../procurement-system/src/identity/privacy-audit.ts) minimises access events and cleans up specific rows. [`effort.ts`](../../procurement-system/src/officer-workspace/effort.ts) separately expires observed activity. |

The tables share the workspace's SQLite view, initialized by
[`initialize.ts`](../../procurement-system/src/storage/initialize.ts):
`auth_principals`, `auth_accounts`, `auth_legacy_bindings`,
`auth_case_assignments`, `auth_case_owners`, `auth_sessions`, `auth_events`, `access_people`,
`access_case_resources`, `access_assignments`, `access_events`,
`queued_case_edits`, `privacy_access_events` and `observed_effort`.
These are not independent security or audit stores.

The server chooses local SQLite, an Azure SQL whole-workspace checkpoint, or
the optional SQL ledger adapter through `WORKSPACE_STORAGE`.
The [`WorkspaceStore`](../../procurement-system/src/storage/workspace.ts)
interface serializes local operations; the
[`HTTP storage boundary`](../../procurement-system/src/storage/http.ts)
buffers answers until store work completes. Ledger history, copy isolation
and record disposal belong to [Ledger and evidence](ledger-and-evidence.md).

Azure wiring is in
[`main.bicep`](../../procurement-system/infrastructure/main.bicep) and
[`region.bicep`](../../procurement-system/infrastructure/modules/region.bicep).
Entra mode injects the tenant, client, public origin and user-assigned runtime
managed identity configuration. Container Apps receives workspace traffic on
port 3000; the harness mapping on port 3100 has `external: false`.
Journey jobs target that internal harness in Entra mode. The synthetic access
key is referenced from Key Vault. Front Door reaches the workspace listener,
not the additional harness port; deployment qualification and networking
details belong to [Deployment and operations](deployment-and-operations.md).

[`entra-app-registration.mjs`](../../procurement-system/scripts/entra-app-registration.mjs)
plans or applies a single-tenant registration, stable app-role IDs, required
service-principal assignment and a federated runtime-identity credential.
It creates no client secret.
[`entra-provision-user.mjs`](../../procurement-system/scripts/entra-provision-user.mjs)
plans or creates a member account and assigns an app role; a newly created
account must change its temporary password at first sign-in. Operators must
not capture that password in CI, logs or this repository. Workspace account
provisioning and case assignments are separate steps.

The [Entra assumptions](../assumptions/entra-sign-in.md) identify unverified
MFA claims, consent, directory permissions, public routing and internal harness
reachability. Resource declarations do not prove these flows work live.

## Deep dives

### 1. A verified token is only the first gate

[`EntraOidc`](../../procurement-system/src/identity/oidc.ts) requests
`openid profile` through authorization code flow with an S256 PKCE challenge.
Its ten-minute transaction cookie contains state, nonce, verifier and a
sanitised return path, encrypted with AES-256-GCM using a per-process key.
A restart therefore aborts in-flight sign-ins.

The ID token must use RS256 and a discovered RSA signing key. Verification
checks signature, issuer, client audience, tenant, nonce and time claims with
five minutes of clock skew. The code consumes the ID token, not an access
token as a workspace credential. Deployed exchange uses a managed-identity
assertion; a client secret is allowed only outside private-deployment mode.

[`completeSignIn`](../../procurement-system/src/identity/accounts.ts) then
requires an active account binding, a principal still mapped to its recorded
role, and that app role in the token. Privileged administrators additionally
need `amr` containing `mfa` by default. `tenant-policy` delegates that check
to tenant policy; it does not verify Conditional Access itself.

The browser receives a random `Secure`, `HttpOnly`, `SameSite=Lax`,
`__Host-` session cookie; only its SHA-256 hash is stored. Defaults are eight
hours maximum lifetime and thirty minutes idle. Each request rechecks account
status, binding, session expiry/revocation and principal role.
Application disablement or revocation therefore affects the next request;
directory-side changes are not continuously polled.

The configured platform administrator may bootstrap, or recover its disabled
legacy binding, only while no recognized platform-administrator account is
registered. Account administration cannot disable, revoke or assign the
administrator's own account. It grants accounts and case roles, not case
approval authority.

### 2. Current assignments constrain actions, not just navigation

The partial [case-scoped Entra decision](../decisions/case-scoped-authorization.md)
provisions a non-fixture principal for each account and disables legacy fixture
bindings until explicit reprovisioning. Platform administrators assign case
roles; institution administrators may assign only within their organisation
and eligible cases or supplier memberships. Entra officer, staff, reviewer,
auditor and supplier routes that are implemented check current assignments.
Unsupported route families are denied rather than migrated. Disabling an
account revokes sessions but preserves unrevoked case assignments, which return
on re-enablement. These checks do not complete
[#203](https://github.com/JoranBergfeld/procurement-automation/issues/203)
or provide database isolation.

[`authorization`](../../procurement-system/src/officer-workspace/access.ts)
requires a known synthetic subject, an allowed organisation relationship, and an
active assignment for the exact case and action. Supplier membership extends that
relationship only for `view-case`, `view-timeline` and `submit-offer`.
An agent is also denied when the case's agents-off setting applies. Entra
supplier representatives instead need an active case role and membership;
one role currently permits all three actions.

Synthetic organisation administrators grant only within their own organisation.
Agents and supplier representatives are restricted to the three supplier
actions. Reviewer and award-approver assignments conflict within a case,
including pending assignments. Self-grants of approval, signing or award
approval remain pending until another authorised administrator, neither the
subject nor original grantor, approves them.

Queued edits are checked again on release against current authority and the
latest requirement version. Revoking `edit-case` marks queued edits
`denied-revoked`; regranting authority does not revive those entries.
Completed edits remain recorded. The read-only audit endpoints expose these
outcomes without granting mutation rights, but their fixed mock auditor
identities are impersonable, not independent assurance.

The synthetic model coexists with older hard-coded principals and route-specific
checks in [`server.ts`](../../procurement-system/src/officer-workspace/server.ts).
Workspace navigation belongs to
[Workspace and portals](workspace-and-portals.md); broader disclosure and
audit records belong to [Transparency and audit](transparency-and-audit.md).

### 3. Minimisation and deletion have deliberately narrow coverage

`DATA_HANDLING_MODE` defaults to `synthetic-only`; `real-data` and unknown
values refuse startup. Conflicting synthetic flags and `NODE_ENV=production`
are refused too. Private non-loopback binding additionally requires the
deployment mode, access key and release metadata. These checks do not inspect
input: an operator can still submit real information by mistake.

The optional Entra privacy audit requires `PRIVACY_AUDIT_ENABLED=true` and a
32-byte hexadecimal HMAC key. It stores time, known actor object ID/role,
a bounded method/route label, status and an HMAC of the pathname plus the
`case` query value. It excludes bodies, cookies, headers and other query
values. The fixed purpose is `security-access-audit`; that database constraint
does not enforce who reads it or prevent misuse. A digest is not anonymity,
and key rotation breaks correlation across keys.

Audit cleanup deletes events older than the configured period and expired
sessions in one savepoint. The unapproved default is 180 days, configurable
from 1 to 3,650. A global hold suspends both deletions. Cleanup runs at startup,
hourly and on audited requests; disabling the audit also stops this cleanup.
It does not expire account records, `auth_events` or `access_events`.

Observed-effort retention is different: it deletes live `observed_effort`
rows older than twelve calendar months at startup and hourly even when capture
is disabled. It does not delete self-reports or newer observations, implement
an objection workflow, or inherit the privacy audit's hold.
The [observed-effort assumptions](../assumptions/observed-effort-monitoring.md)
label the notice, public-task basis and purpose limits as unreviewed.
KPI interpretation belongs to
[Measurement and business case](measurement-and-business-case.md).

Neither cleanup removes ledger history, checkpoints, backups, exported evidence,
telemetry or provider copies. Early request guards, sign-in routes, the mock
harness and direct database access are outside the privacy audit; a failed
operation may leave an attempt without a status.
The [draft DPIA](../personal-data-handling-dpia.md),
[personal-data assumptions](../assumptions/personal-data-release.md) and
[AI Act assumptions](../assumptions/ai-act-classification.md) are not approvals
or legal classifications. The [workspace privacy notes](../../procurement-system/README.md)
describe these same limits; real-data readiness remains unestablished.
