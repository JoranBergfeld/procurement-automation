# Security maintenance workflows

**Status:** Implemented on a branch, 2026-12-05, for [#106](https://github.com/JoranBergfeld/procurement-automation/issues/106). Not yet run on GitHub and not reviewed by the owner. Made by the implementing agent under the owner's delegation.

## Context

#106 asks for agent-assisted workflows that triage Dependabot and scan findings and prepare reviewable remediation, under guardrails: least privilege, no automatic merge or dismissal, untrusted inputs, no privileged execution of untrusted code, bounded cost, no duplicates. The issue ended by saying it did not itself authorise integrations, permissions, schedules or automatic merges. The owner's later request to clear all issues authorises implementing it; the guardrails still apply.

The [inventory](../security-maintenance.md#1-what-is-enabled-on-this-repository) found Dependabot alerts and AI Scan enabled, no Dependabot update pull requests, no CodeQL, and no open alert of any kind.

## Decisions

1. **Deterministic rules, no model in the workflows.** Triage and remediation are plain scripts with tests. The "agent" part is a human hand-off: a maintainer may give a tracking issue to a coding agent by applying `ready-for-agent`. This avoids model spend, prompt injection inside a privileged job, and any new secret.
2. **No new integration, secret or permission.** Only the workflow token is used, with per-job permissions. Nothing was installed and no repository setting was changed.
3. **The weekly schedule ships switched off.** It runs only when the variable `SECURITY_MAINTENANCE_ENABLED` is `true`. The owner turns it on.
4. **Remediation is started by a person, one finding at a time.** Triage never starts it.
5. **Only compatible npm lockfile updates are automated.** Major upgrades, unpatched advisories, Python manifests and anything with invalid metadata go to a person.
6. **Three jobs split the trust.** Prepare (read-only, runs no dependency code), verify (read-only, runs the updated dependency), open the pull request (write token, runs nothing from the update, applies a patch limited to two files).
7. **Pull requests are drafts and are never merged or approved by the workflow.** Alerts are never dismissed; no job can write to them.
8. **Advisory prose is not copied anywhere.** Issues and pull requests carry validated identifiers only, so text an attacker can influence does not reach a later reader or coding agent.
9. **Code scanning and AI Scan findings are reported as counts only.** The repository, its issues and its Actions logs are public; the finding details are not. They stay in the Security tab.
10. **A human-closed issue is final.** Triage skips any finding that already has an issue, open or closed, and never comments or reopens.
11. **The setting that lets Actions create pull requests is left to the owner.** It is off today and also allows workflows to approve pull requests. Without it the remediation workflow pushes the branch and fails with a link for opening the pull request by hand.
12. **Dependabot security updates and CodeQL are recommended but not enabled here.** They are repository settings with their own noise and cost; the owner decides.
13. **Initially no `dependabot.yml` was added.** The later [container-base decision](container-base-and-registry.md) implements the owner's explicit request in #159 for Docker digest updates only; it does not enable npm version-update pull requests.

## Consequences and gaps

- Nothing has run on GitHub. The token permission `vulnerability-alerts: read`, the `verify` job and the pull-request step are untested there.
- With no real alert, the behaviour was shown on a labelled fixture and a temporary project. See [what was demonstrated](../security-maintenance.md#what-was-and-was-not-demonstrated).
- Triage does not judge exploitability or reachability. It says so in every issue.
- Findings from AI Scan on pull requests are not processed: they have no API and none has been observed.
- Dependabot update pull requests are not triaged because none exist. A workflow that comments on them would need `pull_request_target`, which was avoided.
- The design has had no independent review. The acceptance criterion asking for a reviewed design is not met until the owner reviews it.

## Sources

- [Security maintenance guide](../security-maintenance.md)
- [Assumptions: security maintenance](../assumptions/security-maintenance.md)
- [#106](https://github.com/JoranBergfeld/procurement-automation/issues/106)
- [CI/CD pipeline and supply-chain decision](cicd-pipeline-and-supply-chain.md), for action pinning and the solo-development profile
- [Container base image and npm registry decision](container-base-and-registry.md)
- GitHub documentation: [About AI Scan](https://docs.github.com/en/code-security/concepts/code-scanning/ai-scan), [workflow permissions](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#permissions)
