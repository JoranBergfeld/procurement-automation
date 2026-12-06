# X-Road hosting and signed A2A prototype

**Status:** Delegated design and synthetic local implementation for
[#144](https://github.com/JoranBergfeld/procurement-automation/issues/144);
pending owner ratification. The
[#51 partial amendment](https://github.com/JoranBergfeld/procurement-automation/issues/51#issuecomment-7456078456)
keeps the first iteration stub-only but does not permanently exclude successor
X-Road exchange. This record selects candidates, not an authorization to
register, deploy, connect to RIA, handle real procurement data, or claim legal
sufficiency.

## Decision

- Choose a synchronous signed A2A-inspired JSON-RPC subset over one
  registered X-Road REST service, with a public
  [wire profile](../../procurement-system/docs/a2a-xroad-profile.md). Do not
  add MCP, streaming or a non-X-Road live fallback. General A2A conformance
  remains unverified.
- Select an Estonia-hosted managed government Security Server and an
  appropriate provider-approved HSM or qualified signing device as the
  **primary candidate**, with a private connection to the Azure Container
  Apps adapter. Foreign hosting and Azure Cloud HSM remain alternatives only
  if the competent authority and trust provider accept them. Neither the
  service nor the connection is registered or provisioned by this decision.
- Plan for the responsible authority to register its X-Road member,
  subsystem and procurement REST service, and individually grant eligible
  suppliers access. Until those roles and registrations are confirmed,
  ownership and availability are unknown.
- Register only one active provider Security Server for the service initially;
  keep a controlled standby out of live service routing and switch registration
  under a tested, authorised runbook. Do not rely on an active/standby priority
  that X-Road does not guarantee when multiple servers are registered. Recovery
  objectives, state and replay-record continuity, propagation and switchover
  timing are unverified.
- Use mutually authenticated TLS and a pinned provider Security Server
  certificate at the adapter boundary. The **prototype** separately signs each
  application message with Ed25519 JWS and retains its verification evidence.
  Production identity binding, certificate lifecycle, key rotation, revocation,
  hardware custody and the legally required signature/e-seal profile must be
  agreed before live use; Ed25519 JWS alone is not a qualified signature or
  legal proof. If the required provider or device cannot support this profile,
  revise it rather than downgrade the controls.
- Keep the adapter off by default and local-only; all data and identities
  remain synthetic. The original unsigned gateway is restricted to an
  explicitly enabled synthetic harness and is not relabelled as X-Road.

## Product and fixture boundary (2026-12-06 follow-up)

**Status:** Decision made under delegated coordination for #144, pending owner
ratification. Product supplier exchanges require the existing signed
transport. Do not create supplier signatures on the server or silently fall
back to the unsigned REST gateway.

- Product listeners refuse supplier `/gateway/*`, `/rpc` and `/r1/*`
  traffic before application routing, including requests carrying mock
  credentials. They close the connection without an unsigned application
  response. The human-only message-log, client-route and case audit views remain
  available under their existing authorisation.
- The old fixture-only REST protocol and legacy SDK remain on a distinct
  `HARNESS_PORT` listener, or an explicitly constructed synthetic test
  harness. Synthetic-only data handling, mock identity mode, non-production
  startup and the private-deployment access key remain mandatory. A request
  header cannot enable this mode. Signed-transport requests sent to the wrong
  listener are refused, not interpreted as fixture requests.
- Every adapter application response, including RPC errors and a withheld
  acknowledgement, is signed and recorded before release. If transport
  validation, parsing, signing or persistence prevents that, close the
  connection and emit a sanitised operational event; do not send a plain HTTP
  error, automatic `100 Continue`, or success-shaped fallback.
- Migrating the synthetic campaign harness and legacy SDK to signing is a
  follow-up, not part of this change. Real Security Server membership,
  registration, key custody and the external-supplier run remain
  [owner/external actions in #192](https://github.com/JoranBergfeld/procurement-automation/issues/192).

The unsigned default REST route and error fallbacks bypassed the signing
boundary. Isolating fixtures preserves existing synthetic journeys without
claiming their messages are signed. A connection failure is not evidence of
acceptance or rejection: reconcile an uncertain business action before a
retry, using the existing action-id rules.

## Context and rationale

The owner identified supplier-agent A2A exchange over X-Road as vital. A
registered REST service is a plausible synchronous integration seam, while
transport authentication alone does not bind an individual agent's offer to
its application message. Application signing and current case grants are
therefore separate checks. The local adapter lets independent clients
exercise those checks without asserting that RIA or an authority has accepted
the integration.

Estonia-hosted managed infrastructure is a candidate because it avoids
assuming permission for foreign hosting or acceptance of a particular Azure
HSM. One live registration avoids treating fastest-response routing as
standby priority. These are trade-offs, not verified procurement, network,
cost, availability or compliance conclusions.

## Consequences and open questions

- Controlled switchover may create an outage. Confirm feasibility and
  recovery against the agreed service objectives before choosing an operating
  topology; the responsible operations owner and validation trigger are
  unknown.
- Confirm with the authority, RIA and service operator whether the proposed
  private connection, mTLS certificate pinning, headers and registration model
  are supported. Owner: Unknown. Trigger: approved X-Road test registration.
- Confirm supplier membership, representation, certificate authority and
  access separately for each supplier. Owner: Unknown. Trigger: supplier
  onboarding into the authorised test environment.
- Confirm which signature and e-seal standards, trust services, devices,
  signed evidence, retention and dispute procedures are legally sufficient.
  Owner: Unknown. Trigger: qualified legal/security review before real use.
- Application message logs contain readable payloads and are mutable
  synthetic SQLite/checkpoint evidence, not a ledger. The
  [system-of-record work](https://github.com/JoranBergfeld/procurement-automation/issues/153)
  owns production persistence and tamper evidence. Supplier-side approval,
  privacy and operational ownership also remain unqualified.
- Existing fixture decoupling and wider negotiation-law coverage belong to
  [#146](https://github.com/JoranBergfeld/procurement-automation/issues/146)
  and [#142](https://github.com/JoranBergfeld/procurement-automation/issues/142),
  respectively; this profile does not settle them.

## Sources

- [#144: protocol-based A2A over X-Road](https://github.com/JoranBergfeld/procurement-automation/issues/144)
- [#51: Security Server hosting, signing keys and inbound routing](https://github.com/JoranBergfeld/procurement-automation/issues/51)
- [#19: X-Road transport feasibility](https://github.com/JoranBergfeld/procurement-automation/issues/19)
- [#21: supplier eligibility](https://github.com/JoranBergfeld/procurement-automation/issues/21)
- [NIIS: balancing the load between Security Servers](https://niis.org/blog/2018/6/25/balancing-the-load)
