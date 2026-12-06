# Personal-data release gate

**Status:** Partial engineering decision under delegation for
[#154](https://github.com/JoranBergfeld/procurement-automation/issues/154),
pending owner ratification. It is not approval to process real data.

## Decision and context

The owner directed engineering to proceed using explicit assumptions rather
than wait for a legal or DPIA review. Record those assumptions and their
uncertainties in [personal-data release](../assumptions/personal-data-release.md);
do not manufacture an approval or describe an expected outcome as a legal
conclusion. This direction removes review as a blocker to **engineering work**,
not any legal obligation that may apply to actual processing.

Keep the supported data handling mode `synthetic-only`. The explicit
`DATA_HANDLING_MODE` setting defaults to `synthetic-only`; `real-data` and
unknown values refuse startup. `NODE_ENV=production` also refuses startup.
The refusal is based on missing **technical** prerequisites, including
case-scoped authorisation and per-record isolation and retention, not on a
claimed pending review. A configuration value or self-attested approval cannot
make the current store suitable for real use.

Implement independently testable, opt-in Entra access-event minimisation,
security-purpose labelling and limited retention cleanup for synthetic use.
Keep this audit off by default; enabling it is not a real-data switch. Its
scope, limitations and unverified 180-day default are recorded in the
[assumptions](../assumptions/personal-data-release.md) and
[draft assessment](../personal-data-handling-dpia.md).

## Consequences and limits

Existing local and synthetic private deployments remain synthetic-only. These
settings and Azure resource tags do not inspect actual input and cannot prevent
a person from submitting real data. Operators must use fictional data. The
guards cover the officer workspace server, not arbitrary tools, external
services or all possible ingress paths.

The audit does not cover early request guards, the harness or direct database
access. It shares the synthetic checkpoint store and has no independent reader
restriction or tamper protection. Cleanup does not cover procurement records,
ledger history, backups, replicas, telemetry or provider copies. Existing
controls do not establish real-data readiness, a lawful basis, an approved
retention schedule, rights handling, legal classification or permission to
onboard users.

Case-scoped Entra roles and fixture decoupling are assigned to
[#146](https://github.com/JoranBergfeld/procurement-automation/issues/146),
the optional ledger store to
[#153](https://github.com/JoranBergfeld/procurement-automation/issues/153),
per-record retention and isolation to
[#202](https://github.com/JoranBergfeld/procurement-automation/issues/202), and
model deployment/residency to
[#160](https://github.com/JoranBergfeld/procurement-automation/issues/160).
These issues remain separate and may add requirements.

## Open questions and sources

The accountable authority, full control set, data-subject processes, schedules,
provider terms, operational evidence and applicable obligations remain unknown.
Engineering may advance independently, but the technical gate remains closed
until its prerequisites are actually implemented and verified. See
[#154](https://github.com/JoranBergfeld/procurement-automation/issues/154),
[#163](https://github.com/JoranBergfeld/procurement-automation/issues/163),
and [the assumptions](../assumptions/personal-data-release.md).
