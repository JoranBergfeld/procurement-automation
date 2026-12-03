import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";

const root = new URL("../..", import.meta.url);

test("isolated baseline and four independently specified seeded failures", () => {
  const dir = resolve(root.pathname, `.seeded-evidence-test-${randomUUID()}`);
  mkdirSync(dir, { mode: 0o700 });
  try {
    const result = spawnSync(process.execPath, ["tests/seeded-defects/run.mjs", dir], {
      cwd: root, encoding: "utf8", timeout: 120000,
    });
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(readFileSync(resolve(dir, "report.json")));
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
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
