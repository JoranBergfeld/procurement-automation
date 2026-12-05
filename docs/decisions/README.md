# Decisions

This directory records the context, rationale and consequences of material project decisions. These records are public; use sanitized references for restricted evidence.

Each topic record identifies its status, decision, context, consequences, open questions and sources. Update the record and this index when a decision changes. For Wayfinder work, the issue remains canonical; link the supporting record from the issue.

## Current records

- [Azure primary region and data boundary](azure-region-and-data-boundary.md) - partial decision; deployment qualification remains open.
- [Azure deployment envelope](azure-deployment-envelope.md) - completed planning decision; qualification and controlled-implementation gates remain open.
- [Fabric KPI reporting](fabric-kpi-reporting.md) - implemented for synthetic data; Fabric is rebuilt from code, accepts a campaign export, and reconciles figures and report visuals before reporting.
- [Officer-side contract scenarios](officer-side-contract-scenarios.md) - synthetic implementation decisions made under delegation; read-only views, contract-named fixtures and two changed incident audit values await the owner's review.
- [Campaign measurement and reporting](campaign-measurement-and-reporting.md) - implemented for synthetic campaign exports; KPI, outcomes and business-case reports and the reporting contracts' journeys. Not yet run on the deployed campaign's export.
- [Business case validation after the synthetic controlled implementation](business-case-validation.md) - conclusion: further controlled work; neither a national rollout decision nor stopping is supported. For the owner to confirm.
- [CI/CD pipeline identity, access control, and supply-chain security](cicd-pipeline-and-supply-chain.md) - design decisions only; not implemented or verified.
- [Foundry agent runtime](foundry-agent-runtime.md) - shared sandbox runtime, scoped local CLI authentication, L3 proposals and extractive human-approved Audit & Transparency summaries; inference configured for the deployed environments but not yet observed there; actual eForms validation, private networking and production qualification remain open.
- [Qualification report: protected oracle results](qualification-protected-results.md) - implemented for synthetic data; results stay advisory and unauthenticated, and the product owner's decision is recorded separately.
- [Foundry agent runtime](foundry-agent-runtime.md) - shared sandbox runtime, scoped local CLI authentication, L3 proposals and extractive human-approved Audit & Transparency summaries; actual eForms validation, private networking and production qualification remain open.
- [Foundry agent runtime](foundry-agent-runtime.md) - shared sandbox runtime, scoped local CLI authentication, L3 proposals and extractive human-approved Audit & Transparency summaries; private networking and production qualification remain open.
- [Local eForms notice validation](eforms-notice-validation.md) - implemented for synthetic data; the pinned eForms SDK 1.16.1 is executed for notice subtype 16 with sourced Estonian procedure checks. The Estonian field matrix, TED-side validation and legal review remain open.
- [Reference supplier agent: authority and human approval](supplier-agent-authority-and-approval.md) - synthetic implementation decision; contract acceptance and #92 qualification remain open.
- [Offer geo-confirmation](offer-geo-confirmation.md) - synthetic implementation; offer actions are acknowledged only after a commit-specific geo-secondary fence, with a labelled single-region mode for `test`. Contract acceptance and legal timing remain open.
- [Synthetic tender campaign](synthetic-tender-campaign.md) - synthetic implementation; scripted and model-driven actors run tenders and contract journeys through isolated tender workspaces in two profiles. The deployed job and workflow have not run; no qualification is claimed.
- [Campaign evidence store](campaign-evidence-store.md) - synthetic implementation; evidence is a content-addressed OCI artifact in a dedicated registry because storage accounts are forced private. Not a write-once lock; no retention rule.
- [Evidence delivery for procurement reviews](review-evidence-delivery.md) - synthetic implementation for #53; staff-delivered packages with manifest, release approval and audit trail; legal review, court stage and independent integrity remain open.
- [Security maintenance workflows](security-maintenance-workflows.md) - implemented on a branch for #106; deterministic triage and human-started remediation; not yet run on GitHub or reviewed by the owner.
- [Supplier-side campaign observations](supplier-side-campaign-observations.md) - synthetic implementation; read-only gateway, access, offer-history and officer-register views for the AGENT, SUBMIT, REV and MATCH campaign scenarios; contract acceptance remains open.
- [Oracle custody, the private held-out set and advisory qualification evaluation](oracle-custody-and-held-out-set.md) - implemented for synthetic data under the solo-maintainer profile; approvals were made under delegation and await the owner's ratification; not independent assurance.
- [Contract dispute review, second-model judge and campaign evidence judging](oracle-dispute-review-and-ai-judge.md) - implemented for synthetic data; one contract amended under delegation, three kept; AI-judged qualitative results are labelled and are not a human review; awaits the owner's ratification.
- [Seeded-defect lane and promotion signer](seeded-defect-lane-and-promotion.md) - delegated synthetic implementation; the lane is non-promotable evidence, not a promotion gate, and promotion accepts only its own workflow's attestation.
- [Bilingual workspace keyboard and accessibility checks](bilingual-workspace-accessibility-checks.md) - delegated synthetic implementation; automated checks only, language review and specialist audit remain open.
- [Buyer clarification agent](buyer-clarification-agent.md) - synthetic clarification implementation; its negotiation block is replaced by the negotiation policy below, and qualification remains open.
- [Negotiation policy](negotiation-policy.md) - synthetic-implementation policy pending qualified legal review; negotiation is permitted only in a simple procedure whose published documents state it, and is blocked everywhere else.
- [Transparency campaign evidence](transparency-campaign-evidence.md) - synthetic implementation decision awaiting owner confirmation; delivery log as disclosure evidence, fixture alignment with the approved TRANS contracts and the reading of "initial" remain open.
- [Review and award contract tenders](review-award-contract-tenders.md) - synthetic implementation decision awaiting owner confirmation; the review and award slices serve contract fixture tenders, and four contract disputes or product gaps remain open.
