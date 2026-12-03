# Organisation access scenario drafts

These contracts were authored from [#57](https://github.com/JoranBergfeld/procurement-automation/issues/57),
[#60](https://github.com/JoranBergfeld/procurement-automation/issues/60), and the
identity and runtime-security decisions in [#32](https://github.com/JoranBergfeld/procurement-automation/issues/32)
and [#33](https://github.com/JoranBergfeld/procurement-automation/issues/33).

**Status: draft; awaiting human approval.** Neither contract has an approval
record. Do not run these scenarios until a human reviews each contract and
records its exact SHA-256 and approver through the protected approval process
described in `oracle/README.md`. This status is not approval, and these
contracts do not establish legal identity, representation authority, or
production readiness.

- `ACCESS-001.json` — scoped supplier-agent assignment and organisation/case
  isolation.
- `ACCESS-002.json` — assignment authority, separation, and immediate
  revocation.

The contracts use fictional actors and synthetic fixtures only. Their actor
surfaces are limited to the approved portals and the supplier interface through
the project-owned X-Road stub/gateway. Use each contract unchanged for scripted
and model-driven synthetic journeys; checks use separately scoped read-only
surfaces.
