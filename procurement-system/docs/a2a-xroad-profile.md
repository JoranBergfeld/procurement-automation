# Signed A2A/X-Road prototype profile

**Status:** Synthetic local prototype, pending owner ratification. It is not a
production service, an X-Road test-environment registration, or a claim of A2A
conformance or legally sufficient non-repudiation. Use fictional data only.
The [decision](../../docs/decisions/xroad-a2a-profile.md) and
[assumptions](../../docs/assumptions/xroad-a2a-transport.md) describe the
unresolved gates.

This public profile specifies the implemented synchronous JSON-RPC messages,
agent card, task model, signatures and X-Road REST adaptation. It uses
A2A-inspired 1.0 names and structures, but is a project-specific subset and
binding: streaming, push notifications, arbitrary parts, task continuation,
MCP and the rest of A2A are not implemented. Interoperability with a general
A2A client or a real Security Server has not been demonstrated.

## Trust and routing

The supplier client sends `POST /r1/<instance>/<class>/<member>/<subsystem>/<service>/rpc`
to its Security Server over HTTPS with mutual TLS. It sends exactly one
`X-Road-Client`, `A2A-Version: 1.0`, and `Content-Type: application/jose`.
The recipient service identifier has five slash-separated components; the
client identifier has three or four. Each component is 1–128 ASCII letters,
digits, `.`, `_` or `-`.

The provider-side Security Server forwards a `POST /rpc` with the authenticated
`X-Road-Client` and `X-Road-Service` identifiers, the version and the signed
body. The adapter trusts these headers **only** on an mTLS connection from a
CA-validated Security Server whose certificate SHA-256 fingerprint is pinned.
It maps the verified application signing key to one configured client,
supplier agent and organisation, then rechecks the existing case grant and
supplier membership for each operation. The SDK validates the Security
Server's TLS certificate and hostname and never follows redirects.

The local stand-in exercises this boundary but is not X-Road software: it does
not implement member registration, service access control, Security Server
message logs, timestamps or X-Road's inter-server protocol. The actual
forwarded headers, identity and mTLS arrangement still require validation
with the registered service and the competent X-Road operator.

## Signed envelope

Every application request and response is a compact JWS using an Ed25519 key.
Its protected header has exactly `alg: "EdDSA"`,
`typ: "application/vnd.procurement-a2a+jws"` and a configured `kid`. There
are no detached payloads or unprotected headers. The payload is a UTF-8 JSON
object. Base64url segments are unpadded and canonical.

Request claims:

| Claim | Meaning |
|---|---|
| `iss` | Exact X-Road client identifier, also matching the authenticated header and key mapping |
| `sub` | Configured supplier-agent identity |
| `aud` | Exact five-component provider service identifier |
| `jti` | Unique lowercase UUIDv4; the JSON-RPC `id` and `messageId` use this same value |
| `iat`, `exp` | Integer Unix seconds; lifetime at most 300 seconds, with 30 seconds' clock tolerance |
| `a2aVersion` | `"1.0"` |
| `rpc` | One JSON-RPC request described below |

After signature and identity verification, the receiver permanently records
`(client, agent, jti)` and rejects a repeat, even if the operation was denied.
The nonce is not consumed for an invalid signature or identity. A supplier
may retry an uncertain business action with a **new** message ID and the
same `actionId`; the existing offer-action idempotency rules determine its
outcome. The provider does not accept a replay of the original JWS.

Response claims use `iss` equal to the service identifier,
`sub: "procurement-buyer-agent"`, `aud` equal to the requesting client, a new
UUIDv4 `jti`, the same time and version rules, `httpStatus` equal to the
actual HTTP status, and `requestSha256` equal to the lowercase SHA-256 of the
exact UTF-8 compact request. `rpc` contains the response. The SDK verifies
the configured provider key, claim bindings, request hash, status and
response freshness before returning anything, and records received response
IDs to reject replays across client instances using the same receipt database.

The adapter never emits an unsigned application response. An untrusted peer,
invalid transport request, oversized or undecodable body, HTTP parser error,
unsupported HTTP expectation, signer failure or storage failure closes the
connection without an HTTP payload. Sanitised operational events record
these refusals. This is a transport failure, not a signed acceptance or
rejection; a business action may already have committed before response
finalisation failed.

A real Security Server or other intermediary may generate an unsigned
infrastructure error outside the adapter's control. The SDK rejects it and
records failed verification; it never falls back to the fixture protocol.
A verified signed HTTP error is raised as `XRoadGatewayError` with its status
and RPC response.

## Product and synthetic harness isolation

The workspace product listener does not expose the unsigned supplier REST
protocol. Supplier requests to `/gateway/*`, `/rpc` or `/r1/*` are
transport-refused there; use the configured signed adapter. Human-only
message-log, client-route and case audit views retain their existing access checks.
Requests marked as signed A2A/X-Road traffic are also refused on a wrong
workspace or harness listener.

`HARNESS_PORT` explicitly enables a distinct synthetic fixture listener,
including in local mock mode. It must differ from `PORT` and the adapter
port. The harness is restricted to synthetic-only data and mock identities,
refuses production startup, and requires the existing access key in private
deployment mode. Only this harness retains the unsigned REST protocol for
the legacy SDK and campaign. Migrating those fixture exchanges to signing is
a follow-up; they are not signed product or X-Road exchanges.

## JSON-RPC operations

Every request has exactly `jsonrpc: "2.0"`, `id`, `method` and `params`.
`GetExtendedAgentCard` takes `{}`; `GetTask` takes `{"id":"<task UUID>"}`.
`GetTask` is available only to the same configured client and agent while the
underlying case grant and supplier membership remain current.

`SendMessage` takes exactly this structure, with no task/context continuation:

```json
{
  "jsonrpc": "2.0",
  "id": "<UUIDv4>",
  "method": "SendMessage",
  "params": {
    "message": {
      "messageId": "<same UUIDv4>",
      "role": "ROLE_USER",
      "parts": [{
        "mediaType": "application/json",
        "data": {
          "operation": "clarification.ask",
          "caseId": "SYN-LIMIT-001",
          "arguments": {"text": "What is the delivery window?"}
        }
      }]
    }
  }
}
```

| Operation | Arguments | Required current grant |
|---|---|---|
| `clarification.ask` | `text`: nonblank, at most 2,000 characters | `view-case` |
| `clarification.list` | `{}` | `view-case` |
| `negotiation.list` | `{}` | `view-case` |
| `offer.submit` | `actionId`, `offerVersion`, positive integer `amountEur`, nonempty unique `evidenceIds`, `confidentialContent` | `submit-offer` |

Case IDs, action IDs, versions and evidence IDs use the restricted ASCII
forms enforced by the implementation. A signed offer binds the exact
arguments, including its version and evidence. Existing published limits,
offer-content matching, evidence, deadlines and confirmation rules remain
authoritative. The profile does not make an agent's offer approval automatic:
the supplier's agent runtime must obtain the existing explicit human approval
of the exact submission before calling the low-level SDK. That approval is
not verified by the gateway and remains an open real-use assurance gate.

A successful `SendMessage` returns `result.task`, whose `id` is the request
UUID, with `TASK_STATE_COMPLETED` or `TASK_STATE_REJECTED` and one JSON
artifact containing the existing operation outcome. A signed 503
`TASK_STATE_INPUT_REQUIRED` artifact with `acknowledgement-withheld` means an
offer's recorded outcome was not confirmed on the secondary before release;
it is not an acknowledgement or a promise of acceptance. `GetTask` returns
the recorded task snapshot, not an automatically updated workflow. Buyer
negotiation positions retain the existing review and policy checks; the
supplier reads them and may submit an eligible revised offer. No autonomous
acceptance, award or new negotiation policy is introduced.

Invalid signatures and identities return signed 401 errors; a repeated
message returns signed 409; a missing grant returns signed 403. Malformed or
unsupported RPC requests return signed 400. An inaccessible task returns
signed 404 without disclosing whether it exists.

## Configuration and SDK

The optional adapter is off by default. `XROAD_ADAPTER_CONFIG` names an
absolute JSON configuration file and `XROAD_ADAPTER_PORT` selects a distinct
local port. Startup rejects the adapter in private-deployment mode: neither
this prototype nor its stand-in is a real RIA connection. All keys and
certificates must be created outside the repository. Example structure
(replace every bracketed value with an absolute local path or test value):

```json
{
  "serviceId": "EE/GOV/123/authority/procurement",
  "interfaceUrl": "https://localhost/r1/EE/GOV/123/authority/procurement/rpc",
  "tls": {
    "keyFile": "<adapter TLS private key>",
    "certFile": "<adapter TLS certificate>",
    "clientCaFile": "<provider Security Server client CA>",
    "providerFingerprintSha256": "<64 hex digits>"
  },
  "signing": {"keyId": "buyer-key", "privateKeyFile": "<buyer Ed25519 private key>"},
  "clients": [{
    "keyId": "supplier-key",
    "clientId": "EE/COM/100/agents",
    "agentId": "agent-amber-pine-01",
    "organisation": "org-amber-pine",
    "publicKeyFile": "<supplier Ed25519 public key>"
  }],
  "syntheticConfirmation": true
}
```

`syntheticConfirmation: true` is allowed only with local synthetic SQLite,
not the checkpoint store or production mode, and is labelled
`positive-simulated`; it is not a secondary receipt. With a checkpoint store,
the existing commit-specific geo-secondary fence governs acknowledgement.

Install the SDK's `xroad` extra in an isolated Python environment and import
`XRoadSupplierClient` from `procurement_supplier_sdk.xroad`; the original
localhost-only `SupplierClient` remains unchanged. Construct it with the
Security Server HTTPS origin, service/client/agent IDs, signing-key ID and
private-key file, pinned provider public-key ID and file, TLS CA and client
certificate/key files, and a persistent `receipt_db` path. Its methods are
`agent_card`, `ask_question`, `read_clarifications`, `read_negotiation`,
`submit_offer`, `send_message` and `get_task`.

The SDK records each signed request, received response and verification
result in its SQLite receipt database. The provider records signed messages,
the verification result and public key at verification in
`a2a_signed_messages`; scoped synthetic auditors can read case-associated
messages at `/audit/a2a/<case>`. A provider's `self-verified` response means
only that its own signature was checked, **not** that the supplier received or
verified it. These databases contain readable signed payloads, are mutable and
are not encrypted or independently tamper-evident. They are synthetic
evidence, not SQL Ledger, qualified signatures or legally established
non-repudiation. Protect receipt files and never commit keys or real records.

## Local verification and outstanding gates

`node --test tests\end-to-end\a2a-xroad.test.mjs` generates temporary test
certificates with OpenSSL and exercises the local stand-in. Set
`XROAD_TEST_PYTHON` to an isolated Python executable with the SDK's `xroad`
extra installed to include the real Python SDK interoperability tests.

Before any real or X-Road test-environment use, the responsible parties must
confirm authority and supplier eligibility, register member/subsystem/service
and access rights, obtain appropriate certificates and keys, validate actual
Security Server routing and the full signed exchange, and approve security,
privacy, records, qualified-signature and legal requirements. Production
storage and evidence integrity are separately blocked by
[#153](https://github.com/JoranBergfeld/procurement-automation/issues/153).
This prototype does not satisfy those external gates.
