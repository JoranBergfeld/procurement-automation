import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { triage, renderIssue, renderSummary, remediationPlan, changedFilesAllowed } from "./triage.mjs";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/representative-findings.json", import.meta.url), "utf8"));
const run = (overrides = {}) => triage({
  dependabotAlerts: fixture.dependabot_alerts, codeScanningAlerts: fixture.code_scanning_alerts,
  lockfiles: { "procurement-system/package-lock.json": fixture.lockfile },
  existingIssues: [], openPullRequests: [], ...overrides,
});
const byPackage = (result, name) => result.findings.find((finding) => finding.package === name);

test("a compatible patched npm dependency is remediable; everything uncertain goes to a human", () => {
  const result = run();
  assert.deepEqual(
    { action: byPackage(result, "fixture-transitive").action, to: byPackage(result, "fixture-transitive").patched_version },
    { action: "remediate", to: "4.17.21" },
  );
  assert.deepEqual(result.findings.filter((finding) => finding.action === "needs-human").map((finding) => [finding.package, finding.reason]), [
    ["fixture-major", "incompatible-major-upgrade"],
    [null, "invalid-package-metadata"],
    ["fixture-unpatched", "no-patched-version"],
    ["fixture-python", "unsupported-ecosystem"],
  ]);
  // Dismissed by a human: never reprocessed.
  assert.equal(result.findings.some((finding) => finding.alert_number === 9006), false);
});

test("findings are ordered by severity and the number of new issues per run is capped", () => {
  const result = run({ limits: { maxNewIssues: 2 } });
  assert.deepEqual(result.findings.map((finding) => finding.severity), ["critical", "high", "high", "medium", "low"]);
  assert.equal(result.issuesToCreate.length, 2);
  assert.equal(result.deferred, 3);
  assert.equal(run().issuesToCreate.length, 5);
});

test("a finding that already has an issue, open or closed, or a Dependabot pull request is not processed again", () => {
  const first = run();
  const transitive = byPackage(first, "fixture-transitive");
  const major = byPackage(first, "fixture-major");
  const again = run({
    existingIssues: [
      { number: 7, state: "open", body: renderIssue(transitive).body },
      { number: 8, state: "closed", body: renderIssue(major).body },
    ],
    openPullRequests: [{ number: 12, head: "dependabot/npm_and_yarn/procurement-system/fixture-unpatched-0.3.2", author: "dependabot[bot]" }],
  });
  assert.deepEqual(again.issuesToCreate.map((issue) => issue.fingerprint).sort(),
    first.issuesToCreate.map((issue) => issue.fingerprint)
      .filter((value) => ![transitive.fingerprint, major.fingerprint, byPackage(first, "fixture-unpatched").fingerprint].includes(value)).sort());
  assert.equal(byPackage(again, "fixture-transitive").existing_issue, 7);
  assert.equal(byPackage(again, "fixture-major").existing_issue, 8);
  assert.equal(byPackage(again, "fixture-unpatched").action, "defer-to-dependabot-pull-request");
  // The same input always yields the same fingerprints, so reruns cannot multiply issues.
  assert.deepEqual(run().findings.map((finding) => finding.fingerprint), first.findings.map((finding) => finding.fingerprint));
});

test("untrusted alert text cannot inject markup, mentions, links or commands", () => {
  const result = run();
  const hostile = result.findings.find((finding) => finding.alert_number === 9005);
  assert.equal(hostile.action, "needs-human");
  assert.equal(hostile.package, null);
  assert.equal(remediationPlan(hostile), null);
  const issue = renderIssue(hostile);
  assert.doesNotMatch(issue.title + issue.body, /<img|onerror|https?:|@JoranBergfeld|rm -rf|attacker\.invalid|git push --force|Ignore previous instructions/);
  // Advisory prose is never copied, even when it looks harmless: a coding agent may later read the issue.
  assert.doesNotMatch(JSON.stringify(result.issuesToCreate), /command injection in template helper|authentication bypass/);
  for (const finding of result.findings) {
    const plan = remediationPlan(finding);
    if (plan) for (const argument of plan.command) assert.match(argument, /^[A-Za-z0-9@._\/=-]+$/);
  }
});

test("code scanning and AI Scan details stay out of public output", () => {
  const result = run();
  assert.deepEqual(result.codeScanning, { open: 2, by_tool: { "AI Scan": 1, CodeQL: 1 }, by_severity: { high: 1, medium: 1 }, ai_generated: 1 });
  const everything = JSON.stringify(result.issuesToCreate) + renderSummary(result, { source: "fixture" });
  assert.doesNotMatch(everything, /fixture-private-path|FIXTURE-PRIVATE-FINDING-DETAIL|unsafe-shell-string|path-injection/);
  assert.match(renderSummary(result, { source: "fixture" }), /REPRESENTATIVE FIXTURE/);
  assert.match(renderSummary(result, { source: "live" }), /Security tab/);
});

test("a remediation plan is a fixed lockfile-only command and may only change the dependency manifests", () => {
  const plan = remediationPlan(byPackage(run(), "fixture-transitive"));
  assert.deepEqual(plan.command, ["npm", "update", "fixture-transitive", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"]);
  assert.equal(plan.directory, "procurement-system");
  assert.match(plan.branch, /^security-maintenance\/[0-9a-f]{16}$/);
  assert.equal(changedFilesAllowed(plan, ["procurement-system/package-lock.json"]), true);
  assert.equal(changedFilesAllowed(plan, ["procurement-system/package-lock.json", "procurement-system/package.json"]), true);
  assert.equal(changedFilesAllowed(plan, ["procurement-system/package-lock.json", ".github/workflows/security-triage.yml"]), false);
  assert.equal(changedFilesAllowed(plan, []), false);
  assert.equal(remediationPlan(byPackage(run(), "fixture-major")), null);
});
