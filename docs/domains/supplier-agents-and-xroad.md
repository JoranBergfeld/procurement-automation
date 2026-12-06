# Supplier agents and X-Road exchange

**Status:** synthetic mode only; [real mode](../../README.md#operating-modes) is under construction and refused at startup. An optional Python reference agent and isolated unsigned harness are implemented; a signed A2A-inspired adapter is local-only, never connected to RIA X-Road.

## Why this domain

A supplier agent must act for one supplier under current, tender-specific
authority, not merely possess a working API credential. This domain joins
supplier software, the supplier's human approval, transport identity, and the
buyer's existing procurement controls without making them interchangeable.

[Spec #57](https://github.com/JoranBergfeld/procurement-automation/issues/57),
stories 18-24, calls for revocable assignments, a documented versioned
interface, an optional Python SDK, synchronous stub exchange, and supplier
isolation. Choosing Microsoft Agent Framework for the reference agent does
not require suppliers to adopt it.

The [glossary](../../GLOSSARY.md) distinguishes a **Supplier agent** from a
**Supplier representative**, and an **X-Road member** from an external end
user whose access a member mediates. An application signing key, mock member
token, or approval prompt is not evidence that a real supplier has joined
X-Road or has legally sufficient representation authority.

Human browser interaction belongs to [Workspace and portals](workspace-and-portals.md).
Procurement rules belong to [Limits, negotiation and escalation](limits-negotiation-escalation.md);
the transport must preserve those checks, not replace them.
The [human-portal research](../research/x-road-human-portal-requirements.md)
found no universal statutory browser-to-government X-Road requirement in
the sources it examined. That is bounded research, not legal approval for
this procurement channel.

## What this domain really is

There are two implemented paths, not one fully integrated supplier runtime:

| Path | Implemented boundary | Important limitation |
|---|---|---|
| Legacy synthetic harness | `SupplierClient` calls versioned `/gateway/v1/...` routes with mock agent and member tokens | Unsigned HTTP on an explicitly enabled harness; the Python client accepts only a loopback origin |
| Signed local prototype | `XRoadSupplierClient` sends Ed25519 JWS over mTLS through a Security Server stand-in to `/rpc` | A project-specific A2A subset, not real X-Road software, registration, or demonstrated general A2A conformance |

The reference Agent Framework agent and campaign bridge still use the legacy
client. They have **not** been migrated to `XRoadSupplierClient`.
Product listeners refuse supplier gateway traffic before application routing;
the unsigned interface survives only on the synthetic harness. This
[signed product-boundary decision](../decisions/xroad-a2a-profile.md)
is delegated and pending owner ratification.

The signed subset offers `GetExtendedAgentCard`, `SendMessage`, and `GetTask`.
Messages can ask/read clarifications, read approved negotiation positions,
and submit an offer. It does not provide the legacy client's full tender,
record, offer-reading, and withdrawal API. Neither streaming, push
notifications, task continuation, MCP, autonomous award, nor an unsigned
fallback is implemented. The exact contract is the
[wire profile](../../procurement-system/docs/a2a-xroad-profile.md).

An offer's **Submitted offer version** and **Current offer** retain their
business meaning from [Offers, review and award](offers-review-award.md).
Transport receipt does not by itself establish acceptance, and a
**Supplier-agent intervention** is not ordinary planned human approval.
Campaign comparison and qualification belong to
[Scenario oracle and campaigns](scenario-oracle-and-campaigns.md).

## Flow

The reference agent's existing synthetic journey uses the harness. A supplier
administrator grants authority; a supplier representative approves exact
submission arguments; the gateway checks authority again when the action arrives.

```mermaid
flowchart TD
    Admin["Supplier administrator"] --> Grant["Tender-specific assignment"]
    Agent["Reference supplier agent"] --> Read["Read through legacy Python SDK"]
    Read --> Harness["Explicit synthetic harness"]
    Harness --> Check["Check agent and mock member authority"]
    Grant --> Check
    Agent --> Proposal["Propose exact offer arguments"]
    Proposal --> Human{"Supplier representative approves"}
    Human -->|No| Unsent["Nothing sent"]
    Human -->|Yes| Submit["SDK submission through harness"]
    Submit --> Recheck["Recheck current grant and offer rules"]
    Grant --> Recheck
    Recheck --> Outcome["Recorded offer outcome"]
    Outcome --> Views["Scoped read-only observations"]
```

The following is the **local signed prototype**. The Security Server is a
test stand-in, not a connection to RIA; supplier-side approval is a caller
responsibility rather than something the low-level signed SDK enforces.

```mermaid
sequenceDiagram
    participant SDK as Signed Python SDK
    participant SS as Local Security Server stand-in
    participant Adapter as Signed adapter
    participant Store as Workspace store
    SDK->>SS: Signed request over mTLS
    SS->>Adapter: Forward to rpc with client and service headers
    Adapter->>Adapter: Pin TLS peer and verify signature claims
    Adapter->>Store: Record verification and consume message ID
    Adapter->>Store: Recheck grant and execute supported operation
    Store-->>Adapter: Outcome after applicable confirmation gate
    Adapter->>Store: Sign and persist final response
    Adapter-->>SS: Signed outcome or signed RPC error
    SS-->>SDK: Signed response
    SDK->>SDK: Verify provider key and request binding
    SDK->>SDK: Persist verification and response replay ID
```

If the adapter cannot validate transport, decode the request, sign, or persist
the answer, it closes the connection without an HTTP payload. That failure
does not prove whether a business action committed.

## Technical architecture

| Component | Code and responsibility |
|---|---|
| Legacy Python client | [`procurement_supplier_sdk/__init__.py`](../../procurement-system/supplier-sdk/procurement_supplier_sdk/__init__.py): local HTTP, `v1` routes, mock credentials, reads, questions, submission and withdrawal |
| Reference supplier agent | [`agent.py`](../../procurement-system/supplier-sdk/procurement_supplier_sdk/agent.py): tender-bound tools, untrusted-content wrapping, exact-argument submission approval |
| Signed Python client | [`xroad.py`](../../procurement-system/supplier-sdk/procurement_supplier_sdk/xroad.py): HTTPS/mTLS, request JWS, provider verification, persistent SQLite receipts |
| Signed adapter | [`a2a-xroad.ts`](../../procurement-system/src/officer-workspace/a2a-xroad.ts): configuration, pinned provider peer, RPC validation, current authority, task snapshots, signed audit |
| Signature primitives | [`xroad-signatures.ts`](../../procurement-system/src/officer-workspace/xroad-signatures.ts): restricted compact JWS, Ed25519, SHA-256 and freshness checks |
| Listener boundary | [`server.ts`](../../procurement-system/src/officer-workspace/server.ts) and [`runtime-guard.ts`](../../procurement-system/src/officer-workspace/runtime-guard.ts): product/harness separation, local adapter startup, real-data and real-RIA refusal |
| Current authority | [`access.ts`](../../procurement-system/src/officer-workspace/access.ts): supplier identities, organisation membership, active/revoked case assignments and agents-off checks |
| Campaign bridge | [`supplier_agent_actor`](../../procurement-system/supplier_agent_actor/__init__.py) and [`sdk-actor.ts`](../../procurement-system/src/campaign/sdk-actor.ts): Python subprocess, scripted SDK calls and model-driven approval continuation |
| Observation surfaces | [`gateway-clients.ts`](../../procurement-system/src/officer-workspace/gateway-clients.ts), [`gateway-log.ts`](../../procurement-system/src/officer-workspace/gateway-log.ts), [`supplier-observations.ts`](../../procurement-system/src/officer-workspace/supplier-observations.ts): declared routes, final answers, read decisions and offer history |

The adapter uses the shared `WorkspaceStore` through
[`serveStoredRequest`](../../procurement-system/src/storage/http.ts), not a
separate procurement database. Its SQLite tables are `a2a_signed_messages`,
`a2a_received_ids`, and `a2a_tasks`. Existing access and offer membership
tables determine permissions. The signed SDK separately creates
`a2a_sdk_exchanges` and `a2a_sdk_received_ids` in a caller-supplied persistent
SQLite file; an in-memory receipt database is refused.

Harness observations use `gateway_client_calls`, `gateway_exchanges`,
`gateway_read_decisions`, and `offer_events`. These are application records,
not Security Server archives. Signed payloads and verification keys remain
readable in the prototype stores; a JWS is not encryption, and these records
are not independently tamper-evident or qualified legal evidence.
[Ledger and evidence](ledger-and-evidence.md) owns the wider persistence
boundary; [Identity, access and privacy](identity-access-privacy.md) owns
real identity and personal-data readiness.

`XROAD_ADAPTER_CONFIG` enables the otherwise-off adapter and names an
absolute configuration file referencing external key/certificate files.
`XROAD_ADAPTER_PORT`, `PORT`, and `HARNESS_PORT` must use distinct nonzero
ports when explicitly allocated. The adapter rejects private-deployment
startup; the harness requires mock authentication, synthetic-only mode,
non-production startup, and the access key in private deployments.

There is no provisioned live Security Server or hardware signing resource
for this domain. An Estonia-hosted managed government Security Server,
approved HSM or qualified signing device, private Azure Container Apps
connection, and single-active registration with controlled standby are
**planned candidates**, pending owner ratification in the
[hosting decision](../decisions/xroad-a2a-profile.md).
The [ACA connectivity research](../research/aca-eu-residency-xroad.md)
supports possible building blocks, not observed X-Road connectivity or
blanket EU residency. Deployment qualification belongs to
[Deployment and operations](deployment-and-operations.md).

## Deep dives

### 1. Supplier authority and exact human approval

[`supplier_tools`](../../procurement-system/supplier-sdk/procurement_supplier_sdk/agent.py)
closes over one tender ID. The model does not select a tender argument.
`view-case` exposes tender, clarification and offer reads plus question
submission; `submit-offer` exposes the separately approved offer tool.
Only those two action names are supported by this reference agent, even
though the wider access system also has `view-timeline`.

`submit_offer` uses Agent Framework `approval_mode="always_require"`.
After approval it passes `signed_version=offer_version` to the legacy
gateway: this is a **simulated** signature marker, not cryptographic signing.
The gateway still checks current authority, exact content/evidence,
published limits and deadlines. A grant revoked between proposal and
approval is denied. Returned content is JSON-encoded with angle brackets
escaped inside an untrusted-data wrapper; this limits delimiter injection,
not a claim of complete prompt-injection protection.

The [reference-agent decision](../decisions/supplier-agent-authority-and-approval.md)
records synthetic implementation with contract acceptance and qualification
open. The newer signed boundary does not automatically migrate that agent:
the signed adapter instead maps a verified key to client, agent and
organisation, then checks case grants and offer supplier membership.
The low-level signed SDK has no human-approval API; callers must supply
that control, an [unvalidated transport assumption](../assumptions/xroad-a2a-transport.md).

[`test_reference_agent.py`](../../procurement-system/tests/supplier_agent/test_reference_agent.py)
covers unsent/rejected approval, approved submission, revocation and
tender binding using the real local harness and a scripted model.
These tests are not real supplier authority or agent qualification.
Supplier onboarding remains conditional under
[supplier eligibility](../assumptions/supplier-xroad-eligibility.md):
[foreign-member research](../research/foreign-supplier-x-road-membership.md)
does not establish any specific supplier's membership or service entitlement.

### 2. Signed messages, task snapshots and uncertain outcomes

The adapter trusts forwarded client/service headers only from a
CA-validated mTLS peer whose certificate fingerprint matches configuration.
It then verifies a compact Ed25519 JWS with the restricted `alg`, `typ`,
and `kid` header. Claims bind issuer to the authenticated/configured
X-Road client, subject to the configured agent, audience to the service,
and profile version to `1.0`. UUIDv4 message IDs have a maximum 300-second
claim lifetime and 30-second clock tolerance.

After valid signature and identity verification, the adapter consumes
`(client, agent, message ID)` even when the operation is denied. Reusing
that signed message returns signed 409; invalid signatures/identity return
signed 401. `GetTask` is scoped to the original client and agent and rechecks
current case authority, returning 404 if inaccessible. Stored tasks are
snapshots, not live workflows that automatically advance.

Every released application response binds the exact request's SHA-256 and
actual HTTP status. The adapter self-verifies its signature and persists
the signed bytes before release. The SDK verifies that response, freshness,
RPC correlation and a persistent response replay ID. Provider
`self-verified` evidence does not prove supplier receipt.

An offer acknowledgement can be withheld behind the existing
commit-specific secondary-confirmation gate. The signed 503 task then uses
`TASK_STATE_INPUT_REQUIRED` with `acknowledgement-withheld`, not acceptance.
Local `positive-simulated` confirmation is allowed only with local SQLite
outside production, not durable SQL mode. When delivery fails, reconcile
the uncertain action before retrying; a new message ID with the same
business `actionId` invokes offer idempotency rather than message replay.

[`a2a-xroad.test.mjs`](../../procurement-system/tests/end-to-end/a2a-xroad.test.mjs)
exercises local mTLS, signed errors, replay, revocation, listener isolation,
and withheld confirmation;
[`test_xroad_sdk.py`](../../procurement-system/tests/supplier_agent/test_xroad_sdk.py)
adds optional Python interoperability and unsigned-response rejection.
They exercise a stand-in, not RIA interoperability. Real registration,
forwarding, signature custody and evidence adequacy remain conditional in
[transport assumptions](../assumptions/xroad-a2a-transport.md) and
[service registration assumptions](../assumptions/xroad-service.md).

### 3. Observe what was sent, not what an agent says happened

The Python actor speaks newline-delimited JSON over stdin/stdout, retaining
one event loop for a model-driven session. The TypeScript bridge retains
one process per supplier identity/organisation during a tender run.
Scripted proposals create pending submissions; model-driven proposals stop
at framework approval requests. The supplier representative's later
decision resumes delivery. Missing Python/framework/model capability
produces an incomplete stage instead of substituting another client.

[`supplier-side.ts`](../../procurement-system/src/campaign/scenarios/supplier-side.ts)
defines AGENT, SUBMIT, REV and MATCH journeys. AGENT-001 is restricted to
`ci-local` because its SDK accepts only loopback. Member mismatch and direct
path probes are routing conditions imposed by the campaign, not general
bypass tools offered to every agent.

`gateway-clients.ts` records SDK name/version headers as **self-declared**;
it cannot prove which library sent a request. `gateway-log.ts` records the
final answer about to be released, including withheld offer outcomes, and
truncates recorded response text to 20,000 characters. Separate read-only
identities read these logs; they are not independent custody.

`supplier-observations.ts` writes offer-history events with SQLite triggers
in the same transactions as offer changes, plus explicit replay events.
Its five GET surfaces expose gateway read decisions, access audit, case
offer history, the officer offer register and a representative's own offer
history. The register withholds content, prices, evidence and signer details.
The signed adapter has its own case-scoped `/audit/a2a/<case>` message view.

This is attributable synthetic observation, not certified monitoring of
supplier implementations. The
[observation decision](../decisions/supplier-side-campaign-observations.md)
leaves contract acceptance open, and the
[observation assumptions](../assumptions/supplier-side-campaign-observations.md)
leave real-procedure pre-opening disclosure and log-content acceptability
unvalidated. Broader disclosure policy belongs to
[Transparency and audit](transparency-and-audit.md).
