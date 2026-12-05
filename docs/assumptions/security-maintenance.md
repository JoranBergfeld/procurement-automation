# Security maintenance

**Status:** Conditional assumptions, 2026-12-05. Unvalidated until the workflows run on GitHub.

These sit behind the [security maintenance workflows decision](../decisions/security-maintenance-workflows.md) for [#106](https://github.com/JoranBergfeld/procurement-automation/issues/106).

## Assumptions

| # | Assumption | Evidence | Impact if false |
|---|---|---|---|
| 1 | The workflow token can read Dependabot alerts with `vulnerability-alerts: read`. | GitHub's workflow syntax reference lists the permission. Not tried in a run. | Triage fails on its first step. It fails loudly; it does not report "no findings". A fine-grained token secret would then be needed. |
| 2 | The settings read on 5 Dec 2026 still hold: Dependabot alerts and AI Scan on, security updates and CodeQL off, Actions unable to create pull requests. | Read from the API that day. | The guide's setup steps and the deferral to Dependabot pull requests may be out of date. |
| 3 | AI Scan reported nothing on pull requests #105, #107, #108 and #109. | The four runs succeeded and no bot comment or review was found. There is no findings API to confirm it. | Findings exist somewhere that was not checked, and nobody has triaged them. |
| 4 | Advisory identifiers, package names, versions and manifest paths that pass the validation patterns are safe to show and to pass to `npm`. | The patterns allow only the npm name grammar, release versions and GHSA identifiers. Commands run without a shell on the runner. | A crafted value reaches a command or a public page. |
| 5 | A lockfile-only update within the same major version is low risk. | Semantic versioning convention. The verify job runs install, typecheck and tests on it. | A compatible-looking update breaks behaviour that tests do not cover. The pull request is a draft for that reason. |
| 6 | Opening tracking issues for Dependabot findings on this public repository discloses nothing new. | The advisory and the lockfile are already public. | An issue draws attention to an unfixed weakness sooner than the owner wants. The owner can keep triage in dry-run mode. |
| 7 | The owner wants the weekly schedule off until they switch it on. | The issue said it did not authorise scheduling; the later request authorised implementation in general terms. | Either the schedule should have been on, or it should not exist at all. One variable or one deleted block fixes either. |

## Validation

- **Owner:** the repository owner.
- **Trigger:** the first manual run of Security triage after merge (assumptions 1 and 2), and the first real alert (assumptions 3 to 5).

## Sources

- [Security maintenance guide](../security-maintenance.md)
- [GitHub workflow syntax: permissions](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#permissions)
- [AI Scan for pull requests](https://docs.github.com/en/code-security/concepts/code-scanning/ai-powered-security-detections)
