# X-Road A2A transport assumptions

**Status:** Conditional planning assumptions for the local prototype. None is
an authority approval or evidence of live X-Road interoperability.

## Security Server boundary

**Assumption:** The chosen provider Security Server can forward the registered
REST request, accurately convey the authenticated client and service
identifiers, and connect to the adapter with an independently verifiable
client certificate. The adapter trusts those headers only from its pinned
peer.

**Evidence:** The local mTLS stand-in exercises the expected contract and
rejects an unpinned peer. It is not X-Road software and does not establish
real server behaviour.

**Impact if false:** The adapter's identity boundary and routing must be
redesigned; real requests must not be accepted. **Validation owner:** Unknown;
the X-Road service owner and operator are expected to participate.
**Trigger:** authorised registration and end-to-end testing in the X-Road test
environment.

## Hosting and availability

**Assumption:** An Estonia-hosted managed Security Server and approved
hardware signing service can privately reach the Azure adapter, and a
single-active registration with controlled standby switchover can meet the
eventual availability and recovery requirements.

**Evidence:** These are the delegated candidates in the
[decision](../decisions/xroad-a2a-profile.md), not observed connectivity,
provider acceptance, capacity or recovery results. Multiple registered
servers are not assumed to implement standby priority.

**Impact if false:** Choose another authorised topology or revise recovery
expectations and controls. **Validation owner:** Unknown. **Trigger:** provider
and authority design review, a connectivity test and a measured recovery
exercise.

## Failure and intermediary behaviour

**Assumption:** An authorised Security Server preserves the signed application
bytes and does not reinterpret a transport failure as a procurement outcome.
It may generate its own unsigned infrastructure error; that must never be
accepted as an application response.

**Evidence:** Local tests verify signatures on successful and rejected
application exchanges, including withheld acknowledgements. The adapter
closes without an HTTP payload when it cannot sign and persist an answer.
Every public SDK message method rejects an unsigned answer and records the
failed verification. This does not establish real Security Server behaviour.
The explicit unsigned fixture harness is isolated from product listeners and
is not evidence for this assumption.

**Impact if false:** Change the authorised transport mapping or intermediary
configuration; do not weaken SDK verification. A lost response may leave the
business outcome uncertain even if the action was committed.
**Validation owner:** Unknown. **Trigger:** the registered test exchange in
[#192](https://github.com/JoranBergfeld/procurement-automation/issues/192),
including intermediary errors and interrupted response delivery.

## Supplier and signing trust

**Assumption:** Each eligible supplier can reach its own authorised Security
Server and bind a supplier-agent application key to its registered member
and internal authority. The supplier enforces explicit human approval before
an offer submission.

**Evidence:** The local SDK uses an isolated mTLS client certificate and an
Ed25519 application key. This does not establish membership, representation,
qualified certificates, actual human approval or entitlement for any supplier;
see [supplier eligibility](supplier-xroad-eligibility.md).

**Impact if false:** Supplier onboarding or the signature/approval profile
must change; the gateway must not infer authority from a key alone.
**Validation owner:** Unknown. **Trigger:** supplier-specific onboarding and
security/legal review before real use.

## Evidence and records

**Assumption:** The prototype's original signed bytes, recorded verification
result and public key are useful inputs to a future procurement evidence
design. No assumption is made that they are complete, immutable, confidential,
qualified or legally sufficient.

**Evidence:** The local SQLite and SDK receipt stores persist those values,
but can be altered and expose payloads. Outbound provider self-verification
does not prove supplier receipt. Production record integrity is unresolved in
[#153](https://github.com/JoranBergfeld/procurement-automation/issues/153).

**Impact if false:** Change the record format, trust evidence or custody
before real procurement use. **Validation owner:** Unknown. **Trigger:**
records, security, privacy and qualified legal review of an authorised test
exchange.

## Sources

- [#144: signed A2A exchange](https://github.com/JoranBergfeld/procurement-automation/issues/144)
- [#51: Security Server arrangement](https://github.com/JoranBergfeld/procurement-automation/issues/51)
- [#192: owner and external prerequisites](https://github.com/JoranBergfeld/procurement-automation/issues/192)
- [X-Road service scope and registration](xroad-service.md)
- [Supplier X-Road eligibility](supplier-xroad-eligibility.md)
- [Procurement records and retention](records-and-retention.md)
