# Decisions

This directory records the context, rationale and consequences of material project decisions. These records are public; use sanitized references for restricted evidence.

Each topic record identifies its status, decision, context, consequences, open questions and sources. Update the record and this index when a decision changes. For Wayfinder work, the issue remains canonical; link the supporting record from the issue.

## Current records

- [Azure primary region and data boundary](azure-region-and-data-boundary.md) - partial decision; deployment qualification remains open.
- [Azure deployment envelope](azure-deployment-envelope.md) - completed planning decision; qualification and controlled-implementation gates remain open.
- [Fabric KPI reporting](fabric-kpi-reporting.md) - implemented for synthetic data; Fabric is rebuilt from code and reconciled before reporting.
- [CI/CD pipeline identity, access control, and supply-chain security](cicd-pipeline-and-supply-chain.md) - design decisions only; not implemented or verified.
- [Foundry agent runtime](foundry-agent-runtime.md) - shared sandbox runtime, scoped local CLI authentication, L3 proposals and extractive human-approved Audit & Transparency summaries; inference configured for the deployed environments but not yet observed there; actual eForms validation, private networking and production qualification remain open.
- [Reference supplier agent: authority and human approval](supplier-agent-authority-and-approval.md) - synthetic implementation decision; contract acceptance and #92 qualification remain open.
- [Offer geo-confirmation](offer-geo-confirmation.md) - synthetic implementation; offer actions are acknowledged only after a commit-specific geo-secondary fence, with a labelled single-region mode for `test`. Contract acceptance and legal timing remain open.
- [Synthetic tender campaign](synthetic-tender-campaign.md) - synthetic implementation; scripted and model-driven actors run tenders and contract journeys through isolated tender workspaces in two profiles. The deployed job and workflow have not run; no qualification is claimed.
- [Campaign evidence store](campaign-evidence-store.md) - synthetic implementation; evidence is a content-addressed OCI artifact in a dedicated registry because storage accounts are forced private. Not a write-once lock; no retention rule.
- [Buyer clarification agent](buyer-clarification-agent.md) - synthetic clarification-only implementation; negotiation remains blocked pending #56 and qualification remains open.
