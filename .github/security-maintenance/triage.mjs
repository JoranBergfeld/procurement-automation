// Deterministic triage for repository security findings. No network, no shell, no model.
// Every string that comes from an alert, advisory or pull request is untrusted data.
import { createHash } from "node:crypto";

const severities = ["critical", "high", "medium", "low", "unknown"];
const packagePattern = /^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/;
const versionPattern = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const advisoryPattern = /^GHSA(-[0-9a-z]{4}){3}$/;
// Only these lockfiles may be changed by an automated remediation.
const remediableManifests = { "procurement-system/package-lock.json": "procurement-system" };
export const defaultLimits = { maxNewIssues: 5 };
export const issueLabel = "security-maintenance";

const marker = (fingerprint) => `<!-- security-maintenance:fingerprint=${fingerprint} -->`;
const fingerprintOf = (...parts) => createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 16);

/** Reduces an untrusted label to inert plain text: no markup, mentions, links or code spans survive. */
export function inert(value, limit = 200) {
  const text = String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/[^A-Za-z0-9 .,:;()'/+_-]/g, " ")
    .replace(/https?:\/\S*/gi, "(link removed)").replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, limit)}...` : text;
}

function dependabotFinding(alert, lockfiles) {
  const name = String(alert.dependency?.package?.name ?? "");
  const ecosystem = String(alert.dependency?.package?.ecosystem ?? "");
  const manifest = String(alert.dependency?.manifest_path ?? "");
  const patched = alert.security_vulnerability?.first_patched_version?.identifier ?? null;
  const advisory = String(alert.security_advisory?.ghsa_id ?? "");
  const severity = severities.includes(alert.security_advisory?.severity) ? alert.security_advisory.severity : "unknown";
  const valid = packagePattern.test(name) && /^[a-z_]+$/.test(ecosystem) && /^[A-Za-z0-9._/-]+$/.test(manifest) &&
    !manifest.includes("..") && advisoryPattern.test(advisory) && (patched === null || versionPattern.test(patched));
  const finding = {
    source: "dependabot", alert_number: Number(alert.number), severity,
    // Identifiers that fail validation are never echoed or passed to a command.
    package: valid ? name : null, ecosystem: valid ? ecosystem : null, manifest: valid ? manifest : null,
    advisory: valid ? advisory : null, patched_version: valid ? patched : null,
    scope: ["runtime", "development"].includes(alert.dependency?.scope) ? alert.dependency.scope : "unknown",
    // Advisory prose is attacker-influenced and is never copied; only a strictly shaped version range is kept.
    vulnerable_range: /^[<>=~^ ,.0-9A-Za-z-]{1,60}$/.test(String(alert.security_vulnerability?.vulnerable_version_range ?? "")) && valid
      ? alert.security_vulnerability.vulnerable_version_range : null,
    fingerprint: fingerprintOf("dependabot", Number(alert.number), valid ? `${ecosystem}|${name}|${manifest}|${advisory}` : "invalid"),
  };
  const lockfile = lockfiles[manifest];
  const installed = lockfile?.packages?.[`node_modules/${name}`]?.version ?? null;
  const direct = !!lockfile && [lockfile.packages?.[""]?.dependencies, lockfile.packages?.[""]?.devDependencies]
    .some((group) => group && Object.hasOwn(group, name));
  const decide = (action, reason) => ({ ...finding, installed_version: valid ? installed : null, direct: valid ? direct : null, action, reason });
  if (!valid) return decide("needs-human", "invalid-package-metadata");
  if (patched === null) return decide("needs-human", "no-patched-version");
  if (ecosystem !== "npm" || !Object.hasOwn(remediableManifests, manifest)) return decide("needs-human", "unsupported-ecosystem");
  if (!installed || !versionPattern.test(installed)) return decide("needs-human", "installed-version-unknown");
  if (patched.split(".")[0] !== installed.split(".")[0]) return decide("needs-human", "incompatible-major-upgrade");
  return decide("remediate", "compatible-patched-version");
}

/**
 * Classifies open findings, removes ones already handled, and caps new issues.
 * It never proposes dismissing an alert, merging, or reopening an issue a human closed.
 */
export function triage({ dependabotAlerts = [], codeScanningAlerts = [], lockfiles = {}, existingIssues = [], openPullRequests = [], limits = {} }) {
  const cap = { ...defaultLimits, ...limits };
  const findings = dependabotAlerts.filter((alert) => alert?.state === "open").map((alert) => dependabotFinding(alert, lockfiles))
    .sort((a, b) => severities.indexOf(a.severity) - severities.indexOf(b.severity) || a.alert_number - b.alert_number)
    .map((finding) => {
      const issue = existingIssues.find((item) => String(item.body ?? "").includes(marker(finding.fingerprint)));
      const dependabotPull = finding.package && openPullRequests.find((pull) => pull.author === "dependabot[bot]" &&
        String(pull.head ?? "").startsWith("dependabot/") && String(pull.head).includes(`/${finding.package.replace(/^@/, "")}-`));
      return {
        ...finding, existing_issue: issue ? Number(issue.number) : null,
        ...(dependabotPull ? { action: "defer-to-dependabot-pull-request", reason: "dependabot-pull-request-open", pull_request: Number(dependabotPull.number) } : {}),
      };
    });
  const candidates = findings.filter((finding) => finding.existing_issue === null && finding.action !== "defer-to-dependabot-pull-request");
  const open = codeScanningAlerts.filter((alert) => alert?.state === "open");
  const count = (key) => Object.fromEntries(Object.entries(Object.groupBy(open, key)).map(([name, items]) => [name, items.length])
    .sort(([a], [b]) => a.localeCompare(b)));
  return {
    findings,
    issuesToCreate: candidates.slice(0, cap.maxNewIssues).map(renderIssue),
    deferred: Math.max(0, candidates.length - cap.maxNewIssues),
    // Code scanning details are private on a public repository: only counts leave this function.
    codeScanning: {
      open: open.length,
      by_tool: count((alert) => inert(alert.tool?.name, 40) || "unknown"),
      by_severity: count((alert) => severities.includes(alert.rule?.security_severity_level) ? alert.rule.security_severity_level : "unknown"),
      ai_generated: open.filter((alert) => /\bAI\b/.test(String(alert.tool?.name ?? ""))).length,
    },
  };
}

const reasons = {
  "compatible-patched-version": "A patched version exists within the installed major version. A lockfile-only update can be prepared by running the Security remediation workflow with this fingerprint.",
  "incompatible-major-upgrade": "The first patched version is a new major version. This may break the application, so no update is prepared automatically.",
  "no-patched-version": "No patched version is published. Decide whether to replace, pin, mitigate or accept the risk.",
  "unsupported-ecosystem": "Automatic updates are limited to the npm lockfile in procurement-system. This manifest needs a manual update.",
  "installed-version-unknown": "The installed version could not be read from the lockfile, so compatibility is unknown.",
  "invalid-package-metadata": "The alert's package, version, manifest or advisory identifier failed validation. It is not shown or used. Read the alert itself.",
};

export function renderIssue(finding) {
  const subject = finding.package ? `${finding.package} (${finding.ecosystem})` : `Dependabot alert ${finding.alert_number}`;
  const rows = [
    ["Source", `Dependabot alert ${finding.alert_number} (open it from the repository's Security tab)`],
    ["Severity", finding.severity], ["Advisory", finding.advisory ?? "not shown"], ["Manifest", finding.manifest ?? "not shown"],
    ["Installed version", finding.installed_version ?? "unknown"], ["First patched version", finding.patched_version ?? "none or not shown"],
    ["Dependency", finding.direct === null ? "unknown" : finding.direct ? "direct" : "transitive"], ["Scope", finding.scope],
    ["Triage", `${finding.action}: ${finding.reason}`],
  ];
  return {
    fingerprint: finding.fingerprint,
    title: `Security: ${finding.severity} advisory affecting ${subject}`,
    labels: [issueLabel, "needs-triage"],
    body: [
      marker(finding.fingerprint),
      "Opened by the Security triage workflow. It did not change any code, dismiss any alert or merge anything.",
      "", "| Field | Value |", "|---|---|", ...rows.map(([field, value]) => `| ${field} | ${value} |`), "",
      `**What this means.** ${reasons[finding.reason]}`, "",
      "**Not analysed.** Whether the vulnerable code is reachable from this application, and exploitability in this deployment.", "",
      `**Affected range.** ${finding.vulnerable_range ?? "not shown"}. The advisory's own description is not copied here because it is untrusted text; read it in the Security tab.`, "",
      "**Decisions for a maintainer.** Confirm the finding in the Security tab. Then either run the remediation workflow, fix it by hand, hand it to a coding agent by applying `ready-for-agent`, or close this issue with a reason. Closed issues are not reopened.",
      "", `Fingerprint: \`${finding.fingerprint}\``,
    ].join("\n"),
  };
}

export function renderSummary(result, { source }) {
  const lines = [
    "## Security triage", "",
    source === "fixture" ? "**REPRESENTATIVE FIXTURE. These are not alerts on this repository.**" : "Source: live repository alerts.", "",
    `Open Dependabot alerts considered: ${result.findings.length}. New issues: ${result.issuesToCreate.length}. Over the per-run cap and left for the next run: ${result.deferred}.`, "",
    "| Alert | Severity | Package | Action | Reason | Existing issue |", "|---|---|---|---|---|---|",
    ...result.findings.map((f) => `| ${f.alert_number} | ${f.severity} | ${f.package ?? "not shown"} | ${f.action} | ${f.reason} | ${f.existing_issue ?? ""} |`), "",
    `Open code scanning alerts: ${result.codeScanning.open} (AI-generated: ${result.codeScanning.ai_generated}). By tool: ${JSON.stringify(result.codeScanning.by_tool)}. By severity: ${JSON.stringify(result.codeScanning.by_severity)}.`,
    "Code scanning and AI Scan details are private and are not copied here or into issues. Review them in the repository's Security tab; AI-generated findings can be wrong.",
  ];
  return lines.join("\n");
}

/** Returns the fixed command for a remediable finding, or null. Arguments are validated identifiers only. */
export function remediationPlan(finding) {
  if (finding?.action !== "remediate" || !finding.package || !Object.hasOwn(remediableManifests, finding.manifest)) return null;
  const directory = remediableManifests[finding.manifest];
  return {
    fingerprint: finding.fingerprint, package: finding.package, patched_version: finding.patched_version,
    directory, branch: `security-maintenance/${finding.fingerprint}`,
    command: ["npm", "update", finding.package, "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"],
    allowed_files: [`${directory}/package-lock.json`, `${directory}/package.json`],
  };
}

export function changedFilesAllowed(plan, files) {
  return files.length > 0 && files.every((file) => plan.allowed_files.includes(file));
}

/** True when `installed` is at least `patched`, comparing release numbers only. */
export function reachesPatched(installed, patched) {
  if (!versionPattern.test(String(installed)) || !versionPattern.test(String(patched))) return false;
  const [a, b] = [installed, patched].map((version) => version.split("-")[0].split(".").map(Number));
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return a[index] > b[index];
  return !String(installed).includes("-") || String(patched).includes("-");
}
