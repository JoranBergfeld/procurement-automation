// Command-line entry for the security maintenance workflows. External commands run without a shell.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { changedFilesAllowed, issueLabel, reachesPatched, remediationPlan, renderSummary, triage } from "./triage.mjs";

const [mode, ...rest] = process.argv.slice(2);
const option = (name) => { const index = rest.indexOf(`--${name}`); return index < 0 ? undefined : rest[index + 1] ?? ""; };
const flag = (name) => rest.includes(`--${name}`);
const root = resolve(import.meta.dirname, "../..");
const lockfilePath = "procurement-system/package-lock.json";
const run = (command, args, options = {}) => execFileSync(command, args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });
// npm is a .cmd shim on Windows; arguments are validated identifiers, so a shell there cannot be injected.
const npm = (args, cwd) => run(process.platform === "win32" ? "npm.cmd" : "npm", args, { cwd, shell: process.platform === "win32" });
const fail = (message) => { console.error(`security-maintenance: ${message}`); process.exit(1); };
const summarise = (text) => {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  console.log(text);
};

function repository() {
  const name = process.env.GITHUB_REPOSITORY ?? "";
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(name)) fail("GITHUB_REPOSITORY is required for live mode.");
  return name;
}

function pages(path, { optional = false } = {}) {
  try {
    return { status: "ok", items: JSON.parse(run("gh", ["api", "--paginate", "--slurp", path], { stdio: ["ignore", "pipe", "pipe"] })).flat() };
  } catch (error) {
    const detail = String(error.stderr ?? error.message);
    const status = /no analysis found|HTTP 404/.test(detail) ? "not-configured-or-no-analysis" : /HTTP 403/.test(detail) ? "permission-denied" : "failed";
    // A missing input is reported, never treated as "no findings", unless the caller marked it optional.
    if (!optional || status === "failed") fail(`could not read ${path.split("?")[0]} (${status}).`);
    return { status, items: [] };
  }
}

function collect() {
  if (option("fixture") !== undefined) {
    const fixture = JSON.parse(readFileSync(resolve(option("fixture")), "utf8"));
    return {
      source: "fixture", codeScanningStatus: "fixture",
      input: { dependabotAlerts: fixture.dependabot_alerts, codeScanningAlerts: fixture.code_scanning_alerts,
        lockfiles: { [lockfilePath]: fixture.lockfile }, existingIssues: fixture.existing_issues, openPullRequests: fixture.open_pull_requests },
    };
  }
  const repo = repository();
  const codeScanning = pages(`repos/${repo}/code-scanning/alerts?state=open&per_page=100`, { optional: true });
  return {
    source: "live", codeScanningStatus: codeScanning.status,
    input: {
      dependabotAlerts: pages(`repos/${repo}/dependabot/alerts?state=open&per_page=100`).items,
      codeScanningAlerts: codeScanning.items,
      lockfiles: { [lockfilePath]: JSON.parse(readFileSync(join(root, lockfilePath), "utf8")) },
      existingIssues: pages(`repos/${repo}/issues?labels=${issueLabel}&state=all&per_page=100`).items
        .filter((issue) => !issue.pull_request).map(({ number, state, body }) => ({ number, state, body })),
      openPullRequests: pages(`repos/${repo}/pulls?state=open&per_page=100`).items
        .map((pull) => ({ number: pull.number, head: pull.head?.ref, author: pull.user?.login })),
    },
  };
}

function limits() {
  const value = Number(process.env.SECURITY_MAINTENANCE_MAX_NEW_ISSUES ?? 5);
  return { maxNewIssues: Number.isInteger(value) ? Math.min(Math.max(value, 0), 10) : 5 };
}

if (mode === "triage") {
  const { source, input, codeScanningStatus } = collect();
  const result = triage({ ...input, limits: limits() });
  summarise(`${renderSummary(result, { source })}\n\nCode scanning read status: ${codeScanningStatus}.`);
  if (flag("apply")) {
    if (source !== "live") fail("--apply is refused for fixtures: representative findings must not become repository issues.");
    run("gh", ["label", "create", issueLabel, "--color", "B60205", "--description", "Opened by the Security triage workflow", "--force"]);
    for (const issue of result.issuesToCreate) {
      const url = run("gh", ["issue", "create", "--title", issue.title, "--body-file", "-", ...issue.labels.flatMap((label) => ["--label", label])],
        { input: issue.body }).trim();
      summarise(`Opened ${url} for fingerprint ${issue.fingerprint}.`);
    }
  } else summarise("Dry run: nothing was written.");
} else if (mode === "prepare") {
  const fingerprint = option("fingerprint") ?? "";
  if (!/^[0-9a-f]{16}$/.test(fingerprint)) fail("a 16-character hexadecimal fingerprint is required.");
  const { input, source } = collect();
  // The plan is rebuilt from the alert itself. Issue text, titles and comments are never read.
  const finding = triage({ ...input, limits: limits() }).findings.find((item) => item.fingerprint === fingerprint);
  const plan = remediationPlan(finding);
  if (!finding) fail("no open Dependabot alert has this fingerprint.");
  if (!plan) fail(`this finding is not automatically remediable (${finding.action}: ${finding.reason}).`);
  const directory = option("workdir") !== undefined ? resolve(option("workdir")) : join(root, plan.directory);
  if (source === "fixture" && option("workdir") === undefined) fail("a fixture can only be prepared in a separate --workdir.");
  const [command, ...args] = plan.command;
  if (command !== "npm") fail("unexpected command.");
  npm(args, directory);
  const installed = JSON.parse(readFileSync(join(directory, "package-lock.json"), "utf8")).packages?.[`node_modules/${plan.package}`]?.version;
  if (!reachesPatched(installed, plan.patched_version)) {
    fail(`the lockfile resolves ${plan.package} to ${installed ?? "nothing"}, below the patched ${plan.patched_version}. A compatible update is not possible; a maintainer must decide.`);
  }
  const out = resolve(option("out") ?? "security-maintenance-out");
  mkdirSync(out, { recursive: true });
  const result = { ...plan, from_version: finding.installed_version, to_version: installed, advisory: finding.advisory, alert_number: finding.alert_number, severity: finding.severity };
  if (option("workdir") === undefined) {
    const changed = run("git", ["status", "--porcelain", "--untracked-files=all"]).split("\n").filter(Boolean).map((line) => line.slice(3).trim());
    if (!changedFilesAllowed(plan, changed)) fail(`the update changed files outside the allowed list: ${changed.join(", ") || "none changed"}.`);
    writeFileSync(join(out, "remediation.patch"), run("git", ["diff", "--binary", "--", ...plan.allowed_files]));
  }
  writeFileSync(join(out, "plan.json"), JSON.stringify(result, null, 2));
  summarise(`Prepared ${plan.package} ${result.from_version} to ${result.to_version} for fingerprint ${fingerprint}.`);
} else if (mode === "publish") {
  const plan = JSON.parse(readFileSync(join(resolve(option("in") ?? "security-maintenance-out"), "plan.json"), "utf8"));
  const patch = join(resolve(option("in") ?? "security-maintenance-out"), "remediation.patch");
  const valid = /^[0-9a-f]{16}$/.test(plan.fingerprint) && plan.branch === `security-maintenance/${plan.fingerprint}` &&
    /^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/.test(plan.package) &&
    [plan.from_version, plan.to_version].every((version) => /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) &&
    /^GHSA(-[0-9a-z]{4}){3}$/.test(plan.advisory) && existsSync(patch);
  if (!valid) fail("the prepared plan failed validation.");
  const touched = run("git", ["apply", "--numstat", patch]).split("\n").filter(Boolean).map((line) => line.split("\t")[2]);
  if (!changedFilesAllowed(plan, touched)) fail("the prepared patch touches files outside the allowed list.");
  const repo = repository();
  const base = process.env.DEFAULT_BRANCH ?? "";
  if (!/^[A-Za-z0-9._/-]+$/.test(base)) fail("DEFAULT_BRANCH is required.");
  if (run("git", ["ls-remote", "--heads", "origin", plan.branch]).trim()) fail(`branch ${plan.branch} already exists. Nothing was changed; review or delete it first.`);
  const outcome = (name) => ["success", "failure", "cancelled", "skipped"].includes(process.env[name]) ? process.env[name] : "unknown";
  const body = [
    `<!-- security-maintenance:fingerprint=${plan.fingerprint} -->`,
    `Prepared by the Security remediation workflow, started by @${/^[A-Za-z0-9-]+$/.test(process.env.GITHUB_ACTOR ?? "") ? process.env.GITHUB_ACTOR : "unknown"}. It is a draft and is never merged automatically.`, "",
    `- **Change:** \`${plan.package}\` ${plan.from_version} to ${plan.to_version} in \`${plan.directory}/package-lock.json\` (lockfile-only, same major version).`,
    `- **Advisory:** ${plan.advisory}, Dependabot alert ${plan.alert_number}, severity ${plan.severity}.`,
    `- **Checks run on this exact patch with a read-only token:** install ${outcome("CHECK_INSTALL")}, typecheck ${outcome("CHECK_TYPECHECK")}, tests ${outcome("CHECK_TESTS")}.`,
    "- **Not checked:** whether the vulnerable code was reachable, runtime behaviour in a deployed environment, and the changelog of the new version.", "",
    "**Before merging.** Review the lockfile diff. Required checks do not start for a pull request opened by the workflow token: close and reopen this pull request to start them. Mark it ready for review yourself. The alert closes on its own once the fix reaches the default branch; this workflow does not dismiss alerts.",
  ].join("\n");
  run("git", ["checkout", "-b", plan.branch]);
  run("git", ["apply", patch]);
  run("git", ["add", "--", ...touched]);
  run("git", ["-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
    "commit", "-m", `Update ${plan.package} to ${plan.to_version} for ${plan.advisory}`]);
  run("git", ["push", "origin", plan.branch]);
  try {
    const url = run("gh", ["pr", "create", "--draft", "--repo", repo, "--base", base, "--head", plan.branch,
      "--title", `Security: update ${plan.package} to ${plan.to_version} (${plan.advisory})`, "--body-file", "-"], { input: body }).trim();
    summarise(`Opened draft pull request ${url}.`);
  } catch (error) {
    // Usually the repository setting that lets Actions create pull requests is off. The branch stays for a person to use.
    summarise(`The branch \`${plan.branch}\` was pushed but the pull request could not be opened by the workflow token. A maintainer can open it at https://github.com/${repo}/compare/${base}...${plan.branch}?expand=1`);
    fail(`pull request creation failed: ${String(error.stderr ?? error.message).split("\n")[0]}`);
  }
} else {
  fail("use: triage [--fixture <file>] [--apply] | prepare --fingerprint <id> [--fixture <file> --workdir <dir>] [--out <dir>] | publish [--in <dir>]");
}
