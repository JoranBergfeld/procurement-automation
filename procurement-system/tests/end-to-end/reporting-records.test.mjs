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
import { appendSourceRecords, calculateSourceRegisterReport, initSourceRegisters, recordSourceRegister, sourceRegisterReport } from "../../src/reporting/source-registers.ts";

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
      assert.ok(db.prepare("SELECT 1 FROM case_initiation_unobserved WHERE case_reference = 'KPI002-OPEN-D'").get(),
        "publication is not evidence of a case initiation, so the initiation is recorded as unobserved");
      assert.equal(db.prepare(`SELECT 1 FROM reporting_dataset_unavailable_items
        WHERE dataset_id = 'KPI-002' AND item_reference = 'KPI002-OPEN-D'`).get(), undefined);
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

test("recorded source registers are served only to whole-scope reporting assignments", async () => {
  for (const profile of ["empty", "test"]) {
    const store = await openLocalWorkspace(":memory:", (db) => initializeWorkspace(db, profile));
    await store.run((db) => {
      db.prepare(`INSERT INTO workspace_mock_principals
        VALUES ('register-reader', 0, 0, 0, 0, 0, 1, 'Procurement.Auditor', '/cases', 'active')`).run();
      db.prepare(`INSERT INTO workspace_mock_principals
        VALUES ('register-other', 0, 0, 0, 0, 0, 1, 'Procurement.Auditor', '/cases', 'active')`).run();
      db.prepare("INSERT INTO workspace_case_permissions VALUES ('register-reader', '*', 'reporting-outcomes', 'active')").run();
    });
    const server = createOfficerServer(store, undefined, { keyRequired: false, syntheticHarness: true });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const get = (path, identity = "register-reader") => fetch(base + path, {
        headers: identity ? { cookie: `mock_session=${identity}` } : {},
      });
      const path = "/reporting/views/outcomes/synthetic-outcome-registers/kpi-view";
      assert.equal((await get("/campaign/reporting/contract-views/KPI-001/kpi-view")).ok, false, "the legacy adapter is removed");
      if (profile !== "test") {
        assert.equal((await get(path)).status, 404, "registers are seeded only in synthetic profiles");
        continue;
      }
      assert.equal((await get(path, null)).status, 401);
      assert.equal((await get(path, "register-other")).status, 403);
      const response = await get(path);
      assert.equal(response.status, 200);
      const report = await response.json();
      assert.equal(report.scope, "reporting-source-register");
      assert.equal(report.evidence.provenance, undefined);
      assert.equal((await get("/reporting/views/business-case/synthetic-outcome-registers/kpi-view")).status, 404,
        "a register is served only as its own report kind");
      assert.equal((await get("/reporting/kpis/synthetic-outcome-registers")).status, 404, "nor through the case-membership routes");
      const audit = "/reporting/views/outcomes/synthetic-outcome-registers/audit-export";
      assert.equal((await get(audit)).status, 403);
      await store.run((db) => db.prepare(
        "INSERT INTO workspace_case_permissions VALUES ('register-reader', '*', 'reporting-audit', 'active')").run());
      const exported = await get(audit);
      assert.equal(exported.status, 200);
      assert.ok((await exported.json()).evidence.provenance.events.length > 0);
      await store.run((db) => {
        const [reference] = db.prepare(
          "SELECT DISTINCT case_id AS reference FROM reporting_source_records WHERE dataset_id = 'synthetic-outcome-registers' AND case_id IS NOT NULL",
        ).all().map((row) => row.reference);
        db.prepare("INSERT INTO workspace_case_permissions VALUES ('register-reader', ?, 'reporting-outcomes', 'revoked')").run(reference);
      });
      assert.equal((await get(path)).status, 403, "a revoked case assignment withholds the whole register");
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

test("the reporting seed migrations rerun idempotently and keep unobserved initiations as cases", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initializeWorkspace(db, "test");
    const unobserved = () => db.prepare("SELECT COUNT(*) AS n FROM case_initiation_unobserved WHERE case_reference = 'KPI002-OPEN-D'").get().n;
    const unavailable = () => db.prepare(`SELECT COUNT(*) AS n FROM reporting_dataset_unavailable_items
      WHERE dataset_id = 'KPI-002' AND item_reference = 'KPI002-OPEN-D'`).get().n;
    assert.deepEqual([unobserved(), unavailable()], [1, 0]);
    db.prepare(`DELETE FROM synthetic_seed_migrations
      WHERE version IN ('reporting-unavailable-v1', 'reporting-measurement-facts-v1', 'reporting-source-registers-v1')`).run();
    initializeWorkspace(db, "test");
    assert.deepEqual([unobserved(), unavailable()], [1, 0]);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM reporting_source_registers").get().n, 3);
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

test("source registers count a record only once it has occurred and been observed, with linked statuses timed by their observation", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE reporting_datasets (id TEXT PRIMARY KEY); INSERT INTO reporting_datasets VALUES ('T')");
  initSourceRegisters(db);
  const at = (day) => `2026-03-${String(day).padStart(2, "0")}T00:00:00Z`;
  const rec = (kind, id, attributes, occurred, recorded = occurred) => ({ id, kind, caseId: "CASE-T", source: "test",
    version: "1", occurredAt: at(occurred), recordedAt: at(recorded), actorRole: "observer", evidenceRef: null, attributes });
  recordSourceRegister(db, { datasetId: "T", kind: "outcomes", scope: "test", description: "temporal", settings: {}, records: [
    rec("case", "C", { workflow: "w", buyer: "b", competitive: true, challengeable: true, population: "outcome" }, 1),
    // Recorded early as a planned bid, but it only occurs on day 10.
    rec("bid", "BID-FUTURE", { bidder: "F", sme: "yes" }, 10, 2),
    rec("bid", "BID-A", { bidder: "A", sme: "yes" }, 2),
    rec("sme-observation", "SME-A", { bid: "BID-A", sme: "yes" }, 6),
    rec("review", "REV-LATE", { status: "upheld" }, 8, 2),
    rec("recommendation", "REC-A", { outcome: "changed" }, 2),
    rec("recommendation-outcome", "OUT-A", { recommendation: "REC-A", outcome: "changed" }, 7),
  ] }, at(1));
  const view = (day) => sourceRegisterReport(db, "T", at(day), true).outcomes.w.b;
  const early = view(5);
  assert.equal(early.competition.submittedBidders, 1);
  assert.deepEqual(early.competition.sme.observedStatuses, ["unknown"]);
  assert.equal(early.disputes.applications, 0);
  assert.deepEqual([early.agent.pending, early.agent.finalized], [1, 0]);
  const late = view(12);
  assert.equal(late.competition.submittedBidders, 2);
  assert.deepEqual([late.competition.sme.yes, late.competition.sme.unknown], [1, 1]);
  assert.equal(late.disputes.applications, 1);
  assert.deepEqual([late.agent.pending, late.agent.changed], [0, 1]);
  assert.throws(() => sourceRegisterReport(db, "T", "not-a-date", true), /Invalid reporting cutoff/);
});

test("linked observations and efforts count only for their own case, and absent or malformed values never become known, zero or inapplicable", () => {
  const at = "2026-03-01T00:00:00Z";
  const rec = (kind, id, caseId, attributes) => ({ id, kind, caseId, source: "test", version: "1", occurredAt: at, recordedAt: at,
    actorRole: "observer", evidenceRef: null, attributes });
  const outcomeCase = (id, caseId) => rec("case", id, caseId, { workflow: "w", buyer: "b", competitive: true, challengeable: true,
    population: "outcome" });
  // Stored records are calculated directly: writers now refuse the malformed ones, but stored data must still read safely.
  const report = (kind, records) => calculateSourceRegisterReport({ kind, scope: "test", description: "test", settings: {} },
    records, at, true);
  const outcomeRecords = [
    outcomeCase("CASE-A", "A"), outcomeCase("CASE-B", "B"),
    rec("bid", "BID-B", "B", { bidder: "b1", sme: "yes" }),
    // Case A's observation names case B's bid; it must not settle B's SME status.
    rec("sme-observation", "OBS-CROSS", "A", { bid: "BID-B", sme: "yes" }),
    rec("buyer-effort", "EFF-CROSS", "A", { case: "CASE-B", hours: 3 }),
    // Same-case observations without a valid value leave the claim unverified.
    rec("bid", "BID-A1", "A", { bidder: "a1", sme: "yes" }),
    rec("sme-observation", "OBS-EMPTY", "A", { bid: "BID-A1" }),
    rec("bid", "BID-A2", "A", { bidder: "a2", sme: "yes" }),
    rec("sme-observation", "OBS-BAD", "A", { bid: "BID-A2", sme: "maybe" }),
    rec("recommendation", "REC-A", "A", { outcome: "changed" }),
    rec("recommendation-outcome", "OUT-EMPTY", "A", { recommendation: "REC-A" }),
    rec("recommendation", "REC-B", "B", { outcome: "changed" }),
    rec("recommendation-outcome", "OUT-CROSS", "A", { recommendation: "REC-B", outcome: "changed" }),
    // Absent applicability is unknown, not inapplicable.
    rec("case", "CASE-C", "C", { workflow: "w2", buyer: "b", challengeable: true, population: "outcome" }),
    rec("case", "GUARD-D", "D", { workflow: "w", buyer: "b", population: "guardrail" }),
    rec("guardrail-check", "CHECK-D", "D", { rule: "equal-treatment", result: "pass" }),
  ];
  const outcomes = report("outcomes", outcomeRecords);
  const context = outcomes.outcomes.w.b;
  assert.deepEqual([context.competition.sme.yes, context.competition.sme.unknown], [0, 3]);
  assert.deepEqual([context.agent.pending, context.agent.finalized], [2, 0]);
  assert.equal(outcomes.effort.buyer.reported, 0);
  const competition = outcomes.outcomes.w2.b.competition;
  assert.deepEqual([competition.applicable, competition.unknownApplicability, competition.exactlyOneFraction], [0, 1, "unknown"]);
  const check = outcomes.guardrails.checks["equal-treatment"];
  assert.deepEqual([check.applicable, check.unknownApplicability], [0, 1]);

  const valueRecords = [
    rec("case", "V-A", "A", {}), rec("case", "V-B", "B", {}),
    rec("buyer-effort", "VE-CROSS", "A", { case: "B", hours: 7 }),
    rec("buyer-effort", "VE-NULL", "A", { case: "A", hours: null }),
    rec("response", "R-A", "A", { submitted: true }),
    rec("supplier-effort", "SE-TEXT", "A", { response: "R-A", hours: "lots" }),
    rec("programme-cost", "COST", null, { euros: null, description: "unknown cost" }),
    rec("government-spending-avoided", "CASH", null, { euros: "Infinity", description: "not a number" }),
    rec("contract-price", "PRICE", null, { description: "no amount" }),
  ];
  const value = report("business-case", valueRecords);
  assert.deepEqual([value.buyerEffort.reported, value.buyerEffort.reportedActiveHours, value.buyerEffort.coveragePercent],
    [0, "unknown", 0]);
  assert.deepEqual([value.supplierEffort.reported, value.supplierEffort.reportedActiveHours], [0, "unknown"]);
  assert.deepEqual([value.finance.incrementalProgrammeCost, value.finance.evidencedGovernmentSpendingAvoided], ["unknown", "unknown"]);
  assert.deepEqual(value.priceAnalysis.recordedPrices, ["unknown"]);

  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE reporting_datasets (id TEXT PRIMARY KEY); INSERT INTO reporting_datasets VALUES ('O'), ('V')");
  initSourceRegisters(db);
  for (const [kind, invalid] of [["outcomes", outcomeRecords.find((r) => r.id === "OBS-EMPTY")],
    ["outcomes", outcomeRecords.find((r) => r.id === "CASE-C")], ["outcomes", outcomeRecords.find((r) => r.id === "CHECK-D")],
    ["business-case", valueRecords.find((r) => r.id === "VE-NULL")], ["business-case", valueRecords.find((r) => r.id === "CASH")]]) {
    assert.throws(() => recordSourceRegister(db, { datasetId: kind === "outcomes" ? "O" : "V", kind, scope: "test",
      description: "invalid", settings: {}, records: [invalid] }, at), /Invalid/, invalid.id);
  }
});

test("a resend with changed evidence provenance conflicts, while a retry with a new server timestamp is a duplicate", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE reporting_datasets (id TEXT PRIMARY KEY); INSERT INTO reporting_datasets VALUES ('P')");
  initSourceRegisters(db);
  const original = { id: "I1", kind: "incident", caseId: null, source: "monitor", version: "1", occurredAt: "2026-03-01T00:00:00Z",
    recordedAt: "2026-03-01T00:00:00Z", actorRole: "observer", evidenceRef: "ref-1", attributes: { status: "suspected" } };
  recordSourceRegister(db, { datasetId: "P", kind: "outcomes", scope: "test", description: "append", settings: {}, records: [] },
    original.recordedAt);
  assert.equal(appendSourceRecords(db, "P", [original]).status, "appended");
  assert.equal(appendSourceRecords(db, "P", [{ ...original, recordedAt: "2026-03-02T00:00:00Z" }]).status, "duplicate");
  for (const change of [{ source: "other-monitor" }, { version: "2" }, { evidenceRef: "ref-2" }, { evidenceRef: null }]) {
    assert.deepEqual(appendSourceRecords(db, "P", [{ ...original, ...change }]), { status: "conflict", id: "I1" }, JSON.stringify(change));
  }
});

test("a case created at runtime is reported from registers written through the input routes", async () => {
  const store = await openLocalWorkspace(":memory:", (db) => initializeWorkspace(db, "empty"));
  await store.run((db) => {
    const principal = db.prepare(`INSERT INTO workspace_mock_principals VALUES (?, ?, ?, 0, 1, 1, 1, ?, '/cases', 'active')`);
    principal.run("journey-officer", 1, 1, "Procurement.Officer");
    for (const identity of ["journey-writer", "journey-case-writer", "journey-reader"]) principal.run(identity, 0, 0, "Procurement.Auditor");
    const permission = db.prepare("INSERT INTO workspace_case_permissions VALUES (?, ?, ?, 'active')");
    permission.run("journey-writer", "*", "reporting-register-writer");
    permission.run("journey-case-writer", "JOURNEY-001", "reporting-register-writer");
    for (const grant of ["reporting-outcomes", "reporting-business-case", "reporting-audit"]) permission.run("journey-reader", "*", grant);
  });
  const server = createOfficerServer(store, undefined, { keyRequired: false, syntheticHarness: true });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const send = (path, body, identity = "journey-writer") => fetch(base + path, { method: "POST",
      headers: { "content-type": "application/json", ...(identity ? { cookie: `mock_session=${identity}` } : {}) },
      body: JSON.stringify(body) });
    const get = (path) => fetch(base + path, { headers: { cookie: "mock_session=journey-reader" } });
    const created = await fetch(`${base}/cases`, { method: "POST", redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie: "mock_session=journey-officer" },
      body: new URLSearchParams({ reference: "JOURNEY-001", need: "runtime journey notebooks", quantity: "3" }) });
    assert.equal(created.status, 303, "the case is created through the product route");

    const outcomes = { datasetId: "JOURNEY-OUTCOMES", kind: "outcomes", scope: "runtime journey", description: "runtime outcomes" };
    assert.equal((await send("/reporting/registers", outcomes, null)).status, 401);
    assert.equal((await send("/reporting/registers", outcomes, "journey-case-writer")).status, 403, "creating needs a programme grant");
    assert.equal((await send("/reporting/registers", outcomes)).status, 201);
    assert.equal((await send("/reporting/registers", outcomes)).status, 409);
    assert.equal((await send("/reporting/registers", { datasetId: "JOURNEY-VALUE", kind: "business-case", scope: "runtime journey",
      description: "runtime value", settings: { workflow: "open-procedure", buyerContext: "municipality", valueBand: "low",
        period: "2026-Q1", reform: "runtime" } })).status, 201);

    const at = "2026-01-05T09:00:00Z";
    const record = (id, kind, attributes, caseId = "JOURNEY-001") =>
      ({ id, kind, caseId, source: "officer-entry", version: "1", occurredAt: at, attributes });
    const outcomeRecords = [
      record("C1", "case", { population: "outcome", workflow: "open-procedure", buyer: "municipality", competitive: true, challengeable: true }),
      record("C1-GUARD", "case", { population: "guardrail", workflow: "open-procedure", buyer: "municipality" }),
      record("E1", "buyer-effort", { case: "C1", hours: 4 }),
      record("B1", "bid", { bidder: "supplier-a" }),
      record("S1", "sme-observation", { bid: "B1", sme: "yes" }),
      record("G1", "guardrail-check", { rule: "eligibility", applicable: true, result: "pass" }),
      record("I1", "incident", { status: "suspected" }),
    ];
    const path = "/reporting/registers/JOURNEY-OUTCOMES/records";
    const caseAttributes = outcomeRecords[0].attributes;
    assert.equal((await send(path, { records: [record("X", "case", caseAttributes, "NOT-A-CASE")] })).status, 404);
    assert.equal((await send(path, { records: [record("X", "case", caseAttributes, null)] }, "journey-case-writer")).status, 403,
      "a programme-level record needs a programme grant");
    assert.equal((await send(path, { records: [{ ...record("X", "incident", {}), occurredAt: "2999-01-01T00:00:00Z" }] })).status, 400);
    assert.equal((await send(path, { records: [record("X", "unknown-kind", {})] })).status, 400);
    for (const invalid of [record("X", "case", { population: "outcome", workflow: "open-procedure", buyer: "municipality", challengeable: true }),
      record("X", "guardrail-check", { rule: "eligibility", result: "pass" }), record("X", "incident", {})]) {
      const refused = await send(path, { records: [invalid] });
      assert.equal(refused.status, 400, "absent applicability or status is refused, not read as inapplicable");
      assert.equal((await refused.json()).status, "invalid-register-record");
    }
    assert.equal((await send(path, { records: outcomeRecords }, "journey-case-writer")).status, 201);
    assert.equal((await send(path, { records: outcomeRecords })).status, 200, "a resend is idempotent");
    assert.equal((await send(path, { records: [record("I1", "incident", { status: "confirmed" })] })).status, 409);

    const valueRecords = [record("V-C1", "case", {}), record("V-E1", "buyer-effort", { case: "JOURNEY-001", hours: 5 }),
      record("V-COST", "programme-cost", { euros: 1000, description: "runtime cost" }, null),
      record("V-CASH", "government-spending-avoided", { euros: 200, description: "runtime cash" }, null)];
    for (const invalid of [record("V-BAD", "buyer-effort", { case: "JOURNEY-001", hours: null }),
      record("V-BAD", "buyer-effort", { case: "JOURNEY-001" }),
      record("V-BAD", "programme-cost", { euros: "1000", description: "text amount" }, null)]) {
      assert.equal((await send("/reporting/registers/JOURNEY-VALUE/records", { records: [invalid] })).status, 400,
        "missing or malformed numeric evidence is refused, not stored as zero");
    }
    assert.equal((await send(path, { records: [record("S-BAD", "sme-observation", { bid: "B1" })] })).status, 400,
      "an observation without a valid observed value is refused");
    assert.equal((await send("/reporting/registers/JOURNEY-VALUE/records", { records: valueRecords })).status, 201);

    const outcomeView = await get("/reporting/views/outcomes/JOURNEY-OUTCOMES/kpi-view");
    assert.equal(outcomeView.status, 200);
    const report = (await outcomeView.json()).evidence;
    const context = report.outcomes["open-procedure"].municipality;
    assert.deepEqual([context.competition.exactlyOne, context.competition.sme.yes], [1, 1]);
    assert.equal(report.effort.buyer.reported, 1);
    assert.equal(report.guardrails.checks.eligibility.passes, 1);
    assert.equal(report.guardrails.incidents.suspected, 1);
    assert.equal((await get(`/reporting/views/outcomes/JOURNEY-OUTCOMES/kpi-view?as_of=2026-01-01T00:00:00Z`)).status, 200);
    const value = (await (await get("/reporting/views/business-case/JOURNEY-VALUE/kpi-view")).json()).evidence;
    assert.equal(value.buyerEffort.reportedActiveHours, 5);
    assert.deepEqual([value.finance.incrementalProgrammeCost, value.finance.evidencedGovernmentSpendingAvoided], [1000, 200]);
    await store.run((db) => {
      assert.deepEqual(db.prepare("SELECT case_reference FROM reporting_dataset_cases WHERE dataset_id = 'JOURNEY-OUTCOMES'")
        .all().map((row) => row.case_reference), ["JOURNEY-001"]);
      const stamped = db.prepare("SELECT recorded_at, actor_role FROM reporting_source_records WHERE record_id = 'I1'").get();
      assert.ok(Date.parse(stamped.recorded_at) > Date.parse(at), "the server stamps recordedAt");
      assert.equal(stamped.actor_role, "journey-case-writer");
    });
  } finally {
    await closeWorkspaceServers(store, [server]);
  }
});
