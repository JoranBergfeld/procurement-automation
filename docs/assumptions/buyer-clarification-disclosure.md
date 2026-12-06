# Buyer clarification disclosure

**Status:** Conditional assumptions for the partial synthetic #146
implementation, pending owner ratification. These are not verified facts,
legal approvals or compliance determinations.

## Evidence and assumptions

The [buyer clarification decision](../decisions/buyer-clarification-agent.md)
requires an assigned officer to record reviewed common text for a specific
question and published case version. The product checks that text, its current
policy and the current case assignment again at publication; an agent draft
also needs approval of its exact output hash. Tests exercise those boundaries
with synthetic identities and stand-in inference, not an independently
qualified production process.

The interim implementation assumes:

1. A case-assigned officer can identify, from authorized case sources, text
   that may be disclosed identically to all registered suppliers. The system
   does not verify the source, classify confidentiality or decide legal
   disclosure eligibility. If this is false, confidential information could
   be released; an appropriate clearance process must replace this assertion.
2. The same officer may record that review and approve the agent's exact
   draft. If independent review is required, the present separation of steps
   is insufficient and publication must remain blocked until the additional
   authority is implemented.
3. Current case assignments accurately identify authorized human officers
   and can be revoked. Synthetic assignments are seeded with other fixture
   data; an institution-scoped assignment administration flow is not yet
   implemented for this capability. If the assignment is stale or wrongly
   provisioned, the wrong person could review or publish a disclosure.
4. The case membership register is an appropriate recipient list. The system
   does not independently establish legal eligibility. An incomplete or
   incorrect register can omit or disclose to the wrong supplier.

## Validation

**Owner:** Unknown; the repository owner must identify the procurement,
privacy and authorization owners.

**Trigger:** Before non-synthetic use, before extending publication beyond
exact reviewed text, and when the disclosure or recipient policy changes.

## Sources

- [#146 product/fixture decoupling](https://github.com/JoranBergfeld/procurement-automation/issues/146)
- [Buyer clarification decision](../decisions/buyer-clarification-agent.md)
- [Negotiation policy assumptions](negotiation-policy.md)
