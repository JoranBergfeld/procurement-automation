# SRE Agent

**Status:** Conditional assumptions, 2026-12-06. Some were tested against the deployed agent and the first alert drill; the rest wait for the owner's GitHub token.

These assumptions support the [SRE Agent decision](../decisions/sre-agent-incident-reporting.md) for [#133](https://github.com/JoranBergfeld/procurement-automation/issues/133).

## Assumptions

| # | Assumption | Evidence | Impact if false |
|---|---|---|---|
| 1 | Hosting the agent in the Sandbox subscription is acceptable until the platform team decides on a shared agent in Management. | The #132 review recommended Management, which needs a policy exception; only Sandbox is within reach. It is an interim delegation, not owner approval. | The agent must move. Its configuration is in code, so it can be redeployed elsewhere and this one deleted. |
| 2 | The agent's data stays in the EU Data Boundary. | **Verified on the resource:** model provider Azure OpenAI, deployment SKU DataZoneStandard, region Sweden Central. Microsoft documents Anthropic as opt-in with global processing; it is not selected. The EU Data Boundary guarantee itself is Microsoft's claim, not tested here. | Incident data, which is synthetic, is processed outside the EU. The owner must approve the provider. |
| 3 | An approved Azure write runs with the **approver's** credentials, not the agent's. | **Observed 2026-12-06:** a held `RestartContainerApp` approval carried an on-behalf-of token scope for Azure Resource Manager. The agent's own identities are read-only, so its read-only roles do not stop a write that a sufficiently privileged human approves. | Approval is the only control on writes. Approvers must read the proposed command; the hook still denies destructive commands before an approval is offered. |
| 4 | A fine-grained token scoped to this repository stops the agent from writing elsewhere on GitHub. | GitHub enforces repository selection and permissions for fine-grained tokens. Not yet tried: the owner has not connected the token. | The agent could write to other repositories the token reaches. The hook denies non-matching repositories as a second layer. |
| 5 | The agent's built-in issue tools work with a fine-grained token (not only OAuth or a GitHub App). | The SRE Agent's Code Access settings offer a token option. Not yet tried. | Issue reporting needs OAuth or a GitHub App instead; the decision on the single-repository boundary must be revisited. |
| 6 | Tool names in the hook match what the agent calls. | The Azure write tools were observed in a live thread. GitHub tool names come from Microsoft's published templates (`CreateGithubIssue`, `CreateGithubIssueComment`); no GitHub write has run yet. | A renamed tool slips past the hook's name patterns. The token scope (4) still limits damage. |
| 7 | The 2025-05-01-preview API keeps accepting `monthlyAgentUnitLimit`. | **Verified:** the PATCH returned 1,000 on read-back. The stable 2026-07-01 API does not expose the property. | The active-flow cap silently stays at the 10,000 default after a change. Check the agent's billing settings after each redeploy. |
| 8 | The agent's sandbox can reach GitHub but cannot use Azure credentials from its terminal, and the hook stops terminal GitHub writes. | Egress is Limited with only GitHub allowed. No Azure call was made from the terminal. **Observed 2026-12-06:** an incident thread read the checkout's `.git/git-credentials` from terminal Python to call `gh api`; it failed (401) because no token is connected. The hook now denies credential reads and GitHub writes from terminal and code tools (unit-tested), but pattern matching on free-form code can be evaded. | Once a token is connected, terminal code could bypass the issue tools' checks, for example to close issues. The token scope still limits it to issues and contents read in this repository. Deny the terminal tools if this is seen again. |
| 9 | Incidents caused by the landing zone can be handled by a note in this repository's issue, not an issue in the landing-zone repository. | The owner asked for reporting to this repository only. | Platform owners miss incidents unless someone forwards them. |

## Validation

- **Owner:** the repository owner, as incident owner and approver.
- **Triggers:** connecting the GitHub token (4, 5, 6); the first controlled test alert after #131 is deployed (6, 8); the platform team's decision on a Management-hosted agent (1); each redeploy of `sre-agent.bicep` (7).

## Sources

- [SRE Agent runbook](../sre-agent-incident-response.md)
- [Azure SRE Agent documentation](https://learn.microsoft.com/azure/sre-agent/)
- [GitHub fine-grained personal access tokens](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)
