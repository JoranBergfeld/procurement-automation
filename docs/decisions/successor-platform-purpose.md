# Successor platform purpose and workflow order

**Status:** Decision made under delegation for [#141](https://github.com/JoranBergfeld/procurement-automation/issues/141), pending owner ratification or reversal. This is a scope and sequencing decision, not approval for real procurement, an integration design, a legal determination, or a national rollout decision.

## Context and decision

The owner stated on 2026-12-06 that the system is intended to supersede the current procurement system once users are onboarded, and that synthetic users and data are intentional while the system is built and its business case tested. The first iteration is a synthetic controlled implementation, not a production successor. Synthetic actors exercise the system and measurement pipeline; they cannot establish real user outcomes or legal compliance. Onboarding real users requires appropriate authority, security, legal and operational readiness; no date or approval is implied.

Restore the original problem statement as a **hypothesis**: requests for quotes, clarification rounds and evaluation can create manual work in below-threshold purchases and framework call-offs, while responding can cost suppliers, including SMEs. Do not restore the unsupported procedure counts, savings or claimed outcome figures removed in the [case-study rewrite](https://github.com/JoranBergfeld/procurement-automation/commit/36dba6e34cdc56a844bd01c154a290948e4363a1). The prevalence and impact require evidence.

The intended successor covers these distinct workflows in this implementation order:

1. **Published tenders**, including applicable simple and above-threshold procedures: continue the existing synthetic tender slice first so that the current journeys and safeguards have a coherent foundation. Publication and legal requirements remain to be established for real use.
2. **Below-simple-threshold purchases:** address the original request-for-quotes and clarification problem explicitly; do not assume publication-to-signature applies.
3. **Framework call-offs:** cover transactions against an established framework as a distinct workflow, not another published-procedure count.
4. **Dynamic purchasing system (DPS) call-offs:** follow the framework slice because a dynamic system also requires its own admission and transaction lifecycle; do not treat it as a framework or assume its requirements are identical.

This sequence is a planning priority, not a requirement to defer evidence gathering or to onboard users before every workflow is ready. Scope does not assert that a workflow is implemented, lawful in every configuration, or measured. Progression and onboarding depend on qualification and applicable approvals. The workbook currently models only two procedure groups and does not quantify the last three workflow classes.

## Reconciliation of prior records

| Record | Treatment and rationale |
|---|---|
| [#51](https://github.com/JoranBergfeld/procurement-automation/issues/51) | Partially amend the blanket exclusion: it remains accurate for the first synthetic iteration, but must not exclude X-Road test and eventual live supplier-agent exchange from the successor. The owner identified that exchange as vital in [#144](https://github.com/JoranBergfeld/procurement-automation/issues/144). Security Server hosting, membership, subsystem/service registration, certificates, signing and inbound routing remain undecided and require the responsible authorities' confirmation. #144 owns their design and implementation. This does not decide integration with the existing procurement register or any other existing system. |
| [#41](https://github.com/JoranBergfeld/procurement-automation/issues/41), [#36](https://github.com/JoranBergfeld/procurement-automation/issues/36), and [map #1](https://github.com/JoranBergfeld/procurement-automation/issues/1) | Qualify their blanket no-live-integration language in the same way: it describes the first synthetic map/iteration, not a permanent bar to the X-Road work in #144. Stub-only evidence remains exactly that; RIA test onboarding is not assumed to be complete. Other integrations and production access require their own decisions. |
| [#31](https://github.com/JoranBergfeld/procurement-automation/issues/31) | Confirm that public-register publication routing and the legal status of platform publication remain unresolved; successor intent alone does not grant official register status or establish an integration or replacement path. |
| [#13](https://github.com/JoranBergfeld/procurement-automation/issues/13) | Confirm the evidence strategy: use existing research for planning, separate workflow denominators and compare against a comparable post-reform no-agent case where feasible. Synthetic runs test the measurement pipeline, not the real-world counterfactual or agent-attributable effects. |
| [#14](https://github.com/JoranBergfeld/procurement-automation/issues/14) and [validation record](business-case-validation.md) | Confirm the first-iteration conclusion of further controlled work, pending owner ratification. The issue is closed for that iteration, but its empirical validation purpose remains unmet; representative real-user evidence, a comparator, cash-saving evidence and complete costs are absent. The successor purpose does not imply a positive business case or readiness. |

## Consequences and open questions

- The case study, business-case model and validation record share the successor purpose, distinct workflow scope and synthetic evidence limits. The workbook is not expanded or recalculated by this decision.
- [#144](https://github.com/JoranBergfeld/procurement-automation/issues/144) owns the protocol, X-Road service and security implementation, including its test-environment proof. This record neither selects A2A versus MCP nor approves a particular hosting or key arrangement.
- The responsible authorities and legal reviewers must determine the replacement, publication, records, identity, supplier access and onboarding requirements before real use. No authority or go-live date is assumed.
- The owner should ratify or change the workflow sequence and this partial amendment. The [sequencing assumptions](../assumptions/successor-platform-sequencing.md) remain conditional until tested.

## Sources

- Owner's purpose statement, quoted in [#141](https://github.com/JoranBergfeld/procurement-automation/issues/141).
- [Original case study before the rewrite](https://github.com/JoranBergfeld/procurement-automation/blob/868a4ed7a7d38c1f8931255e7a6bb6b11edf1e87/docs/case-study16.md); [first-iteration closure](first-iteration-closure.md).
- [Business-case model](../business-case-model.md); [#13](https://github.com/JoranBergfeld/procurement-automation/issues/13); [#14](https://github.com/JoranBergfeld/procurement-automation/issues/14); [#51](https://github.com/JoranBergfeld/procurement-automation/issues/51); [#144](https://github.com/JoranBergfeld/procurement-automation/issues/144).
