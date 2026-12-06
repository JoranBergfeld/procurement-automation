# SRE Agent for incident investigation and issue reporting

**Status:** Interim decision, 2026-12-06, for [#133](https://github.com/JoranBergfeld/procurement-automation/issues/133). Partly implemented: the agent and its governance are deployed in the Sandbox subscription, and alert intake is on for the test environment. Issue writing waits for the owner to connect a GitHub token. Made by the implementing agent under the owner's delegation. The owner has not yet approved the items in [what the owner must approve](#what-the-owner-must-approve).

## Context

The owner asked to "expand the deployment with an Azure SRE Agent for incident management and issue reporting". #133 asks for an agent that investigates Azure Monitor alerts, separates evidence from hypothesis, and files or updates one sanitised GitHub issue per incident. It may not change Azure resources or procurement data without human approval.

The [landing-zone review in #132](https://github.com/JoranBergfeld/procurement-automation/issues/132) recommended a platform-owned agent in the Management subscription. That needs an exception to the landing zone's "no workloads in platform subscriptions" rule, and the Management subscription is outside this project's reach. Only the Sandbox subscription is available.

## Decisions

1. **Host the agent in the Sandbox subscription for now.** It lives in its own resource group, `rg-procurement-sre-synthetic`, in Sweden Central, the project's primary region ([region decision](azure-region-and-data-boundary.md)). The group is tagged synthetic-only and not-production. This is interim: if the platform team hosts a shared agent in Management, this one is deleted and its configuration moves there.
2. **Read-only Azure access, limited to the procurement resource groups.** Both agent identities hold only Reader, Monitoring Reader and Log Analytics Reader, on each of the eight `rg-procurement-*-synthetic` groups. They have no subscription-level role, no write role and no Key Vault, SQL, storage or registry data role. They can, however, read monitoring and log data in those groups: Log Analytics Reader (and Reader's `*/read`) lets the agent query Log Analytics workspaces and Application Insights, including container console logs. This is deliberate, because an investigation needs logs and telemetry, not just resource state. Query results are sent to the agent's model and may be quoted in its threads, so any personal or confidential data that reaches those logs is exposed to the agent. The environments are synthetic-only, and the agent must sanitise what it writes to GitHub. The agent cannot change anything with its own identity.
3. **Review mode, with every Azure write held for human approval.** The agent runs in Review mode with Low access. `RunAzCliWriteCommands` and `RunKubectlWriteCommand` are set to *ask*. A PreToolUse hook (`guard-tool-use.py`) asks for approval for any other Azure write. It denies deletes, role, lock and policy changes, secrets, failover, restores and data writes outright, before any approval is offered. An approved write runs with the **approver's** credentials (on-behalf-of), not the agent's. So the approval itself is the control, and the approver must read the proposed command first.
4. **GitHub: issues in this repository only.** The agent may read, create and comment on issues in `JoranBergfeld/procurement-automation`. It may not open pull requests, change files, dispatch workflows, close issues or touch any other repository. A fine-grained token scoped to this one repository enforces this on GitHub's side. The hook enforces it again on the agent's side. OAuth was rejected because it grants access to every repository the owner can reach. A GitHub App installed only on this repository is the better long-term option.
5. **All incidents are reported in this repository.** A platform, network or policy fault is still filed here. It gets the `handoff:landing-zone` label and an Ownership section that names `JoranBergfeld/my-azure-landing-zone` in plain text. The agent cannot write there: the hook denies any issue write whose target is another repository, and it denies issue content with cross-references (`owner/repo#123`) or links to other repositories, because GitHub records those on the other repository's timeline. A human forwards the hand-off. Filtering on the label (`label:handoff:landing-zone`) is how the landing-zone owners find them.
6. **One issue per alert rule and environment.** The agent searches for an open issue carrying the marker `sre-incident-key: <rule>/<environment>`. If one exists it comments instead of opening another. It never closes an issue; it records recovery as a comment.
7. **Azure OpenAI as the model provider, inside the EU Data Boundary.** The agent uses the EU default: Azure OpenAI with a DataZoneStandard deployment. Anthropic is opt-in, processes data globally, and is not selected.
8. **Bounded cost.** The always-on charge is 4 Azure Agent Units (AAU) per hour, about 2,920 AAU a month, for as long as the agent exists. Active investigation is capped at 1,000 AAU a month. When the cap is reached, chat and actions stop until the next month; the human alerts from #131 keep working. The 2026-07-01 API does not expose the cap, so `apply-config.ps1` sets it with the 2025-05-01-preview API.
9. **Egress limited to GitHub.** The agent's sandbox has Limited egress, with only GitHub allowed. No extra hosts, registries or HTTP MCP servers are configured.
10. **Configuration lives in code.** The ARM resources are in `procurement-system/infrastructure/sre-agent.bicep`. The data-plane configuration (prompt, hook, subagent, repository, tool permissions and incident filter) is in `procurement-system/infrastructure/sre-agent/` and is applied by `apply-config.ps1`. Administrator object IDs are deployment parameters and are not committed.
11. **Issue content is checked before it reaches GitHub.** Alert text, logs and issue comments are untrusted and may carry planted instructions. Besides the prompt rules, the hook inspects every issue create, comment and update and denies:
    - secrets: GitHub tokens, JSON web tokens, bearer tokens, private keys, connection strings, passwords, SAS signatures and storage keys;
    - personal data: email addresses (except GitHub noreply addresses) and public IP addresses;
    - side effects on people or other repositories: @-mentions, cross-references to other repositories, and links other than this repository, `portal.azure.com` and `learn.microsoft.com`;
    - labels outside `incident`, `source:sre-agent`, `needs-triage` and `handoff:landing-zone`, so injected text cannot add `ready-for-agent` and dispatch an AFK agent;
    - a new issue without the `sre-incident-key` marker, so dedupe cannot be skipped.

    Target-repository fields and content fields are checked separately, so a hand-off note in the body cannot change the target and a link in the body is not mistaken for one. A denial names the problem so the agent can fix and retry. This is a pattern-based backstop behind the prompt rules, not a guarantee (see the assumptions).
12. **Out-of-scope and unverifiable requests are denied before they reach Azure (fail closed).** On 2026-12-06 an out-of-scope read failed for the agent's identity (`AuthorizationFailed`), and the service then offered to run it with a human's credentials (`PendingAuthorization`). That turns a read-scope boundary into an approval prompt. The hook therefore denies an Azure tool call unless it proves it stays inside the eight monitored groups in the Sandbox subscription:
    - `az` commands must name a monitored group through `-g`/`--resource-group` or a full resource ID (`--ids`, `--resource`, `--scope`, `--url`) in it. Subscription-wide commands (`az group list`, `az graph query`, subscription scopes), other subscriptions, chained commands and command substitution are denied.
    - Other Azure tools must carry a full resource ID or resource-group field in a monitored group. Queries by App Insights appId or Log Analytics workspace ID are allowed only for IDs of resources in the monitored groups. `apply-config.ps1` resolves those IDs and writes them into the uploaded hook; the committed hook has none, so it denies such queries until applied.
    - Terminal and code tools may not call Azure (`az`, `kubectl`, management or query endpoints), because the hook cannot verify a script's scope.
    - Reads of the incident the agent was handed (`Get…Incident…` tools) are exempt, because Azure Monitor alert IDs are subscription-level.

    The agent is told to report an investigation gap instead. `verify-scope.ps1` fails if either identity holds any role beyond the three read roles or any scope beyond those groups.

## What the owner must approve

#133 requires the owner's explicit approval of each of these before the agent runs on real alerts: the hosting location and region (1), the model provider and data residency (7), the Azure permissions (2, 3), the tools and GitHub destination (4, 5), the incident owner (currently the repository owner), and the cost (8).

## Consequences and gaps

- Alert intake is on for the test environment since 2026-12-06 (see the [runbook evidence](../sre-agent-incident-response.md#evidence-so-far)). The filter covers all severities but only alerts whose title contains `alert-procurement-tst-` (since 10:41 UTC). Before that change, one qualification and one prod-sim alert opened read-only investigations. Intake for qualification and prod-sim needs the owner's approval as part of the cost decision (8).
- The agent's terminal can read files in its repository checkout, including a stored credential. The hook and safety prompt forbid credential reads and terminal GitHub writes; this is pattern-based and is a residual risk once a token is connected.
- Issue writing needs the owner to create the repository-scoped token and connect it (see the [runbook](../sre-agent-incident-response.md#connect-github)). The create, dedupe, recovery and injection drill (`issue-drill.ps1`) is ready but cannot run before that.
- Azure tools are recognised by name (for example `RunAzCli…`, `…ContainerApp`, `…AppInsights…`) and by action verbs. A new Azure tool whose name matches none of these is not scope-checked; the identity's read roles still limit it, and approvers must decline out-of-scope authorization requests. The appId and workspace allowlist is fixed when `apply-config.ps1` runs: rerun it after monitoring is redeployed, or ID-based queries are denied.
- The agent's own telemetry (`log-sre-procurement-syn`, `appi-sre-procurement-syn`) is its audit trail. It is separate from the application monitoring of #131.
- The hook relies on tool names and argument shapes observed in templates. A new GitHub tool with an unexpected name could pass the hook. The token scope still limits it to issues in this repository.
- The agent is a preview service. Nothing here is a production-readiness claim.

## Sources

- [#133](https://github.com/JoranBergfeld/procurement-automation/issues/133) and the [#132 landing-zone review](https://github.com/JoranBergfeld/procurement-automation/issues/132)
- [SRE Agent assumptions](../assumptions/sre-agent.md)
- [SRE Agent runbook](../sre-agent-incident-response.md)
- [Azure landing-zone restrictions and workarounds](azure-landing-zone-workarounds.md)
- [Azure SRE Agent documentation](https://learn.microsoft.com/azure/sre-agent/)
