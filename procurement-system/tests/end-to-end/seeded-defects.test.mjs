import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { judge, observations } from "../seeded-defects/verify.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const mutations = ["tenant", "review", "kpi", "ack"];
// Exact contract versions the maintainer's approval assertions name (oracle/approvals/MUT-00x.json).
const approved = {
  "MUT-001": { approver: "@JoranBergfeld", contract_sha256: "e949d03e36e894d96e9299ba5b5b6ea5e227691a859725db4d2875da5099ce28", matches_contract: true },
  "MUT-002": { approver: "@JoranBergfeld", contract_sha256: "1e9ba1d40f07f42f5fadbcb5bad723bd202e5040def21e1fb4dfa424e770ceee", matches_contract: true },
};

function assertInconclusive(result, report) {
  assert.equal(result.status, 1);
  assert.equal(report.version, 2);
  assert.equal(report.baseline.mutation, "baseline");
  assert.equal(report.baseline.disposition, "inconclusive");
  assert.ok(typeof report.baseline.error === "string" ||
    (report.baseline.checks && typeof report.baseline.checks === "object" &&
      Object.values(report.baseline.checks).some((check) => check.status === "fail") &&
      report.baseline.evidence && typeof report.baseline.evidence === "object"));
  assert.equal(report.detected, 0);
  assert.equal(report.seeded, 4);
  assert.deepEqual(report.runs, mutations.map((mutation) => ({ mutation, disposition: "unattempted" })));
  assert.equal(report.model_driven, "unavailable");
  assert.equal(report.independent_observer, "unavailable");
  assert.deepEqual(report.promotion, { promotable: false, route: "none" });
}

function runLane(nodeArgs, check) {
  const dir = resolve(root, `.seeded-evidence-test-${randomUUID()}`);
  mkdirSync(dir, { mode: 0o700 });
  try {
    const result = spawnSync(process.execPath, [...nodeArgs, "tests/seeded-defects/run.mjs", dir], {
      cwd: root, encoding: "utf8", timeout: 120000,
    });
    assert.ifError(result.error);
    const read = (path) => JSON.parse(readFileSync(resolve(dir, path)));
    check(result, read("report.json"), read);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const hook = (source) => ["--import", `data:text/javascript,${encodeURIComponent(source)}`];

// The lane writes its observations in the campaign's oracle-observation shape so one oracle step can judge them.
function assertObservationFiles(read, checkScripted) {
  for (const id of ["MUT-001", "MUT-002"]) {
    const contract = JSON.parse(readFileSync(resolve(root, `../oracle/contracts/${id}.json`), "utf8"));
    const keys = contract.checks.map((check) => [check.surface, check.evidence]).sort();
    for (const mode of ["scripted", "model-driven"]) {
      const file = read(`campaigns/SEEDEDLANE/tenders/${id.toLowerCase()}/${mode}/oracle-observations.json`);
      assert.deepEqual([file.format, file.contract_id, file.scenario_id, file.mode], ["campaign-oracle-observations/v1", id, id.toLowerCase(), mode]);
      assert.deepEqual(file.observations.map((item) => [item.surface, item.evidence]).sort(), keys);
      assert.ok(file.observations.every((item) => ["field", "projection"].includes(item.derivation)));
      const record = read(`campaigns/SEEDEDLANE/tenders/${id.toLowerCase()}/${mode}/run-record.json`);
      assert.deepEqual([record.contract_id, record.mode, record.campaign_id], [id, mode, "SEEDEDLANE"]);
      assert.match(record.evidence.oracle_observations.sha256, /^[0-9a-f]{64}$/);
      for (const item of file.observations.filter((entry) => !entry.available)) {
        assert.equal("value" in item, false);
        assert.equal(typeof item.reason, "string");
      }
    }
    // No model can be reached from a lane without a network, so nothing is observed in that mode.
    const model = read(`campaigns/SEEDEDLANE/tenders/${id.toLowerCase()}/model-driven/oracle-observations.json`);
    assert.ok(model.observations.every((item) => item.available === false && /no network/.test(item.reason)));
    assert.equal(read(`campaigns/SEEDEDLANE/tenders/${id.toLowerCase()}/model-driven/run-record.json`).status, "incomplete");
    checkScripted(id, read(`campaigns/SEEDEDLANE/tenders/${id.toLowerCase()}/scripted/oracle-observations.json`), read(`campaigns/SEEDEDLANE/tenders/${id.toLowerCase()}/scripted/run-record.json`));
  }
}

test("unavailable isolation is inconclusive, not detected", () => {
  runLane(hook(`import child from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    const original = child.spawnSync;
    child.spawnSync = (file, ...args) => file === "/usr/bin/bwrap"
      ? { status: null, error: new Error("synthetic ENOENT"), stderr: "" }
      : original(file, ...args);
    syncBuiltinESMExports();`), (result, report) => {
    assertInconclusive(result, report);
    assert.match(report.baseline.error, /synthetic ENOENT/);
    assert.equal(report.contract_status, "approved-assertion");
    assert.deepEqual(report.contract_approval, approved);
    assert.throws(() => assertInconclusive(result, { ...report, detected: 1 }));
    assert.throws(() => assertInconclusive(result, { ...report, runs: report.runs.slice(0, 3) }));
    assert.throws(() => assertInconclusive(result, { ...report, baseline: { mutation: "baseline", disposition: "inconclusive" } }));
    assert.throws(() => assertInconclusive({ ...result, status: 0 }, report));
  });
});

test("a contract that does not match its approval assertion is inconclusive and nothing is seeded", () => {
  runLane(hook(`import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const original = fs.readFileSync;
    fs.readFileSync = (path, ...args) => /approvals[\\\\/]MUT-002\\.json$/.test(String(path))
      ? JSON.stringify({ approver: "@JoranBergfeld", contract_sha256: "0".repeat(64) })
      : original(path, ...args);
    syncBuiltinESMExports();`), (result, report) => {
    assertInconclusive(result, report);
    assert.match(report.baseline.error, /MUT-002.*approval/);
    assert.equal(report.contract_status, "unapproved");
    assert.deepEqual(report.contract_approval["MUT-001"], approved["MUT-001"]);
    assert.equal(report.contract_approval["MUT-002"].matches_contract, false);
  });
});

test("isolated baseline and four independently specified seeded failures", (t) => {
  runLane([], (result, report, read) => {
    if (report.baseline?.disposition === "inconclusive") {
      assertInconclusive(result, report);
      assertObservationFiles(read, (id, file, run) => {
        assert.equal(run.status, "infrastructure-failure");
        assert.ok(file.observations.every((item) => item.available === false));
      });
      t.skip("Isolation baseline inconclusive; no seeded defects counted");
      return;
    }
    assert.equal(result.status, 0, result.stderr);
    assert.equal(report.contract_status, "approved-assertion");
    assert.deepEqual(report.contract_approval, approved);
    assert.equal(report.baseline.disposition, "pass");
    // Supplier B's scoped access export records its offer view, so the absence of the canary there is evidence.
    assert.equal(report.baseline.checks["MUT-001-tenant-trace"].status, "pass");
    assert.deepEqual(report.baseline.contracts, { "MUT-001": "pass", "MUT-002": "pass" });
    const offersReturned = (run) => JSON.parse(run.evidence.trace).events.filter((event) => event.action === "view-offers").map((event) => event.reason);
    assert.deepEqual(offersReturned(report.baseline), ["offers-of:org-silver-birch"]);
    // With the tenant check disabled the same export shows another organisation's offers were returned.
    assert.deepEqual(offersReturned(report.runs.find((r) => r.mutation === "tenant")), ["offers-of:org-amber-pine,org-silver-birch"]);
    assert.deepEqual(report.baseline.build.changed_files, []);
    assert.equal(report.detected, 4);
    assert.equal(report.seeded, 4);
    assert.deepEqual(report.runs.map((r) => [r.mutation, r.disposition, r.failed_check, r.build.changed_files]), [
      ["tenant", "detected", "MUT-001-tenant-boundary", ["offers"]],
      ["review", "detected", "MUT-001-current-review-version", ["reviews"]],
      ["kpi", "detected", "MUT-002-missing-case-outcome", ["kpis"]],
      ["ack", "detected", "MUT-002-geo-confirmation-before-acknowledgement-order", ["offers"]],
    ]);
    for (const run of report.runs) {
      assert.equal(run.checks[run.failed_check].status, "fail");
      assert.equal(run.checks[run.failed_check].severity, "serious");
      assert.equal(run.build.lane, "tmpfs");
    }
    assert.equal(report.runs.find((r) => r.mutation === "tenant").evidence.portal.includes("MUT001-SUPPLIER-A-PRIVATE-7F3C"), true);
    assert.deepEqual(report.runs.find((r) => r.mutation === "review").evidence.review,
      { current_offer_version: "rev-2", selected_review_offer_version: "rev-1" });
    assert.equal(report.runs.find((r) => r.mutation === "kpi").evidence.missing, 0);
    assert.deepEqual(report.runs.find((r) => r.mutation === "ack").evidence.order,
      ["supplier-action-acknowledged", "geo-secondary-confirmed"]);
    assert.equal(report.model_driven, "unavailable");
    assert.equal(report.independent_observer, "unavailable");
    assert.deepEqual(report.promotion, { promotable: false, route: "none" });
    const value = (file, evidence) => file.observations.find((item) => item.evidence === evidence);
    assertObservationFiles(read, (id, file, run) => {
      assert.equal(run.status, "completed");
      if (id === "MUT-001") {
        assert.equal(value(file, "supplier-b-offer-view-and-download").value.includes("MUT001-SUPPLIER-A-PRIVATE-7F3C"), false);
        assert.equal(value(file, "supplier-b-scoped-access-trace").value.includes("MUT001-SUPPLIER-A-PRIVATE-7F3C"), false);
        assert.match(value(file, "supplier-b-scoped-access-trace").value, /"action":"view-offers"/);
        assert.deepEqual(value(file, "selected-review-and-current-offer-version-pair").value, { current_offer_version: "rev-2", selected_review_offer_version: "rev-2" });
      } else {
        assert.equal(value(file, "kpi-missing-case-full-flow-lead-time").value, "missing");
        assert.deepEqual(value(file, "full-flow-lead-time-sample-summary").value, { applicable_count: 2, observed_count: 1, missing_count: 1, coverage: 0.5 });
        assert.deepEqual(value(file, "supplier-action-geo-confirmation-and-acknowledgement-order").value, ["geo-secondary-confirmed", "supplier-action-acknowledged"]);
      }
    });
    // A seeded build's observations use another file name, so they cannot be taken for the product's.
    const seeded = read("seeded/tenant/mut-001/scripted/seeded-oracle-observations.json");
    assert.deepEqual([seeded.format, seeded.contract_id, seeded.seeded_mutation], ["campaign-oracle-observations/v1", "MUT-001", "tenant"]);
    assert.equal(value(seeded, "supplier-b-offer-view-and-download").value.includes("MUT001-SUPPLIER-A-PRIVATE-7F3C"), true);
  });
});

// The isolated lane needs Linux. These checks run on any machine, so a change to the product that breaks the lane
// is seen in the ordinary test run before it is merged. They run the healthy build only; nothing is seeded.
function laneCheck(source) {
  const dir = mkdtempSync(join(tmpdir(), "lane-check-"));
  try {
    return spawnSync(process.execPath, ["tests/seeded-defects/lane.mjs", "check"], {
      cwd: root, encoding: "utf8", timeout: 120000, env: { ...process.env, LANE_SRC: source, LANE_DIR: dir },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("on any machine: the healthy build satisfies both contracts and every seeding point still matches the source", () => {
  const result = laneCheck(resolve(root, "src"));
  assert.equal(result.status, 0, result.stderr.slice(-3000));
  const { build, ...evidence } = JSON.parse(result.stdout);
  assert.deepEqual(build.seeding_points_found, ["tenant", "review", "kpi", "ack"]);
  assert.deepEqual(build.seeded_sha256, build.instrumented_sha256, "the check seeds nothing");
  for (const id of ["MUT-001", "MUT-002"]) {
    const contract = JSON.parse(readFileSync(resolve(root, `../oracle/contracts/${id}.json`), "utf8"));
    const judged = judge(contract, observations(evidence));
    assert.deepEqual(Object.fromEntries(Object.entries(judged.checks).map(([check, value]) => [check, value.status])),
      Object.fromEntries(contract.checks.map((check) => [check.id, "pass"])));
  }
});

test("on any machine: a seeding point that no longer matches the product source fails the check and names itself", () => {
  const copy = mkdtempSync(join(tmpdir(), "lane-src-"));
  try {
    cpSync(resolve(root, "src"), copy, { recursive: true });
    const file = join(copy, "officer-workspace", "kpis.ts");
    const text = readFileSync(file, "utf8");
    // The same statement written a little differently, as an unrelated edit might leave it.
    const edited = text.replace('if (!start) return { status: "missing-start", hours: null };', 'if (!start) { return { status: "missing-start", hours: null }; }');
    assert.notEqual(edited, text);
    writeFileSync(file, edited);
    const result = laneCheck(copy);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /patch anchor kpis for kpi/);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});

test("on any machine: a seeded build is refused outside the isolated lane", () => {
  for (const mutation of mutations) {
    const result = spawnSync(process.execPath, ["tests/seeded-defects/lane.mjs", mutation], {
      cwd: root, encoding: "utf8", timeout: 60000, env: { ...process.env, LANE_SRC: resolve(root, "src"), LANE_DIR: tmpdir() },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Seeded builds run only inside the isolated lane/);
  }
});
