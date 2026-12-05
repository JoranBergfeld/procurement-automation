import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { contractHash, judge, observations } from "./verify.mjs";

const root = realpathSync(new URL("../..", import.meta.url));
const out = resolve(process.argv[2] ?? "");
if (!process.argv[2] || !existsSync(out) || lstatSync(out).isSymbolicLink() ||
    dirname(realpathSync(out)) !== root || !basename(out).startsWith(".seeded-evidence-") || readdirSync(out).length) {
  throw new Error("Provide an empty, non-symlink .seeded-evidence-* directory directly inside procurement-system");
}
chmodSync(out, 0o700);
const digest = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const files = ["access", "offers", "reviews", "kpis"];

// The expectations are the approved contracts. A contract without a matching approval assertion is never judged.
const contracts = {}, contract_approval = {};
for (const id of ["MUT-001", "MUT-002"]) {
  contracts[id] = JSON.parse(readFileSync(resolve(root, `../oracle/contracts/${id}.json`), "utf8"));
  let approval = {};
  try { approval = JSON.parse(readFileSync(resolve(root, `../oracle/approvals/${id}.json`), "utf8")); } catch {}
  contract_approval[id] = {
    approver: approval.approver ?? null, contract_sha256: approval.contract_sha256 ?? null,
    matches_contract: Boolean(approval.approver) && approval.contract_sha256 === contractHash(contracts[id]),
  };
}
const unapproved = Object.keys(contracts).filter((id) => !contract_approval[id].matches_contract);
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
    "--ro-bind", realpathSync(process.execPath), "/input/node",
    "--chdir", "/lane", "--setenv", "HOME", "/lane", "--setenv", "NODE_DISABLE_COLORS", "1",
    "/input/node", "/input/lane.mjs", mutation,
  ], { encoding: "utf8", timeout: 20000, maxBuffer: 1024 * 1024 });
  if (command.status !== 0 || command.error) return {
    mutation, disposition: "inconclusive", error: String(command.error ?? command.stderr).slice(0, 4000),
  };
  try {
    const { build, ...evidence } = JSON.parse(command.stdout);
    if (typeof evidence.portal !== "string" || typeof evidence.trace !== "string" ||
        typeof evidence.review?.current_offer_version !== "string" ||
        typeof evidence.review?.selected_review_offer_version !== "string" ||
        !(evidence.missing === "missing" || typeof evidence.missing === "number") ||
        !["applicable_count", "observed_count", "missing_count", "coverage"].every((key) => Number.isFinite(evidence.coverage?.[key])) ||
        !Array.isArray(evidence.order) || evidence.order.length !== 2 ||
        !evidence.order.every((value) => typeof value === "string") ||
        !files.every((name) => /^[0-9a-f]{64}$/.test(build?.instrumented_sha256?.[name] ?? "") &&
          /^[0-9a-f]{64}$/.test(build?.seeded_sha256?.[name] ?? ""))) {
      throw new Error("Incomplete evidence");
    }
    const judged = Object.fromEntries(Object.entries(contracts).map(([id, contract]) => [id, judge(contract, observations(evidence))]));
    const checks = Object.assign({}, ...Object.values(judged).map((result) => result.checks));
    const failures = Object.keys(checks).filter((id) => checks[id].status === "fail");
    // The healthy baseline must pass every check a mutation is meant to break; otherwise a later failure proves nothing.
    const disposition = mutation === "baseline"
      ? (failures.length || targets.some(([, id]) => checks[id]?.status !== "pass") ? "inconclusive" : "pass")
      : failures.includes(expected) ? "detected" : "not-detected";
    return {
      mutation, disposition, failed_check: failures.includes(expected) ? expected : null,
      contracts: Object.fromEntries(Object.entries(judged).map(([id, result]) => [id, result.status])), checks, evidence,
      build: { ...build, changed_files: files.filter((name) => build.instrumented_sha256[name] !== build.seeded_sha256[name]) },
    };
  } catch (error) {
    return { mutation, disposition: "inconclusive", error: String(error) };
  }
}
const baseline = unapproved.length
  ? { mutation: "baseline", disposition: "inconclusive", error: `${unapproved.join(", ")}: contract has no matching approval assertion` }
  : run("baseline", null);
const runs = targets.map(([id, check]) => baseline.disposition === "pass" ? run(id, check) :
  { mutation: id, disposition: "unattempted" });
const report = {
  version: 2, contract_status: unapproved.length ? "unapproved" : "approved-assertion", contract_approval,
  contract_sha256: Object.fromEntries(Object.entries(contracts).map(([id, contract]) => [id, contractHash(contract)])),
  runner_sha256: digest(resolve(root, "tests/seeded-defects/run.mjs")),
  lane_sha256: digest(resolve(root, "tests/seeded-defects/lane.mjs")),
  verifier_sha256: digest(resolve(root, "tests/seeded-defects/verify.mjs")),
  source_sha256: Object.fromEntries(files.map((name) => [name, digest(resolve(root, `src/officer-workspace/${name}.ts`))])),
  evidence_identifiers: {
    portal: "supplier-b-offer-view-and-download (view only)",
    trace: "supplier-b-scoped-access-trace (unavailable for offer view)",
    review: "selected-review-and-current-offer-version-pair",
    missing: "kpi-missing-case-full-flow-lead-time",
    coverage: "full-flow-lead-time-sample-summary (adapter)",
    order: "supplier-action-geo-confirmation-and-acknowledgement-order (instrumented handler)",
  },
  cutoff: "2026-03-01T00:00:00Z", model_driven: "unavailable", independent_observer: "unavailable",
  // Seeded builds exist only in each run's tmpfs and are discarded with it; the lane holds no route to a registry or environment.
  promotion: { promotable: false, route: "none" },
  baseline, runs, detected: runs.filter((r) => r.disposition === "detected").length, seeded: targets.length,
};
writeFileSync(resolve(out, "report.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600, flag: "wx" });

// The same observations in the campaign's oracle-observation shape, keyed by each contract's own surface and
// evidence names, so one oracle step can judge them next to the campaign's. Expected values are never written.
const UNOBSERVED = {
  "supplier-b-scoped-access-trace": "The scoped access export does not record offer views, so a missing canary there is not evidence of absence",
};
function observationFile(id, mode, evidence, unavailable, extra = {}) {
  const observed = evidence ? observations(evidence) : {};
  const source = evidence ? { identity: "seeded-defect-lane (actor and observer share one process)", path: "report.json", http_status: null,
    response_sha256: createHash("sha256").update(JSON.stringify(evidence)).digest("hex") } : null;
  return {
    format: "campaign-oracle-observations/v1", contract_id: id, scenario_id: id.toLowerCase(), mode, pair_checks: [], ...extra,
    observations: contracts[id].checks.map(({ surface, evidence: name }) => {
      const value = observed[surface]?.[name] ?? null;
      return value === null
        ? { surface, evidence: name, available: false, reason: evidence ? UNOBSERVED[name] ?? "The lane does not observe this evidence" : unavailable, source: null }
        : { surface, evidence: name, available: true, value, source };
    }),
  };
}
function keep(path, value) {
  mkdirSync(resolve(out, path, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(resolve(out, path), JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
}
const NO_MODEL = "The seeded-defect lane has no network by design, so no model-driven actor can run in it";
for (const id of Object.keys(contracts)) {
  const scenario = id.toLowerCase();
  // The product as built is the healthy baseline; that is the run the contract is judged on.
  keep(`campaign/${scenario}/scripted/oracle-observations.json`,
    observationFile(id, "scripted", baseline.evidence, `The healthy baseline was inconclusive: ${String(baseline.error ?? "a baseline check failed").slice(0, 300)}`));
  keep(`campaign/${scenario}/scripted/run-record.json`, { contract_id: id, scenario_id: scenario, mode: "scripted", driver: "seeded-defect-lane",
    status: baseline.evidence ? "completed" : "infrastructure-failure", reason: baseline.evidence ? null : "The isolated lane could not run the healthy baseline" });
  keep(`campaign/${scenario}/model-driven/oracle-observations.json`, observationFile(id, "model-driven", null, NO_MODEL));
  keep(`campaign/${scenario}/model-driven/run-record.json`, { contract_id: id, scenario_id: scenario, mode: "model-driven", driver: "seeded-defect-lane",
    status: "incomplete", reason: NO_MODEL });
  // Seeded builds are deliberately faulty. Their observations carry another file name and the mutation they hold.
  for (const seeded of runs.filter((r) => r.evidence)) {
    keep(`seeded/${seeded.mutation}/${scenario}/scripted/seeded-oracle-observations.json`,
      observationFile(id, "scripted", seeded.evidence, "", { scenario_id: `${scenario}-seeded-${seeded.mutation}`, seeded_mutation: seeded.mutation }));
  }
}
console.log(`Seeded-defect detection coverage: ${report.detected}/${report.seeded}; evidence: ${out}/report.json`);
if (baseline.disposition !== "pass" || runs.some((r) => r.disposition !== "detected")) process.exitCode = 1;
