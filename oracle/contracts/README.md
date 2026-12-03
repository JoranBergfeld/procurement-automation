# Case creation and requirements approval contracts

**Status: Draft — awaiting human approval.** `CASE-001.json` and
`CASE-002.json` are separately authored expectations for issue #59. No human
approval is claimed or recorded here. A human maintainer must approve each
exact contract version through the protected approval process before either
contract is run or #59 is closed.

Both files are the same contract inputs for scripted and model-driven
synthetic-user journeys. Actors receive only their journey steps or persona
and goal; the oracle evaluates the results afterwards using separately scoped,
read-only audit-export evidence. The fixtures and identities are fictional.
There are no product adapters, live services, real procurement records,
identity providers or signing integrations in this deliverable.

The contracts trace to stories 3–5 in [issue #57](https://github.com/JoranBergfeld/procurement-automation/issues/57)
and the authority and evaluation decisions listed in each file. They use the
schema and custody constraints from [issue #58](https://github.com/JoranBergfeld/procurement-automation/issues/58).
These two scenarios do not constitute a qualification suite or satisfy the
five-distinct-case minimum for an applicable scenario group or serious risk.
