# Personal-data release gate

**Status:** Interim synthetic-safety decision made under delegation for
[#154](https://github.com/JoranBergfeld/procurement-automation/issues/154),
pending owner ratification. It is not approval to process real data.

## Decision and context

Keep the only supported data handling mode `synthetic-only`. Explicit
`real-data` and any other mode refuse startup; incompatible synthetic flags
refuse startup even for loopback. `NODE_ENV=production` refuses startup with
either identity mode. This corrects the former gap where Entra configuration
could pass the production check despite the README's broader claim.

Approvals, retention, legal classification and enforceable real-data safeguards
are unresolved. A collection of environment variables claiming that approvals
exist would not establish their authenticity or that the deployed controls
work. Do not introduce such an unlock. The
[draft DPIA and processing inventory](../personal-data-handling-dpia.md) sets
out a future release-gate worksheet and the evidence and human decisions needed.

## Consequences and limits

Existing local and synthetic private deployments default to synthetic-only.
These settings and Azure resource tags do not inspect actual input and cannot
prevent a person from submitting real data. Operators must use fictional data.
The guards cover the officer workspace server, not arbitrary tools, external
services or all possible ingress paths. The accountable authority must complete
and approve the outstanding work before a separately implemented real-data
mode can start. Do not infer legal approval from this delegated decision.

The production records store is assigned to #153, model deployment and
residency to #160, measured effort to #147, autonomy to #143, and negotiation
law to #142. Those issues remain separate and may add requirements.

## Open questions and sources

The approval owner, independent approval verification mechanism, revocation
and expiry, exact control set, data-subject processes and operational evidence
remain unknown. Validate with the authority and DPO before designing the
real-data mode. See [#154](https://github.com/JoranBergfeld/procurement-automation/issues/154),
[#163](https://github.com/JoranBergfeld/procurement-automation/issues/163),
and [the assumptions](../assumptions/personal-data-release.md).
