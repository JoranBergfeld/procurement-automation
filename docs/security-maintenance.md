# Security maintenance: Dependabot, AI Scan and the triage workflows

For [#106](https://github.com/JoranBergfeld/procurement-automation/issues/106). This is repository maintenance and is independent of the procurement system.

Two workflows help a maintainer handle security findings. **Security triage** reads the open alerts and opens a small number of tracking issues. **Security remediation**, started by a maintainer for one finding, prepares a lockfile-only dependency update and opens a draft pull request. Neither merges anything, dismisses an alert or changes a setting.

**Status on 5 Dec 2026:** the workflows are on a branch and have not run on GitHub. The repository has no open Dependabot, code scanning or secret scanning alert, so everything below was demonstrated locally against a labelled fixture. See [What was and was not demonstrated](#what-was-and-was-not-demonstrated).

## 1. What is enabled on this repository

Read from the GitHub REST API on 5 Dec 2026 with the owner's `gh` session. The repository is public and owned by a personal account.

| Feature | State | How it was read |
|---|---|---|
| Dependency graph | Active; 96 packages in the SBOM | `GET /repos/{repo}/dependency-graph/sbom`; two "Dependency Graph" runs for pip manifests |
| Dependabot alerts | Enabled; **0 open alerts** | `GET .../vulnerability-alerts` returned 204; `GET .../dependabot/alerts` returned `[]` |
| Dependabot security updates | **Disabled** | `security_and_analysis.dependabot_security_updates`; `GET .../automated-security-fixes` |
| Dependabot version updates | **Not configured**; Dependabot has never opened a pull request here | No `.github/dependabot.yml`; `gh pr list --author app/dependabot --state all` is empty |
| Secret scanning | Enabled, with push protection; 0 alerts | `security_and_analysis`; `GET .../secret-scanning/alerts` |
| Secret scanning extras | Non-provider patterns and validity checks disabled | `security_and_analysis` |
| Private vulnerability reporting | Enabled | `GET .../private-vulnerability-reporting` |
| CodeQL code scanning | **Not configured**; no analysis has ever been uploaded | `GET .../code-scanning/default-setup` is `not-configured`; alerts API returns "no analysis found" |
| AI Scan for pull requests | Enabled | `GET .../code-scanning/ai-scan` returned `pr_scan: enabled` |
| AI Scan for repositories | Enabled, but no scan result exists | Same call, `repository_scan: enabled`; no code scanning analysis exists |
| Branch ruleset on `main` | Pull request required, 0 approvals, required check `mixed-changes`, no deletion or force-push | `GET .../rules/branches/main` |
| Actions token | Read-only by default; **Actions may not create or approve pull requests** | `GET .../actions/permissions/workflow` |
| Auto-merge | Disabled | `allow_auto_merge: false` |

Not verified: which GitHub Apps are installed (the API refused the listing for a user token), whether Copilot Autofix is on, and whether the Copilot coding agent is enabled. An Actions environment named `copilot` exists, which suggests the coding agent has been used here; that is an inference.

The owner's statement that "Dependabot and AI Scan have been enabled" is therefore accurate for Dependabot **alerts** and for AI Scan. Dependabot does not open update pull requests here, and CodeQL is not running.

### What AI Scan provides

From the GitHub documentation ([About AI Scan](https://docs.github.com/en/code-security/concepts/code-scanning/ai-scan), [pull requests](https://docs.github.com/en/code-security/concepts/code-scanning/ai-powered-security-detections), [repositories](https://docs.github.com/en/code-security/concepts/code-scanning/ai-scan-for-repositories)) and from what this repository shows:

- **AI Scan for pull requests** scans a pull request when it is opened and after each commit, for languages CodeQL does not cover (for example Shell, Dockerfiles and Terraform). Findings appear on the pull request with an "AI" label. They are advisory: they are not kept as backlog alerts, do not fail a check and cannot block a merge. It does not run on forks or on Dependabot pull requests.
- **Observed here:** it ran on pull requests #105, #107, #108 and #109 as the `github-advanced-security` dynamic workflow ("Code scanning AI findings on PR #n"). All four runs succeeded and I found no bot comment or review on those pull requests, so it appears to have reported nothing. There is no API that lists pull-request findings.
- **AI Scan for repositories** scans the default branch on demand, in any language. Someone with write access starts each scan; it cannot be scheduled. Findings join the code scanning backlog under the tool name "AI Scan" and can be read with the code scanning alerts API. A scan is capped at 30 minutes and 150,000 AI credits. No scan result exists here yet.
- **Cost.** Usage is billed as "Code Security AI credits" to the owner's account, after any credits included with a Copilot plan. A hard budget stops scanning when it is reached.
- **Accuracy.** GitHub states that AI-generated findings can be wrong. The workflows treat them as leads for a person, never as facts.
- **Settings API.** `GET` and `PATCH /repos/{owner}/{repo}/code-scanning/ai-scan` with `pr_scan` and `repository_scan`.

## 2. Design

```mermaid
flowchart LR
  A[Dependabot alerts] --> T[Security triage]
  C[Code scanning and AI Scan backlog] -->|counts only| T
  T -->|deduplicated, capped| I[Tracking issue, needs-triage]
  I --> H{Maintainer decides}
  H -->|compatible npm update| R[Security remediation]
  H -->|code change| G[Coding agent via ready-for-agent, or by hand]
  H -->|not actionable| X[Close issue with reason]
  R --> P[Draft pull request]
  G --> P
  P --> M{Maintainer reviews and merges}
```

| | Security triage | Security remediation |
|---|---|---|
| File | `.github/workflows/security-triage.yml` | `.github/workflows/security-remediation.yml` |
| Trigger | Manual, dry run unless `apply` is ticked. Weekly on Monday 05:17 UTC **only if** the variable `SECURITY_MAINTENANCE_ENABLED` is `true` | Manual only, from the default branch, with one fingerprint |
| Reads | Open Dependabot alerts, open code scanning alerts, issues labelled `security-maintenance`, open pull requests, the npm lockfile | The same, to rebuild the plan from the alert |
| Writes | Tracking issues and the `security-maintenance` label | One branch `security-maintenance/<fingerprint>` and one draft pull request |
| Token permissions | `contents: read`, `vulnerability-alerts: read`, `security-events: read`, `pull-requests: read`, `issues: write` | `prepare`: read only. `verify`: `contents: read` only. `open-pull-request`: `contents: write`, `pull-requests: write` |
| Limits | 10 minutes; one run at a time; at most 5 new issues a run (variable, hard cap 10) | 10 + 30 + 10 minutes; one run per fingerprint; one finding per run |
| Secrets | None beyond the workflow token | None beyond the workflow token |
| Model or agent use | None | None |

The rules live in `.github/security-maintenance/triage.mjs` and are deterministic. Both workflows run the rule tests before acting.

### Triage rules

| Finding | Result |
|---|---|
| npm package in `procurement-system`, patched version in the same major version as the installed one | `remediate`: the remediation workflow may be run |
| First patched version is a new major version | `needs-human`: may break the application |
| No patched version | `needs-human` |
| Any other ecosystem or manifest (pip in `oracle/`, `matched_journeys/`, `supplier-sdk/`) | `needs-human`: no lockfile to update safely |
| Package name, version, manifest or advisory identifier fails validation | `needs-human`, and the value is not shown or used |
| Dependabot already has an open pull request for the package | No new issue; left to that pull request |
| Alert dismissed or fixed | Ignored |
| Code scanning or AI Scan alert | Counted by tool and severity only |

Each issue states the severity, advisory identifier, manifest, installed and patched versions, whether the dependency is direct, its scope, and the triage result. It says plainly that reachability and exploitability were **not** analysed.

### Human decisions

1. Whether to act on a tracking issue at all, and how.
2. Starting the remediation workflow for a finding.
3. Handing a finding to a coding agent. Triage applies `needs-triage` only; a maintainer applies `ready-for-agent`.
4. Reviewing the draft pull request, marking it ready and merging it.
5. Dismissing any alert. The workflows cannot: the token has no write access to alerts.
6. Starting an AI Scan of the repository, and spending its credits.

### How the guardrails are met

- **No merge, no dismissal.** No job has `security-events: write`. Pull requests are opened as drafts. Auto-merge is off for the repository and the workflows do not call it.
- **Untrusted input.** Alert, advisory and pull-request fields are validated against strict patterns before use. Advisory prose is never copied into an issue, a pull request or a command, so a later human or coding agent does not read attacker-written text there. Commands run without a shell and take validated identifiers only. No workflow expression is interpolated into a script.
- **No privileged execution of untrusted code.** `prepare` uses `--package-lock-only --ignore-scripts`, so nothing is installed or run. `verify` installs and runs the updated dependency with a read-only token and no secrets. `open-pull-request` holds the write token and only applies the prepared patch, after checking it touches nothing but `procurement-system/package.json` and `package-lock.json`. Neither workflow uses `pull_request_target`.
- **No private findings in public places.** This repository is public, and so are its issues and Actions logs. Dependabot issues contain only facts already public in the advisory and the lockfile. Code scanning and AI Scan findings are reported as counts; their rule, path and message stay in the Security tab. Nothing is sent to any service outside GitHub.
- **No duplicates or loops.** A finding has a stable fingerprint, stored in a hidden marker in its issue. Triage skips a finding whose issue exists, open or closed, and never comments on or reopens an issue. Remediation refuses if its branch already exists. Issues and pull requests created with the workflow token do not trigger other workflows.
- **Bounded cost.** No model calls. Runner minutes are capped by the timeouts above; the weekly schedule is off by default.

## 3. Setup

Nothing is active until these are done by the owner. None was done by the implementing agent.

1. Merge the branch. The workflows then appear under Actions.
2. Run **Security triage** manually, without `apply`, and read the run summary.
3. To let it open issues weekly, set the repository variable `SECURITY_MAINTENANCE_ENABLED` to `true` (Settings, Secrets and variables, Actions, Variables). Optionally set `SECURITY_MAINTENANCE_MAX_NEW_ISSUES`.
4. For remediation to open the pull request itself, turn on "Allow GitHub Actions to create and approve pull requests" (Settings, Actions, General). **This also lets workflows approve pull requests**, which matters if required approvals are added later. If it stays off, the workflow still pushes the branch, fails visibly, and prints a link a maintainer can use to open the pull request by hand.
5. Recommended, separate decisions: enable Dependabot security updates, and enable CodeQL default setup. Triage defers to Dependabot's own pull requests once they exist.

No third-party integration, app, secret or organisation permission is needed.

## 4. Audit

- **Runs:** the Actions tab lists every run with who started it. Each run summary shows the triage table or the prepared change.
- **Issues:** label `security-maintenance`. Each carries its fingerprint.
- **Pull requests:** branch prefix `security-maintenance/`, author `github-actions[bot]`, body naming the maintainer who started the run and the check results.
- **Artifacts:** the prepared patch and plan are kept for 7 days on the remediation run.
- **Retention:** GitHub keeps Actions logs for its default period. Nothing is exported.

## 5. Failure handling

| Situation | Behaviour |
|---|---|
| Dependabot alerts cannot be read | The run fails. It does not report "no findings" |
| Code scanning is not configured, or has no analysis | Reported in the summary as `not-configured-or-no-analysis`; the run continues |
| More findings than the per-run cap | The rest are counted in the summary and picked up next run |
| The update cannot reach the patched version | `prepare` fails and says a maintainer must decide |
| The update changes an unexpected file | `prepare` or `open-pull-request` fails; nothing is pushed |
| Install, typecheck or tests fail on the update | The pull request is still opened as a draft and states each result |
| The branch already exists | `open-pull-request` fails without changing it |
| Actions may not create pull requests | The branch is pushed, the run fails, and the summary gives the link to open the pull request by hand |
| A scheduled run fails | GitHub notifies the person who last changed the schedule. There is no other alerting |

Known limits:

- Required checks do not start for a pull request opened with the workflow token. A maintainer must close and reopen it.
- `npm update` moves to the newest version the declared range allows, which can be newer than the first patched version.
- Only the npm lockfile in `procurement-system` can be remediated. Python manifests have no lockfile.
- The remediation workflow's `verify` job runs the whole test suite, which may fail for reasons unrelated to the update.

## 6. Pausing and disabling

- **Stop the schedule:** delete the variable `SECURITY_MAINTENANCE_ENABLED` or set it to anything but `true`. Manual runs still work.
- **Disable a workflow:** Actions, select the workflow, "Disable workflow"; or `gh workflow disable security-triage.yml` and `gh workflow disable security-remediation.yml`.
- **Remove it:** delete the two workflow files and `.github/security-maintenance/`. Close or keep the labelled issues as you prefer.
- **Stop AI Scan spend:** Settings, Advanced Security, turn off the AI Scan toggles, or `PATCH /repos/{owner}/{repo}/code-scanning/ai-scan` with `pr_scan` and `repository_scan` set to `disabled`. Set a budget for Code Security AI credits in billing.

## What was and was not demonstrated

Demonstrated locally on 5 Dec 2026:

- **Against the real repository, read-only:** triage found 0 open Dependabot alerts and reported code scanning as `not-configured-or-no-analysis`. It wrote nothing.
- **Against the labelled fixture** `.github/security-maintenance/fixtures/representative-findings.json`: five Dependabot findings were classified (one `remediate`, four `needs-human` for a major upgrade, no patch, an unsupported ecosystem and hostile metadata), a dismissed alert was ignored, and two code scanning findings were counted without detail. `--apply` on a fixture is refused, so no fake issue or alert was created.
- **Remediation preparation**, in a temporary project outside the repository with a fixture alert for `lodash` (advisory GHSA-35jh-r3h4-6jhm): the real `npm` command moved the lockfile from 4.17.20 to 4.18.1, at or above the patched 4.17.21.
- Six rule tests pass: `node --test .github/security-maintenance/triage.test.mjs`.

Not demonstrated:

- Neither workflow has run on GitHub. They cannot until they are on the default branch, and the implementing agent was told not to dispatch workflows.
- No tracking issue and no remediation pull request has been created. The `publish` step, the `verify` job and the `vulnerability-alerts: read` token permission are untested in a real run.
- The hand-off to a coding agent is a documented human step, not automation.
- No finding from AI Scan has been seen, so its real output format is unknown.
