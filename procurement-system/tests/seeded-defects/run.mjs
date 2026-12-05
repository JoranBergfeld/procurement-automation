import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, readFileSync, realpathSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { verify } from "./verify.mjs";

const root = realpathSync(new URL("../..", import.meta.url));
const out = resolve(process.argv[2] ?? "");
if (!process.argv[2] || !existsSync(out) || lstatSync(out).isSymbolicLink() ||
    dirname(realpathSync(out)) !== root || !basename(out).startsWith(".seeded-evidence-") || readdirSync(out).length) {
  throw new Error("Provide an empty, non-symlink .seeded-evidence-* directory directly inside procurement-system");
}
chmodSync(out, 0o700);
const digest = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const contracts = Object.fromEntries(["MUT-001", "MUT-002"].map((id) =>
  [id, digest(resolve(root, `../oracle/contracts/${id}.json`))]));
const targets = [
  ["tenant", "MUT-001-tenant-boundary"],
  ["review", "MUT-001-current-review-version"],
  ["kpi", "MUT-002-missing-case-outcome"],
  ["ack", "MUT-002-geo-confirmation-before-acknowledgement-order"],
];
function run(mutation, expected) {
  const command = spawnSync("/usr/bin/bwrap", [
    "--unshare-all", "--cap-drop", "ALL", "--die-with-parent", "--new-session", "--clearenv",
    "--ro-bind", "/usr", "/usr", "--ro-bind", "/lib", "/lib", "--ro-bind", "/lib64", "/lib64",
    "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/lane",
    "--ro-bind", resolve(root, "src"), "/input/src",
    "--ro-bind", resolve(root, "tests/seeded-defects/lane.mjs"), "/input/lane.mjs",
    "--chdir", "/lane", "--setenv", "HOME", "/lane", "--setenv", "NODE_DISABLE_COLORS", "1",
    "/usr/local/bin/node", "/input/lane.mjs", mutation,
  ], { encoding: "utf8", timeout: 20000, maxBuffer: 1024 * 1024 });
  if (command.status !== 0 || command.error) return {
    mutation, disposition: "inconclusive", error: String(command.error ?? command.stderr).slice(0, 4000),
  };
  try {
    const evidence = JSON.parse(command.stdout);
    if (typeof evidence.portal !== "string" || typeof evidence.trace !== "string" ||
        typeof evidence.review?.current_offer_version !== "string" ||
        typeof evidence.review?.selected_review_offer_version !== "string" ||
        !(evidence.missing === "missing" || typeof evidence.missing === "number") ||
        !["applicable_count", "observed_count", "missing_count", "coverage"].every((key) => Number.isFinite(evidence.coverage?.[key])) ||
        !Array.isArray(evidence.order) || evidence.order.length !== 2 ||
        !evidence.order.every((value) => typeof value === "string")) {
      throw new Error("Incomplete evidence");
    }
    const checks = verify(evidence);
    const failures = Object.keys(checks).filter((id) => checks[id] === false);
    const disposition = mutation === "baseline" ? (failures.length ? "inconclusive" : "pass") :
      failures.includes(expected) ? "detected" : "not-detected";
    return { mutation, disposition, failed_check: failures.includes(expected) ? expected : null, checks, evidence };
  } catch (error) {
    return { mutation, disposition: "inconclusive", error: String(error) };
  }
}
const baseline = run("baseline", null);
const runs = targets.map(([id, check]) => baseline.disposition === "pass" ? run(id, check) :
  { mutation: id, disposition: "unattempted" });
const report = {
  version: 1, contract_status: "draft-unapproved", contract_sha256: contracts,
  runner_sha256: digest(resolve(root, "tests/seeded-defects/run.mjs")),
  lane_sha256: digest(resolve(root, "tests/seeded-defects/lane.mjs")),
  verifier_sha256: digest(resolve(root, "tests/seeded-defects/verify.mjs")),
  source_sha256: Object.fromEntries(["access", "offers", "reviews", "kpis"].map((name) =>
    [name, digest(resolve(root, `src/officer-workspace/${name}.ts`))])),
  evidence_identifiers: {
    portal: "supplier-b-offer-view-and-download (view only)",
    trace: "supplier-b-scoped-access-trace (unavailable for offer view)",
    review: "selected-review-and-current-offer-version-pair",
    missing: "kpi-missing-case-full-flow-lead-time",
    coverage: "full-flow-lead-time-sample-summary (adapter)",
    order: "supplier-action-geo-confirmation-and-acknowledgement-order (instrumented handler)",
  },
  cutoff: "2026-03-01T00:00:00Z", model_driven: "unavailable", independent_observer: "unavailable",
  baseline, runs, detected: runs.filter((r) => r.disposition === "detected").length, seeded: targets.length,
};
writeFileSync(resolve(out, "report.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600, flag: "wx" });
console.log(`Seeded-defect detection coverage: ${report.detected}/${report.seeded}; evidence: ${out}/report.json`);
if (baseline.disposition !== "pass" || runs.some((r) => r.disposition !== "detected")) process.exitCode = 1;
