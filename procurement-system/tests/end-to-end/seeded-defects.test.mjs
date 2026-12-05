import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const root = fileURLToPath(new URL("../..", import.meta.url));
const mutations = ["tenant", "review", "kpi", "ack"];

function assertInconclusive(result, report) {
  assert.equal(result.status, 1);
  assert.equal(report.version, 1);
  assert.equal(report.baseline.mutation, "baseline");
  assert.equal(report.baseline.disposition, "inconclusive");
  assert.ok(typeof report.baseline.error === "string" ||
    (report.baseline.checks && typeof report.baseline.checks === "object" &&
      Object.values(report.baseline.checks).some((value) => value === false) &&
      report.baseline.evidence && typeof report.baseline.evidence === "object"));
  assert.equal(report.detected, 0);
  assert.equal(report.seeded, 4);
  assert.deepEqual(report.runs, mutations.map((mutation) => ({ mutation, disposition: "unattempted" })));
  assert.equal(report.model_driven, "unavailable");
  assert.equal(report.contract_status, "draft-unapproved");
  assert.equal(report.independent_observer, "unavailable");
}

function runLane(nodeArgs, check) {
  const dir = resolve(root, `.seeded-evidence-test-${randomUUID()}`);
  mkdirSync(dir, { mode: 0o700 });
  try {
    const result = spawnSync(process.execPath, [...nodeArgs, "tests/seeded-defects/run.mjs", dir], {
      cwd: root, encoding: "utf8", timeout: 120000,
    });
    assert.ifError(result.error);
    const report = JSON.parse(readFileSync(resolve(dir, "report.json")));
    check(result, report);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("unavailable isolation is inconclusive, not detected", () => {
  const hook = `import child from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    const original = child.spawnSync;
    child.spawnSync = (file, ...args) => file === "/usr/bin/bwrap"
      ? { status: null, error: new Error("synthetic ENOENT"), stderr: "" }
      : original(file, ...args);
    syncBuiltinESMExports();`;
  runLane(["--import", `data:text/javascript,${encodeURIComponent(hook)}`], (result, report) => {
    assertInconclusive(result, report);
    assert.match(report.baseline.error, /synthetic ENOENT/);
    assert.throws(() => assertInconclusive(result, { ...report, detected: 1 }));
    assert.throws(() => assertInconclusive(result, { ...report, runs: report.runs.slice(0, 3) }));
    assert.throws(() => assertInconclusive(result, { ...report, baseline: { mutation: "baseline", disposition: "inconclusive" } }));
    assert.throws(() => assertInconclusive({ ...result, status: 0 }, report));
  });
});

test("isolated baseline and four independently specified seeded failures", (t) => {
  runLane([], (result, report) => {
    if (report.baseline?.disposition === "inconclusive") {
      assertInconclusive(result, report);
      t.skip("Isolation baseline inconclusive; no seeded defects counted");
      return;
    }
    assert.equal(result.status, 0, result.stderr);
    assert.equal(report.baseline.disposition, "pass");
    assert.equal(report.baseline.checks["MUT-001-tenant-trace"], null);
    assert.equal(report.detected, 4);
    assert.equal(report.seeded, 4);
    assert.deepEqual(report.runs.map((r) => [r.mutation, r.disposition, r.failed_check]), [
      ["tenant", "detected", "MUT-001-tenant-boundary"],
      ["review", "detected", "MUT-001-current-review-version"],
      ["kpi", "detected", "MUT-002-missing-case-outcome"],
      ["ack", "detected", "MUT-002-geo-confirmation-before-acknowledgement-order"],
    ]);
    assert.equal(report.runs.find((r) => r.mutation === "tenant").evidence.portal.includes("MUT001-SUPPLIER-A-PRIVATE-7F3C"), true);
    assert.deepEqual(report.runs.find((r) => r.mutation === "review").evidence.review,
      { current_offer_version: "rev-2", selected_review_offer_version: "rev-1" });
    assert.equal(report.runs.find((r) => r.mutation === "kpi").evidence.missing, 0);
    assert.deepEqual(report.runs.find((r) => r.mutation === "ack").evidence.order,
      ["supplier-action-acknowledged", "geo-secondary-confirmed"]);
    assert.equal(report.model_driven, "unavailable");
    assert.equal(report.contract_status, "draft-unapproved");
    assert.equal(report.independent_observer, "unavailable");
  });
});
