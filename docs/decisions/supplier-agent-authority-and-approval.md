# Reference supplier agent: authority and human approval

**Status:** Implementation decision for the synthetic system (#91); contract acceptance for AGENT-001/002 and qualification (#92) remain open and fail closed.

## Decision

- The reference supplier agent on Microsoft Agent Framework is optional. Suppliers may use any framework that calls the versioned gateway interface.
- Asking a clarification through `POST /gateway/v1/cases/<tender>/questions` reuses the tender-specific `view-case` grant; there is no separate grantable "ask" action. The question is attributed to the agent identity and its member organisation, and requires published case limits, like portal questions.
- Offer submission by an agent requires both:
  - a current `submit-offer` grant, rechecked by the gateway on every request;
  - explicit human approval of the exact submission arguments in the supplier's agent runtime (Agent Framework `approval_mode="always_require"`).
- Human approval is a supplier-side control only. It never replaces the gateway's signed-version, content, evidence, case-limit, deadline or grant checks.

## Context

User stories 19–22 of spec #57 require agent and member identity to be checked against current permissions, with no bypass of human approval or signing. Existing grantable agent actions are `view-case`, `view-timeline` and `submit-offer`.

## Consequences

- A supplier that grants only `view-case` lets its agent read the tender and ask questions, but not submit offers.
- A missing or rejected approval sends nothing. A revocation between proposal and approval is denied with 403, and nothing is recorded.
- The `signed_version` is set to the approved offer version. Signatures remain simulated, and no real e-seal or X-Road protocol is involved.

## Open questions

- Should asking questions become a separately grantable action? Owner: Unknown. Trigger: contract review of AGENT-001/002.
- Should the gateway expose a version's required evidence identifiers to the supplier's own agent? A live run showed that the model omitted them. Owner: Unknown. Trigger: #92 qualification.

## Sources

- [Spec #57](https://github.com/JoranBergfeld/procurement-automation/issues/57)
- [Connect a supplier agent #91](https://github.com/JoranBergfeld/procurement-automation/issues/91)
- `procurement-system/README.md`, section "Reference supplier agent on Microsoft Agent Framework"
