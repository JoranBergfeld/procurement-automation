# Procurement automation

A controlled, first-iteration implementation of agent-to-agent public
procurement for Estonian public buyers and suppliers, specified in
[#57](https://github.com/JoranBergfeld/procurement-automation/issues/57).

## Operating modes

The system targets two modes:

- **Synthetic mode**, for campaigns and testing with fictional data. This is
  the only mode that runs today.
- **Real mode**, for real Entra users working on real cases. Real mode is
  under construction and is **refused at startup**
  (`DATA_HANDLING_MODE=real-data`). It does not work today.

Real mode is gated by:

- [#203](https://github.com/JoranBergfeld/procurement-automation/issues/203):
  case-scoped authorization for real Entra accounts
- [#202](https://github.com/JoranBergfeld/procurement-automation/issues/202):
  per-case encryption and erasure (crypto-shredding) and case isolation
- [#154](https://github.com/JoranBergfeld/procurement-automation/issues/154):
  privacy controls and the DPIA. The issue is closed after synthetic privacy
  controls landed, but the DPIA is still a draft and no approval is claimed.
- [#146](https://github.com/JoranBergfeld/procurement-automation/issues/146):
  no test fixtures in the product path
- [#160](https://github.com/JoranBergfeld/procurement-automation/issues/160):
  EU data-zone model residency
- [#192](https://github.com/JoranBergfeld/procurement-automation/issues/192):
  owner ratifications

Nothing here publishes notices, makes legal decisions, produces legally valid
signatures or connects to RIA X-Road. Many decisions and assumptions are still
pending owner ratification; see [decisions](docs/decisions/README.md) and
[assumptions](docs/assumptions/README.md).

## Domains

1. [Officer workspace and supplier portal](docs/domains/workspace-and-portals.md)
2. [Requirements and notice validation](docs/domains/requirements-and-notices.md)
3. [Limits, clarification, negotiation and escalation](docs/domains/limits-negotiation-escalation.md)
4. [Offers, review and award](docs/domains/offers-review-award.md)
5. [Supplier agents and X-Road exchange](docs/domains/supplier-agents-and-xroad.md)
6. [Transparency and audit records](docs/domains/transparency-and-audit.md)
7. [Identity, access and privacy](docs/domains/identity-access-privacy.md)
8. [Ledger and evidence storage](docs/domains/ledger-and-evidence.md)
9. [Agent runtime and AI governance](docs/domains/agent-runtime.md)
10. [Measurement, KPIs and business case](docs/domains/measurement-and-business-case.md)
11. [Scenario oracle and synthetic campaigns](docs/domains/scenario-oracle-and-campaigns.md)
12. [Deployment, operations and recovery](docs/domains/deployment-and-operations.md)

## Repository map

| Path | Contents |
|---|---|
| [`procurement-system/`](procurement-system/README.md) | Application, supplier SDK, campaign tooling and Azure infrastructure |
| [`oracle/`](oracle/README.md) | Scenario contracts, approvals and the evaluation harness |
| [`docs/decisions/`](docs/decisions/README.md) | Decision records |
| [`docs/assumptions/`](docs/assumptions/README.md) | Assumption records |
| [`docs/research/`](docs/research/) | Research notes |
| [`GLOSSARY.md`](GLOSSARY.md) | Shared domain vocabulary |
| [`AGENTS.md`](AGENTS.md) | Guidance for coding agents |

## Getting started

See [`procurement-system/README.md`](procurement-system/README.md) to run the
synthetic workspace locally and [`oracle/README.md`](oracle/README.md) for the
scenario harness.
