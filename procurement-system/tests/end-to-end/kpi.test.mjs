import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { calculateKpis } from "../../src/officer-workspace/kpis.ts";
import { syntheticKpiEvidence } from "../../src/campaign/fixtures/reporting.ts";

const asOf = "2026-03-01T00:00:00Z";
async function serverAddress(server) {
  const [chunk] = await Promise.race([
    once(server.stdout, "data"),
    once(server, "exit").then(([code]) => { throw new Error(`Workspace exited before startup: ${code}`); }),
  ]);
  return `http://127.0.0.1:${JSON.parse(chunk.toString()).port}`;
}
async function stopServer(server) {
  if (server.exitCode === null && server.signalCode === null) {
    const closed = once(server, "close");
    server.kill();
    await closed;
  }
}
test("independently worked complete synthetic populations reconcile by workflow", () => {
  const report = calculateKpis(syntheticKpiEvidence("KPI-001"), asOf);
  const open = report.workflows["open-procedure"];
  const restricted = report.workflows["restricted-procedure"];
  assert.deepEqual([open.units, open.buyer.observed, open.buyer.totalHours, open.buyer.meanHours,
    open.supplier.started, open.supplier.observed, open.supplier.totalHours, open.supplier.meanHours],
  [2, 2, 4.5, 2.25, 2, 2, 5, 2.5]);
  assert.deepEqual([open.fullFlow.durations, open.fullFlow.mean, open.fullFlow.median,
    open.publicationToSignature.durations, open.publicationToSignature.mean, open.publicationToSignature.median],
  [[72, 84], 78, 78, [36, 48], 42, 42]);
  assert.deepEqual([restricted.units, restricted.buyer.totalHours, restricted.buyer.meanHours,
    restricted.supplier.totalHours, restricted.supplier.meanHours], [2, 6, 3, 4, 2]);
  assert.deepEqual([restricted.fullFlow.durations, restricted.fullFlow.mean, restricted.fullFlow.median,
    restricted.publicationToSignature.durations, restricted.publicationToSignature.mean, restricted.publicationToSignature.median],
  [[60, 78], 69, 69, [36, 72], 54, 54]);
});

test("missing and inapplicable observations remain unknown, with distinct denominators", () => {
  const report = calculateKpis(syntheticKpiEvidence("KPI-002"), asOf);
  const open = report.workflows["open-procedure"], below = report.workflows["below-threshold"];
  assert.deepEqual([open.units, open.buyer.observed, open.buyer.missing, open.buyer.coverage,
    open.buyer.totalHours, open.buyer.meanHours], [3, 2, 1, 2 / 3, 4, 2]);
  assert.deepEqual([open.supplier.started, open.supplier.observed, open.supplier.missing,
    open.supplier.submitted, open.supplier.unsubmitted, open.supplier.totalHours], [3, 2, 1, 2, 1, 4]);
  assert.deepEqual([open.fullFlow.durations, open.fullFlow.missingInitiation, open.fullFlow.mean,
    open.publicationToSignature.durations, open.publicationToSignature.mean, open.publicationToSignature.median],
  [[72, 84], 1, 78, [48, 48, 60], 52, 48]);
  assert.deepEqual([below.supplier.started, below.supplier.coverage, below.supplier.totalHours,
    below.fullFlow.durations, below.publicationToSignature.durations, below.publicationToSignature.notApplicable],
  [0, null, null, [24], [], 1]);
  const missing = report.units.find((u) => u.id === "KPI002-OPEN-B");
  assert.equal(missing.buyer.hours, null);
  assert.equal(missing.responses[0].effort.hours, null);
  const noStart = report.units.find((u) => u.id === "KPI002-OPEN-D");
  assert.equal(noStart.fullFlow.hours, null);
  assert.equal(noStart.publicationToSignature.hours, 48);
  assert.equal(report.units.find((u) => u.id === "KPI002-BELOW-THRESHOLD").publicationToSignature.hours, null);
});

test("as-of corrections, estimates, call-off units, provenance and invalid timing", () => {
  const data = syntheticKpiEvidence("KPI-001");
  const unit = data[0];
  unit.unit = "call-off";
  unit.effort.push({ id: "correction", subject: "buyer", hours: 2, kind: "stubbed-estimate",
    source: "synthetic correction", recordedAt: "2026-02-01T00:00:00Z", supersedes: unit.effort[0].id });
  let report = calculateKpis(data, "2026-01-31T23:59:59Z");
  assert.equal(report.workflows["open-procedure / call-off"].buyer.totalHours, 2);
  report = calculateKpis(data, asOf);
  assert.equal(report.workflows["open-procedure / call-off"].buyer.totalHours, 2.5);
  assert.equal(report.workflows["open-procedure / call-off"].buyer.estimatedHours, 2);
  assert.equal(report.workflows["open-procedure / call-off"].buyer.measuredHours, 0.5);
  assert.equal(report.units[0].buyer.reports.find((r) => r.id === "correction").source, "synthetic correction");
  assert.equal(report.units[0].buyer.reports.find((r) => r.id === "correction").supersedes, unit.effort[0].id);
  assert.equal(report.units[0].buyer.reports.find((r) => r.id === unit.effort[0].id).active, false);
  unit.signatures[0].instant = "2026-01-01T00:00:00Z";
  report = calculateKpis(data, asOf);
  assert.equal(report.units[0].fullFlow.hours, null);
  assert.equal(report.units[0].fullFlow.status, "invalid-order");
});

test("incomplete reports, unavailable dates, and correction history do not manufacture observations", () => {
  const data = syntheticKpiEvidence("KPI-001");
  data[0].buyerEffortCompleteAt = "2026-02-01T00:00:00Z";
  data[0].signatureCompleteAt = "2026-02-01T00:00:00Z";
  data[1].publications = [];
  data[2].publicationApplicable = null;
  const old = calculateKpis(data, "2026-01-31T23:59:59Z");
  assert.equal(old.units[0].buyer.status, "partial");
  assert.equal(old.units[0].buyer.hours, null);
  assert.equal(old.units[0].fullFlow.hours, null);
  assert.equal(old.units[0].signatureCompleteAt, null);
  assert.equal(old.workflows["open-procedure"].buyer.partial, 1);
  assert.equal(old.workflows["open-procedure"].publicationToSignature.missingPublication, 1);
  assert.equal(old.workflows["restricted-procedure"].publicationToSignature.unknownApplicability, 1);
  assert.equal(calculateKpis(data, asOf).units[0].fullFlow.hours, 72);
  data[0].effort.push({ id: "bad", subject: "buyer", hours: -1, kind: "measured",
    source: "synthetic", recordedAt: "2026-02-01T00:00:00Z" });
  assert.throws(() => calculateKpis(data, asOf), /Invalid effort/);
});

test("explicit zero and multiple signature and publication events retain their meaning", () => {
  const data = syntheticKpiEvidence("KPI-002").slice(0, 1);
  data[0].effort[0].hours = 0;
  data[0].signatures.unshift({ instant: "2026-01-07T07:00:00Z", recordedAt: "2026-01-07T07:00:00Z", source: "first signature" });
  data[0].publications.push({ instant: "2026-01-07T07:00:00Z", recordedAt: "2026-01-07T07:00:00Z", source: "later publication" });
  const report = calculateKpis(data, asOf);
  assert.equal(report.workflows["open-procedure"].buyer.observed, 1);
  assert.equal(report.workflows["open-procedure"].buyer.totalHours, 0);
  assert.equal(report.workflows["open-procedure"].fullFlow.observed, 1);
  assert.equal(report.units[0].fullFlow.hours, 72);
  assert.equal(report.units[0].publicationToSignature.hours, 48);
  assert.equal(report.units[0].signature.source, "synthetic last required signature");
});

test("local reporting surface is restricted and excludes bid content", async () => {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: new URL("../..", import.meta.url), env: { ...process.env, PORT: "0", CASE_DB: ":memory:", WORKSPACE_PROFILE: "test" },
    stdio: ["ignore", "pipe", "inherit"],
  });

  try {
    const base = await serverAddress(server);
    assert.equal((await fetch(`${base}/reporting/kpis/KPI-001`)).status, 401);
    assert.equal((await fetch(`${base}/reporting/kpis/KPI-001`, { headers: { cookie: "mock_session=supplier-case-001" } })).status, 403);
    const response = await fetch(`${base}/reporting/kpis/KPI-001?as_of=2026-03-01T00%3A00%3A00Z`,
      { headers: { cookie: "mock_session=ops-kpi-reader-001" } });
    assert.equal(response.status, 200);
    const text = await response.text(), report = JSON.parse(text);
    assert.equal(report.asOf, "2026-03-01T00:00:00Z");
    assert.equal(report.calculationVersion, "recorded-kpi-v1");
    assert.equal(report.dataset.source_kind, "synthetic");
    assert.equal(report.profile, "synthetic-or-test");
    assert.equal(report.workflows["open-procedure"].buyer.totalHours, null);
    assert.match(report.provenanceNote, /simulated dates/);
    assert.doesNotMatch(text, /SYNTH-CONFIDENTIAL|offer_content|amount_eur/);
    const missing = await (await fetch(`${base}/reporting/kpis/KPI-002?as_of=2026-03-01T00%3A00%3A00Z`,
      { headers: { cookie: "mock_session=ops-kpi-reader-001" } })).json();
    assert.equal(missing.workflows["open-procedure"].buyer.missing, 1);
    assert.equal(missing.workflows["below-threshold"].publicationToSignature.unknownApplicability, 1);
    assert.equal(missing.units.some((unit) => unit.id === "KPI002-OPEN-D"), false);
    assert.deepEqual([missing.datasetCoverage.configuredItems, missing.datasetCoverage.includedCases,
      missing.datasetCoverage.status], [4, 3, "incomplete"]);
    assert.deepEqual(missing.datasetCoverage.unavailableItems.map((item) =>
      [item.item_reference, item.workflow, item.unit_type]), [["KPI002-OPEN-D", "open-procedure", "procedure"]]);
    assert.match(missing.datasetCoverage.unavailableItems[0].reason, /No case initiation was recorded/);
    const unavailable = await fetch(`${base}/reporting/kpis/KPI-002?case=KPI002-OPEN-D&as_of=2026-03-01T00%3A00%3A00Z`,
      { headers: { cookie: "mock_session=ops-kpi-reader-001" } });
    assert.equal(unavailable.status, 200);
    const unavailableReport = await unavailable.json();
    assert.deepEqual(unavailableReport.units, []);
    assert.equal(unavailableReport.datasetCoverage.status, "incomplete");
    const past = await (await fetch(`${base}/reporting/kpis/KPI-002?as_of=2025-01-01T00%3A00%3A00Z`,
      { headers: { cookie: "mock_session=ops-kpi-reader-001" } })).json();
    assert.deepEqual([past.datasetCoverage.configuredItems, past.datasetCoverage.includedCases,
      past.datasetCoverage.withoutCaseEvidenceAtAsOf], [4, 0, 3]);
    assert.equal((await fetch(`${base}/reporting/kpis/KPI-001?as_of=bad`,
      { headers: { cookie: "mock_session=ops-kpi-reader-001" } })).status, 400);
  } finally {
    await stopServer(server);
  }
});

test("malformed as_of is a client error but calculator failures are server errors", async () => {
  const server = spawn(process.execPath, ["--import", "./tests/end-to-end/fixtures/kpi-fault-hook.mjs", "src/officer-workspace/server.ts"], {
    cwd: new URL("../..", import.meta.url), env: { ...process.env, PORT: "0", CASE_DB: ":memory:", WORKSPACE_PROFILE: "test" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let errors = "";
  server.stderr.setEncoding("utf8");
  server.stderr.on("data", (chunk) => { errors += chunk; });
  try {
    const base = await serverAddress(server);
    const options = { headers: { cookie: "mock_session=ops-kpi-reader-001" } };
    const invalid = await fetch(`${base}/reporting/kpis/KPI-001?as_of=bad`, options);
    assert.equal(invalid.status, 400);
    assert.match(await invalid.text(), /offset-qualified as_of/);
    const failed = await fetch(`${base}/reporting/kpis/KPI-001?as_of=2026-03-01T00%3A00%3A00Z`, options);
    assert.equal(failed.status, 500);
    assert.match(await failed.text(), /The operation failed/);
  } finally {
    await stopServer(server);
  }
  // The failure is recorded, but its message is withheld because errors can carry tender content.
  assert.equal(errors.match(/"event":"application\.request\.failed"/g)?.length, 1);
  assert.doesNotMatch(errors, /synthetic calculator failure/);
});
