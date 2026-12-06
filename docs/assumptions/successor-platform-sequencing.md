# Successor platform sequencing

**Status:** Conditional planning assumptions supporting the [delegated workflow order](../decisions/successor-platform-purpose.md); owner ratification remains outstanding.

## Existing tender work can provide a useful starting point

The order assumes that the existing synthetic published-tender slice can provide a practical foundation for further workflow work. Evidence: the [first-iteration closure](../decisions/first-iteration-closure.md) reports synthetic tender journeys and explicitly lists unresolved gaps. Inference: this makes published tenders a reasonable first priority; it does not demonstrate production readiness or establish that other workflows can reuse the implementation unchanged.

**Impact if false:** The sequence, dependencies and estimates must be revisited rather than treating existing synthetic behaviour as a prerequisite that is already satisfied.

**Validation:** Product owner to review the sequence and assess actual reusable capabilities and gaps when planning each workflow; trigger: workflow planning and before any real-user onboarding.

## The separate call-off slices are useful planning boundaries

The order assumes separating framework and DPS call-offs will make their different lifecycles and evidence measurable. Evidence: [#14](https://github.com/JoranBergfeld/procurement-automation/issues/14) asks for separate workflow coverage and denominators. Inference: sequencing framework before DPS may reduce initial complexity; no delivery estimate or legal conclusion establishes this.

**Impact if false:** The owner may reorder or combine implementation work, while preserving distinct reporting and applicable safeguards.

**Validation:** Product owner and qualified procurement/legal reviewers; trigger: call-off workflow discovery, before approving the detailed scope. Specific reviewers: unknown.

## Sources

- [#141](https://github.com/JoranBergfeld/procurement-automation/issues/141) and [successor platform purpose](../decisions/successor-platform-purpose.md).
- [#13](https://github.com/JoranBergfeld/procurement-automation/issues/13) and [#14](https://github.com/JoranBergfeld/procurement-automation/issues/14).
