import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { registerCasePartition } from "../../src/storage/case-partition-map.ts";
import { openLocalWorkspace } from "../../src/storage/workspace.ts";
import { createOfficerServer, closeWorkspaceServers } from "../../src/officer-workspace/server.ts";
import { caseProductContext, saveCaseProductContext } from "../../src/officer-workspace/product-data.ts";
import { calculateKpis } from "../../src/officer-workspace/kpis.ts";
import { calculateOutcomes } from "../../src/officer-workspace/outcomes.ts";
import { calculateBusinessCase } from "../../src/officer-workspace/business-case.ts";
import { smeByBidderAsOf, workspaceReportingEvidence } from "../../src/reporting/campaign.ts";
import { evidenceFromObservations, sourceObservations } from "../../src/reporting/fabric-kpis.ts";

const created = "2026-01-01T00:00:00Z";
const early = "2026-01-04T12:00:00Z";
const middle = "2026-01-06T12:00:00Z";
const late = "2026-01-09T00:00:00Z";

function caseRecord(db, reference, context = false) {
  db.prepare("INSERT INTO cases VALUES (?, 'Example need', 'planner', 1, ?)").run(reference, created);
  if (context) saveCaseProductContext(db, caseProductContext(db, reference, "planner",
    new URLSearchParams({ procedure_type: "open-procedure" }), undefined, created));
}

function submission(db, action, reference, createdAt, resolvedAt, sme) {
  db.prepare(`INSERT INTO offer_submissions
    (action_id, tender_id, supplier_org, actor_id, offer_version, signed_version, amount_eur, payload,
      evidence_ids_json, request_hash, status, accepted, signature_mode, secondary_confirmation,
      confirmation_within_timeout, acknowledged, reason, created_at, action_kind)
    VALUES (?, ?, 'supplier-one', 'supplier-user', 'v1', 'v1', 123, 'private bid content',
      '[]', 'hash', 'accepted', 1, 'simulated', 'positive', 1, 1, '', ?, 'submit')`)
    .run(action, reference, createdAt);
  db.prepare(`INSERT INTO offer_confirmations (action_id, confirmation_json, resolved_at, tender_id)
    VALUES (?, '{}', ?, ?)`).run(action, resolvedAt, reference);
  db.prepare(`INSERT INTO response_sme_confirmations VALUES
    (?, 'supplier-one', ?, ?, 'self-declaration', 'response', 'supplier-user', ?)`)
    .run(reference, action, sme, created);
}

test("workspace reporting reads only scoped product records and honors evidence cutoffs", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initializeWorkspace(db, "empty");
    caseRecord(db, "ALPHA-42", true);
    caseRecord(db, "BETA-43", true);
    caseRecord(db, "NO-EVIDENCE-44");
    db.prepare(`INSERT INTO notice_events (case_reference, version, type, actor, details, created_at)
      VALUES ('ALPHA-42', 1, 'platform-publication', 'planner', '{}', '2026-01-02T00:00:00Z')`).run();
    const award = db.prepare(`INSERT INTO award_decisions
      (tender_id, award_id, comparison_id, supplier_org, reason, officer, created_at)
      VALUES (?, ?, 'comparison', 'supplier-one', 'decision', 'planner', ?)`);
    award.run("ALPHA-42", "award-alpha-1", "2026-01-02T00:00:00Z");
    award.run("ALPHA-42", "award-alpha-2", "2026-01-05T00:00:00Z");
    award.run("BETA-43", "award-beta-1", "2026-01-02T00:00:00Z");
    const signature = db.prepare("INSERT INTO award_signatures VALUES (?, 'planner', ?)");
    signature.run("award-alpha-1", "2026-01-03T00:00:00Z");
    signature.run("award-alpha-2", "2026-01-08T00:00:00Z");
    signature.run("award-beta-1", "2026-01-03T00:00:00Z");
    const effort = db.prepare(`INSERT INTO effort_reports
      VALUES (?, ?, 'buyer', ?, 'measured', 'case review', 'self-report', 'planner', ?, ?)`);
    effort.run("alpha-effort-1", "ALPHA-42", 1.25, null, "2026-01-02T00:00:00Z");
    effort.run("alpha-effort-2", "ALPHA-42", 2.5, "alpha-effort-1", "2026-01-06T00:00:00Z");
    effort.run("beta-effort", "BETA-43", 99, null, "2026-01-02T00:00:00Z");
    db.prepare("INSERT INTO effort_completeness VALUES (?, 'buyer', 'planner', '2026-01-03T00:00:00Z')")
      .run("ALPHA-42");
    submission(db, "alpha-action-1", "ALPHA-42", "2026-01-02T00:00:00Z", "2026-01-07T00:00:00Z", "yes");
    submission(db, "alpha-action-2", "ALPHA-42", "2026-01-03T00:00:00Z", "2026-01-04T00:00:00Z", "no");
    submission(db, "beta-action", "BETA-43", "2026-01-03T00:00:00Z", "2026-01-04T00:00:00Z", "yes");
    const response = db.prepare("INSERT INTO reporting_response_observations VALUES (?, ?, ?, ?, ?, 'recorded observation')");
    response.run("ALPHA-42", "future-start", "2026-01-09T00:00:00Z", null, "2026-01-03T00:00:00Z");
    response.run("ALPHA-42", "future-submission", "2026-01-02T00:00:00Z",
      "2026-01-07T00:00:00Z", "2026-01-03T00:00:00Z");
    response.run("ALPHA-42", "recorded-late", "2026-01-02T00:00:00Z",
      "2026-01-06T00:00:00Z", "2026-01-07T00:00:00Z");

    const before = workspaceReportingEvidence(db, ["ALPHA-42"], early);
    assert.equal(before.profile, "empty");
    const kpiBefore = calculateKpis(before.units.map((unit) => unit.kpi), early).units[0];
    assert.deepEqual([kpiBefore.buyer.hours, kpiBefore.fullFlow.hours, kpiBefore.publicationToSignature.hours],
      [1.25, 48, 24]);
    assert.equal(kpiBefore.responses.find((item) => item.id === "future-start"), undefined);
    assert.equal(kpiBefore.responses.find((item) => item.id === "future-submission").submitted, false);

    const during = workspaceReportingEvidence(db, ["ALPHA-42"], middle);
    assert.equal(calculateKpis(during.units.map((unit) => unit.kpi), middle).units[0].signature, null,
      "the later unsigned decision must not inherit the earlier signature");
    const competition = (evidence) => calculateOutcomes(evidence).outcomes["open-procedure"]["unknown-buyer-context"].competition;
    assert.deepEqual([competition(during).observedAcceptedBidders, competition(during).sme.observedNo], [1, 1]);

    const after = workspaceReportingEvidence(db, ["ALPHA-42"], late);
    const kpiAfter = calculateKpis(after.units.map((unit) => unit.kpi), late).units[0];
    assert.deepEqual([kpiAfter.buyer.hours, kpiAfter.fullFlow.hours, kpiAfter.publicationToSignature.hours], [2.5, 168, 144]);
    assert.deepEqual([competition(after).observedAcceptedBidders, competition(after).sme.observedYes], [1, 1],
      "the latest acceptance, not latest attempt creation, determines the observed SME status");
    assert.equal(competition(after).exactlyOne, "unknown");
    assert.equal(calculateOutcomes(after).guardrails.incidents.recorded, "unknown");
    const observations = sourceObservations("selected", after.units.map((unit) => unit.kpi));
    const responseStart = observations.find((row) => row.observation_type === "response-started" && row.subject === "recorded-late");
    const responseSubmit = observations.find((row) => row.observation_type === "response-submitted" && row.subject === "recorded-late");
    assert.deepEqual([responseStart.recorded_at, responseSubmit.recorded_at, responseStart.source],
      ["2026-01-07T00:00:00Z", "2026-01-07T00:00:00Z", "recorded observation"]);
    const recomputed = calculateKpis(evidenceFromObservations(observations), early).units[0];
    assert.equal(recomputed.responses.some((item) => item.id === "recorded-late"), false,
      "a late-recorded observation is unavailable in an earlier snapshot");
    const business = calculateBusinessCase(after);
    assert.equal(business.classes[0].buyerEffort.reportedActiveHours, 2.5);
    assert.equal(business.comparison.differenceHours, "unknown");
    assert.equal(business.finance.roi, "unknown");
    assert.doesNotMatch(JSON.stringify({ after, business }), /private bid content|beta-effort|BETA-43/);

    const missing = workspaceReportingEvidence(db, ["NO-EVIDENCE-44"], late);
    const unknown = calculateKpis(missing.units.map((unit) => unit.kpi), late).units[0];
    assert.equal(unknown.buyer.hours, null);
    assert.equal(unknown.signature, null);
    assert.equal(unknown.publicationApplicable, null);
    assert.equal(unknown.unit, "unknown");
    assert.equal(calculateOutcomes(missing).guardrails.checks["restricted-access-disclosure"].complianceAssessment, "unknown");
    assert.equal(calculateBusinessCase(missing).classes[0].buyerEffort.reportedActiveHours, "unknown");
  } finally { db.close(); }
});

test("workspace reporting matches reused offer action IDs within their own cases", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initializeWorkspace(db, "empty");
    caseRecord(db, "ALPHA-42", true);
    caseRecord(db, "BETA-43", true);
    submission(db, "shared-action", "ALPHA-42", "2026-01-02T00:00:00Z", late, "yes");
    submission(db, "shared-action", "BETA-43", "2026-01-02T00:00:00Z", early, "no");

    const evidence = workspaceReportingEvidence(db, ["ALPHA-42", "BETA-43"], middle);
    assert.deepEqual(evidence.units.map((unit) => [unit.kpi.id, unit.acceptedSubmissions.length]),
      [["ALPHA-42", 0], ["BETA-43", 1]]);
    assert.equal(evidence.units[1].acceptedSubmissions[0].sme, "no");
  } finally { db.close(); }
});

test("campaign SME status follows acceptance time even when confirmation order differs", () => {
  const unit = { smeSubmissions: [
    { organisation: "supplier", actionId: "first", submittedAt: created,
      acceptedAt: "2026-01-07T00:00:00Z", status: "yes", provenance: null },
    { organisation: "supplier", actionId: "second", submittedAt: "2026-01-02T00:00:00Z",
      acceptedAt: "2026-01-04T00:00:00Z", status: "no", provenance: null },
  ] };
  assert.equal(smeByBidderAsOf(unit, middle).supplier.status, "no");
  assert.equal(smeByBidderAsOf(unit, late).supplier.status, "yes");
});

test("report access, dataset membership and revocation are scoped to stored assignments", async () => {
  const store = await openLocalWorkspace(":memory:", (db) => initializeWorkspace(db, "empty"));
  await store.run((db) => {
    for (const reference of ["ALPHA-42", "BETA-43", "GAMMA-44"]) caseRecord(db, reference, true);
    const principal = db.prepare(`INSERT INTO workspace_mock_principals
      VALUES (?, 0, 0, 0, 0, 0, 1, 'Procurement.Auditor', '/cases', 'active')`);
    for (const identity of ["reader", "auditor", "other"]) principal.run(identity);
    const permission = db.prepare("INSERT INTO workspace_case_permissions VALUES (?, ?, ?, ?)");
    permission.run("reader", "*", "reporting-kpis", "active");
    permission.run("reader", "BETA-43", "reporting-kpis", "revoked");
    for (const item of ["reporting-outcomes", "reporting-business-case", "reporting-records"])
      permission.run("reader", "ALPHA-42", item, "active");
    permission.run("auditor", "*", "reporting-kpis", "active");
    permission.run("auditor", "ALPHA-42", "reporting-audit", "active");
    db.prepare("INSERT INTO reporting_datasets VALUES ('ANALYSIS-42', 'operational', 'selected cases', ?)")
      .run(created);
    const member = db.prepare("INSERT INTO reporting_dataset_cases VALUES ('ANALYSIS-42', ?)");
    member.run("ALPHA-42");
    member.run("BETA-43");
    db.prepare(`INSERT INTO reporting_dataset_unavailable_items
      VALUES ('ANALYSIS-42', 'MISSING-ITEM', 'open-procedure', 'procedure', 'No initiation evidence', ?)`).run(created);
  });
  const server = createOfficerServer(store, undefined, { keyRequired: false, syntheticHarness: true });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = (path, identity) => fetch(base + path, {
      headers: identity ? { cookie: `mock_session=${identity}` } : {},
    });
    assert.equal((await get("/reporting/kpis")).status, 401);
    assert.equal((await get("/reporting/kpis", "other")).status, 403);
    assert.equal((await get("/reporting/kpis", "programme-owner")).status, 401);
    assert.equal((await get("/reporting/kpis/not-configured", "reader")).status, 404);
    assert.equal((await get("/reporting/kpis/ANALYSIS-42?case=GAMMA-44", "reader")).status, 404);
    assert.equal((await get("/reporting/kpis/ANALYSIS-42?case=BETA-43", "reader")).status, 403);
    const report = await (await get("/reporting/kpis/ANALYSIS-42", "reader")).json();
    assert.deepEqual(report.units.map((unit) => unit.id), ["ALPHA-42"]);
    assert.equal(report.dataset.source_kind, "operational");
    assert.equal(report.selectionBasis, "current-authorized-case-membership");
    assert.match(report.provenanceNote, /current configuration/);
    assert.deepEqual([report.datasetCoverage.configuredItems, report.datasetCoverage.includedCases,
      report.datasetCoverage.status], [2, 1, "incomplete"]);
    assert.equal(report.datasetCoverage.unavailableItems[0].item_reference, "MISSING-ITEM");
    const unavailable = await (await get("/reporting/kpis/ANALYSIS-42?case=MISSING-ITEM", "reader")).json();
    assert.deepEqual(unavailable.units, []);
    assert.equal(unavailable.datasetCoverage.status, "incomplete");

    assert.equal((await get("/reporting/views/kpis/ANALYSIS-42/audit-export", "reader")).status, 403);
    assert.equal((await get("/reporting/views/kpis/ANALYSIS-42/audit-export?case=BETA-43", "auditor")).status, 403);
    const audit = await (await get("/reporting/views/kpis/ANALYSIS-42/audit-export", "auditor")).json();
    assert.deepEqual(audit.evidence["source-observation-population"].case_ids, ["ALPHA-42"]);
    assert.equal((await get("/measurement/effort?case=ALPHA-42", "reader")).status, 200);
    assert.equal((await get("/measurement/effort?case=BETA-43", "reader")).status, 403);
    assert.equal((await get("/measurement/cases/ALPHA-42/context", "reader")).status, 200);
    assert.equal((await get("/measurement/cases/BETA-43/context", "reader")).status, 403);
    assert.equal((await get("/review-applications?case=ALPHA-42", "reader")).status, 200);
    assert.equal((await get("/review-applications?case=BETA-43", "reader")).status, 403);
    assert.equal((await fetch(base + "/review-applications/coverage", { method: "POST",
      headers: { cookie: "mock_session=reader", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ case: "ALPHA-42", challengeable: "yes", complete: "yes" }),
    })).status, 403);
    assert.equal((await get("/reporting/outcomes?as_of=bad", "reader")).status, 400);
    assert.equal((await get("/reporting/outcomes?case=BETA-43", "reader")).status, 403);
    assert.equal((await get("/reporting/business-case/audit?case=ALPHA-42", "reader")).status, 403);
    const outcome = await (await get("/reporting/outcomes?case=ALPHA-42", "reader")).json();
    assert.equal(outcome.provenance, undefined);
    assert.equal(outcome.guardrails.incidents.confirmed, "unknown");

    await store.run((db) => {
      const revoke = db.prepare("INSERT INTO workspace_case_permissions VALUES ('reader', ?, 'reporting-kpis', 'revoked')");
      revoke.run("ALPHA-42");
      revoke.run("MISSING-ITEM");
    });
    assert.equal((await get("/reporting/kpis/ANALYSIS-42?case=ALPHA-42", "reader")).status, 403);
    assert.equal((await get("/reporting/kpis/ANALYSIS-42?case=MISSING-ITEM", "reader")).status, 403);
    assert.equal((await get("/reporting/kpis/ANALYSIS-42", "reader")).status, 403);
  } finally { await closeWorkspaceServers(store, [server]); }
});

test("reporting refuses mapped cases after checking the reader's current assignment", async () => {
  const store = await openLocalWorkspace(":memory:", (db) => initializeWorkspace(db, "empty"));
  await store.run((db) => {
    caseRecord(db, "ALPHA-42", true);
    db.prepare(`INSERT INTO workspace_mock_principals
      VALUES ('reader', 0, 0, 0, 0, 0, 1, 'Procurement.Auditor', '/cases', 'active')`).run();
    db.prepare(`INSERT INTO workspace_mock_principals
      VALUES ('other', 0, 0, 0, 0, 0, 1, 'Procurement.Auditor', '/cases', 'active')`).run();
    db.prepare("INSERT INTO workspace_case_permissions VALUES ('reader', '*', 'reporting-kpis', 'active')").run();
    db.prepare("INSERT INTO reporting_datasets VALUES ('ANALYSIS-42', 'operational', 'selected cases', ?)").run(created);
    db.prepare("INSERT INTO reporting_dataset_cases VALUES ('ANALYSIS-42', 'ALPHA-42')").run();
    registerCasePartition(db, "ALPHA-42", "planner");
  });
  const server = createOfficerServer(store, undefined, { keyRequired: false, syntheticHarness: true });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = (path, identity = "reader") => fetch(base + path, { headers: { cookie: `mock_session=${identity}` } });
    const report = await get("/reporting/kpis/ANALYSIS-42");
    assert.equal(report.status, 409);
    assert.deepEqual(await report.json(), { status: "case-partition-not-routed" });
    assert.equal((await get("/reporting/kpis/ANALYSIS-42?case=ALPHA-42", "other")).status, 403);
    assert.equal((await get("/reporting/kpis/ANALYSIS-42?case=ALPHA-42", "unknown")).status, 401);
    await store.run((db) => db.prepare(`UPDATE workspace_case_permissions SET status = 'revoked'
      WHERE identity = 'reader' AND case_reference = '*' AND permission = 'reporting-kpis'`).run());
    assert.equal((await get("/reporting/kpis/ANALYSIS-42?case=ALPHA-42")).status, 403);
  } finally { await closeWorkspaceServers(store, [server]); }
});

test("the dispute register includes only currently authorized reporting cases", async () => {
  const store = await openLocalWorkspace(":memory:", (db) => initializeWorkspace(db, "empty"));
  await store.run((db) => {
    for (const reference of ["ALPHA-42", "BETA-43"]) caseRecord(db, reference, true);
    db.prepare(`INSERT INTO workspace_mock_principals
      VALUES ('reader', 0, 0, 0, 0, 0, 1, 'Procurement.Auditor', '/cases', 'active')`).run();
    db.prepare("INSERT INTO workspace_case_permissions VALUES ('reader', 'ALPHA-42', 'reporting-outcomes', 'active')").run();
    const application = db.prepare(`INSERT INTO review_application_events
      (id, case_reference, review_reference, filed_on, applicant_role, decision, status, outcome,
        evidence_request_ids_json, actor, recorded_at, action)
      VALUES (?, ?, ?, '2026-01-02', 'supplier', 'award', 'pending', 'pending', '[]', 'planner', ?, 'created')`);
    application.run("alpha-review", "ALPHA-42", "ALPHA-REVIEW", created);
    application.run("beta-review-1", "BETA-43", "BETA-REVIEW-1", created);
    application.run("beta-review-2", "BETA-43", "BETA-REVIEW-2", created);
    const coverage = db.prepare(`INSERT INTO review_application_coverage_events
      (case_reference, challengeable, complete, actor, recorded_at) VALUES (?, 'yes', 'yes', 'planner', ?)`);
    coverage.run("ALPHA-42", created);
    coverage.run("BETA-43", created);
  });
  const server = createOfficerServer(store, undefined, { keyRequired: false, syntheticHarness: true });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = (path) => fetch(base + path, { headers: { cookie: "mock_session=reader" } });
    const response = await get("/reporting/outcomes");
    assert.equal(response.status, 200);
    const report = await response.json();
    assert.equal(report.disputeRegister.population, 1);
    assert.equal(report.disputeRegister.observedApplications, 1);
    assert.equal(report.disputeRegister.applications, 1);
    assert.equal((await get("/reporting/outcomes?case=BETA-43")).status, 403);
    await store.run((db) => db.prepare(`UPDATE workspace_case_permissions SET status = 'revoked'
      WHERE identity = 'reader' AND case_reference = 'ALPHA-42' AND permission = 'reporting-outcomes'`).run());
    assert.equal((await get("/reporting/outcomes")).status, 403);
  } finally { await closeWorkspaceServers(store, [server]); }
});

test("synthetic reporting evidence requires an explicit profile and one-time seeds preserve revocations", () => {
  for (const profile of ["empty", "synthetic", "test"]) {
    const db = new DatabaseSync(":memory:");
    try {
      const start = Date.now();
      initializeWorkspace(db, profile);
      const end = Date.now();
      const dataset = db.prepare("SELECT * FROM reporting_datasets WHERE id = 'KPI-002'").get();
      if (profile === "empty") {
        assert.equal(dataset, undefined);
        assert.equal(db.prepare("SELECT COUNT(*) AS n FROM reporting_response_observations").get().n, 0);
        continue;
      }
      assert.equal(dataset.source_kind, "synthetic");
      assert.ok(Date.parse(dataset.recorded_at) >= start && Date.parse(dataset.recorded_at) <= end);
      assert.equal(db.prepare("SELECT 1 FROM cases WHERE reference = 'KPI002-OPEN-D'").get(), undefined,
        "publication is not evidence of a case initiation");
      assert.equal(db.prepare(`SELECT workflow FROM reporting_dataset_unavailable_items
        WHERE dataset_id = 'KPI-002' AND item_reference = 'KPI002-OPEN-D'`).get().workflow, "open-procedure");
      const evidence = workspaceReportingEvidence(db, ["KPI002-OPEN-A"], late);
      assert.equal(evidence.profile, "synthetic-or-test");
      assert.ok(evidence.units[0].responseSources.every((source) => /synthetic/.test(source.source)));
      db.prepare(`UPDATE workspace_case_permissions SET status = 'revoked'
        WHERE identity = 'ops-kpi-reader-001' AND case_reference = '*' AND permission = 'reporting-kpis'`).run();
      initializeWorkspace(db, profile);
      assert.equal(db.prepare(`SELECT status FROM workspace_case_permissions
        WHERE identity = 'ops-kpi-reader-001' AND case_reference = '*' AND permission = 'reporting-kpis'`).get().status, "revoked");
      assert.throws(() => initializeWorkspace(db, "empty"), /requires the synthetic or test profile/);
    } finally { db.close(); }
  }
});

test("legacy reporting snapshots are synthetic-only and respect reporting assignments", async () => {
  for (const profile of ["empty", "minimal", "test"]) {
    const store = await openLocalWorkspace(":memory:", (db) =>
      initializeWorkspace(db, profile === "minimal" ? { fixtures: false } : profile));
    await store.run((db) => {
      db.prepare(`INSERT INTO workspace_mock_principals
        VALUES ('snapshot-reader', 0, 0, 0, 0, 0, 1, 'Procurement.Auditor', '/cases', 'active')`).run();
      db.prepare(`INSERT INTO workspace_mock_principals
        VALUES ('snapshot-other', 0, 0, 0, 0, 0, 1, 'Procurement.Auditor', '/cases', 'active')`).run();
      db.prepare("INSERT INTO workspace_case_permissions VALUES ('snapshot-reader', '*', 'reporting-kpis', 'active')").run();
    });
    const server = createOfficerServer(store, undefined, { keyRequired: false, syntheticHarness: true });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const path = "/campaign/reporting/contract-views/KPI-001/kpi-view";
      const get = (identity, suffix = "") => fetch(base + path + suffix, {
        headers: identity ? { cookie: `mock_session=${identity}` } : {},
      });
      if (profile !== "test") {
        assert.equal((await get("snapshot-reader")).status, 404);
        continue;
      }
      assert.equal((await get()).status, 401);
      assert.equal((await get("snapshot-other")).status, 403);
      const response = await get("snapshot-reader");
      assert.equal(response.status, 200);
      const report = await response.json();
      assert.equal(report.scope, "synthetic-local-only");
      assert.ok(report.evidence["workflow-rollups"]);
      assert.equal((await get("snapshot-reader", "?as_of=bad")).status, 400);
      assert.equal((await get("snapshot-reader", "?as_of=2026-03-01T00:00:00Z")).status, 400);
      assert.equal((await get("snapshot-reader", "?case=KPI001-OPEN-A")).status, 400);
      assert.equal((await fetch(base + "/campaign/reporting/outcomes", {
        headers: { cookie: "mock_session=snapshot-reader" },
      })).status, 403);
      assert.equal((await fetch(base + "/campaign/reporting/business-case/VALUE-999", {
        headers: { cookie: "mock_session=snapshot-reader" },
      })).status, 404);
      assert.equal((await fetch(base + path, { method: "POST", headers: { cookie: "mock_session=snapshot-reader" } })).status, 405);
      const auditPath = "/campaign/reporting/contract-views/KPI-001/audit-export";
      const audit = () => fetch(base + auditPath, { headers: { cookie: "mock_session=snapshot-reader" } });
      assert.equal((await audit()).status, 403);
      await store.run((db) => {
        db.prepare("INSERT INTO workspace_case_permissions VALUES ('snapshot-reader', '*', 'reporting-audit', 'active')").run();
        db.prepare("INSERT INTO workspace_case_permissions VALUES ('snapshot-other', 'KPI001-OPEN-A', 'reporting-kpis', 'active')").run();
      });
      assert.equal((await audit()).status, 200);
      assert.equal((await get("snapshot-other")).status, 403, "one case assignment cannot authorize a whole snapshot");
      await store.run((db) => db.prepare(
        "INSERT INTO workspace_case_permissions VALUES ('snapshot-reader', 'KPI001-OPEN-A', 'reporting-audit', 'revoked')",
      ).run());
      assert.equal((await audit()).status, 403);
      assert.equal((await get("snapshot-reader")).status, 200);
      await store.run((db) => db.prepare(
        "DELETE FROM reporting_dataset_cases WHERE dataset_id = 'KPI-001' AND case_reference = 'KPI001-OPEN-A'",
      ).run());
      assert.equal((await get("snapshot-reader")).status, 409);
      await store.run((db) => {
        db.prepare("INSERT INTO reporting_dataset_cases VALUES ('KPI-001', 'KPI001-OPEN-A')").run();
        db.prepare("UPDATE cases SET creator = 'planner' WHERE reference = 'KPI001-OPEN-A'").run();
      });
      assert.equal((await get("snapshot-reader")).status, 409, "a colliding case cannot be read as a fixture");
      await store.run((db) => {
        db.prepare("UPDATE cases SET creator = 'synthetic-reporting-seed' WHERE reference = 'KPI001-OPEN-A'").run();
        db.prepare("INSERT INTO workspace_case_permissions VALUES ('snapshot-reader', 'KPI001-OPEN-A', 'reporting-kpis', 'revoked')").run();
      });
      assert.equal((await get("snapshot-reader")).status, 403);
    } finally { await closeWorkspaceServers(store, [server]); }
  }
});

test("enabling synthetic seeds never adopts or overwrites a pre-existing similarly named case", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initializeWorkspace(db, "empty");
    caseRecord(db, "KPI001-OPEN-A");
    initializeWorkspace(db, "synthetic");
    assert.equal(db.prepare("SELECT creator FROM cases WHERE reference = 'KPI001-OPEN-A'").get().creator, "planner");
    assert.equal(db.prepare(`SELECT 1 FROM reporting_dataset_cases
      WHERE dataset_id = 'KPI-001' AND case_reference = 'KPI001-OPEN-A'`).get(), undefined);
    assert.match(db.prepare(`SELECT reason FROM reporting_dataset_unavailable_items
      WHERE dataset_id = 'KPI-001' AND item_reference = 'KPI001-OPEN-A'`).get().reason, /already existed/);
    assert.equal(db.prepare("SELECT 1 FROM effort_reports WHERE case_reference = 'KPI001-OPEN-A'").get(), undefined);
    const data = workspaceReportingEvidence(db, ["KPI001-OPEN-A"], late);
    assert.equal(calculateKpis(data.units.map((unit) => unit.kpi), late).units[0].buyer.hours, null);
  } finally { db.close(); }
});

test("the unavailable-item migration upgrades older seeded reporting datasets once", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initializeWorkspace(db, "test");
    db.prepare("DELETE FROM reporting_dataset_unavailable_items").run();
    db.prepare("DELETE FROM synthetic_seed_migrations WHERE version = 'reporting-unavailable-v1'").run();
    assert.ok(db.prepare("SELECT 1 FROM synthetic_seed_migrations WHERE version = 'reporting-v1'").get());
    initializeWorkspace(db, "test");
    assert.ok(db.prepare(`SELECT 1 FROM reporting_dataset_unavailable_items
      WHERE dataset_id = 'KPI-002' AND item_reference = 'KPI002-OPEN-D'`).get());
    db.prepare("DELETE FROM reporting_dataset_unavailable_items WHERE dataset_id = 'KPI-002'").run();
    initializeWorkspace(db, "test");
    assert.equal(db.prepare("SELECT 1 FROM reporting_dataset_unavailable_items WHERE dataset_id = 'KPI-002'").get(), undefined);
  } finally { db.close(); }
});

test("the separate gateway audit migration upgrades previously initialized synthetic workspaces once", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initializeWorkspace(db, "test");
    db.prepare("DELETE FROM gateway_audit_assignments").run();
    db.prepare("DELETE FROM synthetic_seed_migrations WHERE version = 'gateway-audit-assignments-v1'").run();
    assert.ok(db.prepare("SELECT 1 FROM synthetic_seed_migrations WHERE version = 'workspace-principals-v1'").get());
    initializeWorkspace(db, "test");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM gateway_audit_assignments").get().n, 2);
    db.prepare("UPDATE gateway_audit_assignments SET status = 'revoked' WHERE view = 'client-routes'").run();
    initializeWorkspace(db, "test");
    assert.equal(db.prepare("SELECT status FROM gateway_audit_assignments WHERE view = 'client-routes'").get().status, "revoked");
  } finally { db.close(); }
});
