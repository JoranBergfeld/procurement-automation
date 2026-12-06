import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { initAccess } from "../../src/officer-workspace/access.ts";
import { initializeWorkspace, workspaceProfile } from "../../src/storage/initialize.ts";
import { openLocalWorkspace } from "../../src/storage/workspace.ts";
import { createOfficerServer } from "../../src/officer-workspace/server.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

async function workspace(run) {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: root, env: { ...process.env, PORT: "0", HARNESS_PORT: "0", CASE_DB: ":memory:" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    await run(`http://127.0.0.1:${JSON.parse(chunk.toString()).harness_port}`);
  } finally {
    server.kill();
    await once(server, "exit");
  }
}

async function request(base, path, identity, data) {
  const login = await fetch(`${base}/login?identity=${encodeURIComponent(identity)}`, { redirect: "manual" });
  const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? `mock_session=${identity}`;
  const member = new URL(path, base).searchParams.get("member");
  let memberToken;
  if (path.startsWith("/gateway/") && member) {
    const issued = await fetch(`${base}/mock/xroad-token?member=${encodeURIComponent(member)}`, { headers: { cookie } });
    if (issued.ok) memberToken = (await issued.json()).token;
  }
  return fetch(base + path, {
    method: data ? "POST" : "GET",
    headers: { cookie, ...(memberToken ? { "x-mock-xroad-token": memberToken } : {}), ...(data ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
    body: data ? new URLSearchParams(data) : undefined, redirect: "manual",
  });
}

test("access schema initialization does not itself create synthetic identities or cases", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initAccess(db);
    for (const table of ["access_people", "access_assignments", "access_case_resources", "access_mock_members"]) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count, 0);
    }
  } finally { db.close(); }
});

test("workspace seed profiles are explicit and cannot silently open seeded data as empty", () => {
  assert.equal(workspaceProfile({}), "empty");
  assert.equal(workspaceProfile({ WORKSPACE_PROFILE: "synthetic" }), "synthetic");
  assert.equal(workspaceProfile({ WORKSPACE_PROFILE: "test" }), "test");
  assert.throws(() => workspaceProfile({ WORKSPACE_PROFILE: "unknown" }), /WORKSPACE_PROFILE/);
  const db = new DatabaseSync(":memory:");
  try {
    initializeWorkspace(db, "empty");
    for (const table of ["cases", "versions", "access_people", "access_audit_assignments", "offer_tenders",
      "incident_work", "incident_role_assignments", "incident_supplier_assignments", "incident_pause_targets",
      "recovery_probe_configuration", "recovery_probe_assignments", "notice_validation_contexts",
      "transparency_assignments", "transparency_protected_evidence", "transparency_participants",
      "transparency_supplier_records", "transparency_disclosure_policies",
      "qualification_assignments",
      "transparency_review_requests", "workspace_mock_principals", "workspace_entrypoints",
      "requirement_version_prefixes", "offer_exercise_assignments", "tender_workspace_assignments",
      "escalation_role_assignments", "evidence_delivery_assignments", "synthetic_seed_migrations"]) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count, 0, table);
    }
    initializeWorkspace(db, "synthetic");
    assert.ok(db.prepare("SELECT 1 FROM access_people LIMIT 1").get());
    assert.ok(db.prepare("SELECT 1 FROM incident_work LIMIT 1").get());
    assert.ok(db.prepare("SELECT 1 FROM transparency_review_requests LIMIT 1").get());
    assert.throws(() => initializeWorkspace(db, "empty"), /requires the synthetic or test profile/);
  } finally { db.close(); }
});

test("a failed seed migration leaves no partial grants and can be retried", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initializeWorkspace(db, "empty");
    db.exec(`CREATE TRIGGER reject_test_seed BEFORE INSERT ON workspace_mock_principals
      WHEN NEW.identity = 'staff-case-002' BEGIN SELECT RAISE(FAIL, 'test seed failure'); END`);
    assert.throws(() => initializeWorkspace(db, "test"), /test seed failure/);
    assert.equal(db.prepare("SELECT 1 FROM workspace_mock_principals WHERE identity = ?").get("officer-case-001"), undefined);
    assert.equal(db.prepare("SELECT 1 FROM synthetic_seed_migrations WHERE version = ?").get("workspace-principals-v1"), undefined);
    db.exec("DROP TRIGGER reject_test_seed");
    initializeWorkspace(db, "test");
    assert.ok(db.prepare("SELECT 1 FROM workspace_mock_principals WHERE identity = ?").get("officer-case-001"));
    assert.ok(db.prepare("SELECT 1 FROM synthetic_seed_migrations WHERE version = ?").get("workspace-principals-v1"));
  } finally { db.close(); }
});

test("an unclassified populated legacy workspace cannot silently open as empty", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE cases (
      reference TEXT PRIMARY KEY, need TEXT NOT NULL, creator TEXT NOT NULL,
      authorized_at_action INTEGER NOT NULL, created_at TEXT NOT NULL
    );
    INSERT INTO cases VALUES ('LEGACY-42', 'Existing record', 'planner', 1, '2026-01-01T00:00:00Z')`);
    assert.throws(() => initializeWorkspace(db, "empty"), /unclassified.*workspace/i);
    assert.equal(db.prepare("SELECT need FROM cases WHERE reference = 'LEGACY-42'").get().need, "Existing record");
    initializeWorkspace(db, "test");
    assert.equal(db.prepare("SELECT need FROM cases WHERE reference = 'LEGACY-42'").get().need, "Existing record");
    assert.throws(() => initializeWorkspace(db, "empty"), /requires the synthetic or test profile/);
  } finally { db.close(); }
});

test("a classified empty-profile workspace can reopen after product records are added", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initializeWorkspace(db, "empty");
    db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run("RUNTIME-42", "Product record", "planner", "2026-01-01T00:00:00Z");
    initializeWorkspace(db, "empty");
    assert.equal(db.prepare("SELECT need FROM cases WHERE reference = ?").get("RUNTIME-42").need, "Product record");
  } finally { db.close(); }
});

test("an explicitly configured non-fixture case uses scoped workspace, escalation and supplier access", async () => {
  const store = await openLocalWorkspace(":memory:", (db) => initializeWorkspace(db, "empty"));
  await store.run((db) => {
    const principal = db.prepare(`INSERT INTO workspace_mock_principals
      VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, 'active')`);
    principal.run("planner", 1, 1, 1, 1, 0, "Procurement.Officer", "/workspace/officer");
    principal.run("reviewer", 0, 0, 0, 1, 0, "Procurement.Reviewer", "/cases");
    const person = db.prepare("INSERT INTO access_people VALUES (?, ?, ?)");
    person.run("representative", "supplier-runtime", "representative");
    person.run("auditor", "audit-runtime", "auditor");
    db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, ?)").run("DEMO-CASE-42", "supplier-runtime");
    db.prepare("INSERT INTO offer_versions VALUES (?, ?, ?, ?, ?, 'draft', 0)")
      .run("DEMO-CASE-42", "supplier-runtime", "offer-v1", "Configured offer", 100);
    const assignment = db.prepare("INSERT INTO access_assignments VALUES (?, ?, ?, ?, 'active', 'administrator')");
    assignment.run("representative", "supplier-runtime", "DEMO-CASE-42", "view-case");
    assignment.run("auditor", "audit-runtime", "DEMO-CASE-42", "audit-limits");
    db.prepare("INSERT INTO escalation_role_assignments VALUES (?, ?, ?, 'active')")
      .run("reviewer", "DEMO-CASE-42", "procurement-reviewer");
    db.prepare("INSERT INTO workspace_case_permissions VALUES (?, ?, ?, 'active')")
      .run("reviewer", "DEMO-CASE-42", "view");
  });
  const server = createOfficerServer(store, undefined, { keyRequired: false, syntheticHarness: true });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await request(base, "/login?identity=officer-case-001", "unknown")).status, 403);
    for (const reference of ["DEMO-CASE-42", "DEMO-CASE-43"]) {
      assert.equal((await request(base, "/cases", "planner", {
        reference, need: "A configured case", quantity: "1", agent_mode: "off", assignment_reason: "Manual case",
      })).status, 303);
      assert.equal((await request(base, `/cases/${reference}/escalations`, "planner", {
        reason: "Requires human review", kind: "manual",
      })).status, 303);
    }
    const queue = await (await request(base, "/escalations", "reviewer")).text();
    assert.match(queue, /DEMO-CASE-42/);
    assert.doesNotMatch(queue, /DEMO-CASE-43/);
    assert.equal((await request(base, "/escalations/DEMO-CASE-43-ESC-1/review", "reviewer", {})).status, 403);
    assert.match(await (await request(base, "/workspace/supplier", "representative")).text(), /DEMO-CASE-42/);
    assert.equal((await request(base, "/workspace/supplier/DEMO-CASE-42/offer-v1", "representative")).status, 200);
    assert.equal((await request(base, "/workspace/supplier/DEMO-CASE-43/offer-v1", "representative")).status, 403);
    assert.equal((await request(base, "/audit/workspace-signatures/DEMO-CASE-42", "auditor")).status, 200);
    assert.equal((await request(base, "/audit/workspace-signatures/DEMO-CASE-43", "auditor")).status, 403);
    await store.run((db) => {
      db.prepare("INSERT INTO escalation_role_assignments VALUES (?, '*', ?, 'active')")
        .run("reviewer", "procurement-reviewer");
      db.prepare("UPDATE escalation_role_assignments SET status = 'revoked' WHERE identity = ? AND case_reference = ?")
        .run("reviewer", "DEMO-CASE-42");
    });
    const afterRevocation = await (await request(base, "/escalations", "reviewer")).text();
    assert.doesNotMatch(afterRevocation, /DEMO-CASE-42/);
    assert.match(afterRevocation, /DEMO-CASE-43/);
    assert.equal((await request(base, "/escalations/DEMO-CASE-42-ESC-1/review", "reviewer", {})).status, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await store.close();
  }
});

test("case creation preserves non-fixture references and reserved requirement prefixes", async () => {
  const store = await openLocalWorkspace(":memory:", (db) => initializeWorkspace(db, "test"));
  const server = createOfficerServer(store, undefined, { keyRequired: false, syntheticHarness: true });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    for (const [reference, version, author] of [
      ["OPEN-CASE-SYNTHETIC", "OPEN-CASE-SYNTHETIC-REQ-V1", "requirements-agent-open-case-synthetic"],
      ["OPEN-CASE", "OPEN-CASE-REQ-V1", "requirements-agent-open-case"],
      ["CASE-001", "case:CASE-001-REQ-V1", "requirements-agent-case:case-001"],
      ["CASE-001-SYNTHETIC", "CASE-001-REQ-V1", "requirements-agent-case-001"],
    ]) {
      assert.equal((await request(base, "/cases", "officer-case-001",
        { reference, need: "Configured case", quantity: "1" })).status, 303, reference);
      const saved = await store.run((db) => db.prepare("SELECT id, author FROM versions WHERE case_reference = ?").get(reference));
      assert.equal(saved.id, version);
      assert.equal(saved.author, author);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await store.close();
  }
});

test("extracted seeds preserve existing changes and do not restore deleted fixtures on reinitialization", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initializeWorkspace(db);
    db.prepare("UPDATE access_case_resources SET private_content = ? WHERE case_id = ?").run("updated", "tender-amber-17");
    db.prepare("UPDATE access_assignments SET status = 'revoked' WHERE subject = ? AND case_id = ? AND action = ?")
      .run("officer-case-001", "SYN-LIMIT-001", "manage-limits");
    db.prepare("DELETE FROM access_mock_members WHERE organisation = ?").run("supplier-syn-a");
    db.prepare("DELETE FROM case_limit_configuration WHERE case_reference = ?").run("SYN-LIMIT-002");
    db.prepare("DELETE FROM offer_evidence WHERE evidence_id = ?").run("evidence-A-v1-spec");
    db.prepare("DELETE FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
      .run("SYN-LIMIT-001", "org-amber-pine");
    db.prepare("DELETE FROM negotiation_case_access WHERE case_reference = ? AND identity = ?")
      .run("SYN-LIMIT-001", "officer-case-001");
    db.prepare("DELETE FROM access_assignments WHERE subject = ? AND case_id = ? AND action = ?")
      .run("officer-case-001", "SYN-LIMIT-001", "view-offer-register");
    db.prepare("UPDATE access_assignments SET status = 'revoked' WHERE subject = ? AND case_id = ? AND action = ?")
      .run("fictional-officer-01", "SYNTH-TENDER-R1", "manage-reviews");
    db.prepare("DELETE FROM review_tender_configuration WHERE tender_id = ?").run("SYNTH-TENDER-R1");
    db.prepare("DELETE FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
      .run("SYNTH-TENDER-R1", "org-amber-pine");
    db.prepare("UPDATE incident_role_assignments SET status = 'revoked' WHERE incident_id = ? AND identity = ?")
      .run("OPS-001", "ops-reviewer-001");
    db.prepare("DELETE FROM recovery_probe_configuration WHERE id = 'default'").run();
    db.prepare("UPDATE recovery_probe_assignments SET status = 'revoked' WHERE identity = ?").run("recovery-operator-002");
    initializeWorkspace(db);
    assert.equal(db.prepare("SELECT private_content FROM access_case_resources WHERE case_id = ?").get("tender-amber-17").private_content, "updated");
    assert.equal(db.prepare("SELECT status FROM access_assignments WHERE subject = ? AND case_id = ? AND action = ?")
      .get("officer-case-001", "SYN-LIMIT-001", "manage-limits").status, "revoked");
    assert.equal(db.prepare("SELECT 1 FROM access_mock_members WHERE organisation = ?").get("supplier-syn-a"), undefined);
    assert.equal(db.prepare("SELECT 1 FROM case_limit_configuration WHERE case_reference = ?").get("SYN-LIMIT-002"), undefined);
    assert.equal(db.prepare("SELECT 1 FROM offer_evidence WHERE evidence_id = ?").get("evidence-A-v1-spec"), undefined);
    assert.equal(db.prepare("SELECT 1 FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
      .get("SYN-LIMIT-001", "org-amber-pine"), undefined);
    assert.equal(db.prepare("SELECT 1 FROM negotiation_case_access WHERE case_reference = ? AND identity = ?")
      .get("SYN-LIMIT-001", "officer-case-001"), undefined);
    assert.equal(db.prepare("SELECT 1 FROM access_assignments WHERE subject = ? AND case_id = ? AND action = ?")
      .get("officer-case-001", "SYN-LIMIT-001", "view-offer-register"), undefined);
    assert.equal(db.prepare("SELECT status FROM access_assignments WHERE subject = ? AND case_id = ? AND action = ?")
      .get("fictional-officer-01", "SYNTH-TENDER-R1", "manage-reviews").status, "revoked");
    assert.equal(db.prepare("SELECT 1 FROM review_tender_configuration WHERE tender_id = ?").get("SYNTH-TENDER-R1"), undefined);
    assert.equal(db.prepare("SELECT 1 FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
      .get("SYNTH-TENDER-R1", "org-amber-pine"), undefined);
    assert.equal(db.prepare("SELECT status FROM incident_role_assignments WHERE incident_id = ? AND identity = ?")
      .get("OPS-001", "ops-reviewer-001").status, "revoked");
    assert.equal(db.prepare("SELECT 1 FROM recovery_probe_configuration WHERE id = 'default'").get(), undefined);
    assert.equal(db.prepare("SELECT status FROM recovery_probe_assignments WHERE identity = ?").get("recovery-operator-002").status, "revoked");
  } finally { db.close(); }
});

test("the first limits seed migration preserves an existing revoked assignment", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initializeWorkspace(db);
    db.prepare("UPDATE access_assignments SET status = 'revoked' WHERE subject = ? AND case_id = ? AND action = ?")
      .run("officer-case-001", "SYN-LIMIT-001", "manage-limits");
    db.prepare("DELETE FROM synthetic_seed_migrations WHERE version = 'limits-v1'").run();
    initializeWorkspace(db);
    assert.equal(db.prepare("SELECT status FROM access_assignments WHERE subject = ? AND case_id = ? AND action = ?")
      .get("officer-case-001", "SYN-LIMIT-001", "manage-limits").status, "revoked");
  } finally { db.close(); }
});

test("an interface-created case follows scoped access, limits, clarification, offers, review and award", async () => {
  const store = await openLocalWorkspace(":memory:", initializeWorkspace);
  await store.run((db) => {
    db.prepare("INSERT INTO access_case_resources VALUES (?, ?, ?, 1)").run("RUNTIME-42", "org-runtime", "Tender <restricted>");
    for (const [identity, kind] of [["admin-runtime", "administrator"], ["person-planner", "officer"], ["agent-runtime", "agent"]]) {
      db.prepare("INSERT INTO access_people VALUES (?, ?, ?)").run(identity, "org-runtime", kind);
    }
    db.prepare("INSERT INTO access_mock_members VALUES (?)").run("org-runtime");
  });
  const server = createOfficerServer(store, undefined, { keyRequired: false, syntheticHarness: true });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await request(base, "/cases", "officer-case-001", {
      reference: "RUNTIME-42", need: "Need <review>", quantity: "5",
    })).status, 303);
    const grant = (subject, action) => request(base, "/access/grants", "admin-runtime", {
      subject, organisation: "org-runtime", case: "RUNTIME-42", action,
    });
    assert.equal((await request(base, "/cases/RUNTIME-42", "person-planner")).status, 403);
    for (const action of ["view-case", "edit-case", "approve-case"]) assert.equal((await grant("person-planner", action)).status, 303);
    const page = await request(base, "/cases/RUNTIME-42", "person-planner");
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Need &lt;review&gt;/);
    assert.equal((await request(base, "/cases/RUNTIME-42/edit", "person-planner", { version: "RUNTIME-42-REQ-V1", quantity: "6" })).status, 303);
    assert.equal((await request(base, "/cases/RUNTIME-42/approve", "person-planner", { version: "RUNTIME-42-REQ-V2" })).status, 303);
    assert.equal((await grant("agent-runtime", "view-case")).status, 303);
    const gateway = await request(base, "/gateway/cases/RUNTIME-42?member=org-runtime", "agent-runtime");
    assert.equal(gateway.status, 200);
    const body = await gateway.text();
    assert.equal(body, "Tender &lt;restricted&gt;");
    await store.run((db) => assert.equal(db.prepare("SELECT response_content FROM gateway_read_decisions WHERE tender_id = ? ORDER BY id DESC")
      .get("RUNTIME-42").response_content, body));
    assert.equal((await request(base, "/gateway/cases/RUNTIME-42?member=org-amber-pine", "agent-runtime")).status, 403);

    await store.run((db) => {
      db.prepare("INSERT INTO system_limit_policies VALUES (?, ?, ?, ?, '[]', '[]')").run("runtime-policy", "test-policy",
        "2026-01-01", JSON.stringify({ maximum_total_value_eur: 1000, maximum_negotiation_adjustment_eur: 100 }));
      db.prepare("INSERT INTO case_limit_configuration VALUES (?, ?)").run("RUNTIME-42", "runtime-policy");
      db.prepare("INSERT INTO offer_tenders VALUES (?, ?, 0)").run("RUNTIME-42", "2099-12-31T23:59:59.000Z");
      db.prepare("INSERT INTO offer_procedure VALUES (?, 0, 0)").run("RUNTIME-42");
      db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, ?)").run("RUNTIME-42", "org-runtime");
      db.prepare("INSERT INTO offer_observation_scopes VALUES (?)").run("RUNTIME-42");
      db.prepare("INSERT INTO offer_observation_scopes VALUES (?)").run("RUNTIME-OTHER");
      db.prepare("INSERT INTO offer_versions VALUES (?, ?, ?, ?, ?, 'draft', 0)")
        .run("RUNTIME-42", "org-runtime", "runtime-offer-1", "Private runtime offer", 500);
      db.prepare("INSERT INTO offer_evidence VALUES (?, ?, ?, ?, ?, 1)")
        .run("runtime-evidence-1", "RUNTIME-42", "org-runtime", "runtime-offer-1", "Private runtime evidence");
      db.prepare("INSERT INTO access_people VALUES (?, ?, ?)").run("person-supplier", "org-runtime", "representative");
      db.prepare("INSERT INTO access_people VALUES (?, ?, ?)").run("person-auditor", "org-runtime", "auditor");
      const assign = db.prepare("INSERT INTO access_assignments VALUES (?, ?, ?, ?, 'active', ?)");
      assign.run("person-planner", "other-org", "RUNTIME-42", "manage-limits", "admin-runtime");
      assign.run("agent-runtime", "org-runtime", "RUNTIME-42", "manage-limits", "admin-runtime");
      assign.run("person-planner", "org-runtime", "RUNTIME-42", "clarify-case", "admin-runtime");
      assign.run("person-auditor", "org-runtime", "RUNTIME-42", "audit-offer-history", "admin-runtime");
      assign.run("person-auditor", "org-runtime", "RUNTIME-42", "audit-offers", "admin-runtime");
      assign.run("person-supplier", "org-runtime", "RUNTIME-42", "audit-offers", "admin-runtime");
      assign.run("person-planner", "other-org", "RUNTIME-42", "manage-reviews", "admin-runtime");
      assign.run("person-supplier", "org-runtime", "RUNTIME-42", "manage-reviews", "admin-runtime");
      assign.run("person-auditor", "org-runtime", "RUNTIME-42", "audit-reviews", "admin-runtime");
      assign.run("person-auditor", "org-runtime", "RUNTIME-42", "audit-award", "admin-runtime");
      for (const action of ["view-offer-register", "view-offer-readiness", "view-deadline-snapshot"]) {
        assign.run("person-planner", "org-runtime", "RUNTIME-42", action, "admin-runtime");
      }
      assign.run("person-planner", "org-runtime", "*", "view-offer-register", "admin-runtime");
      assign.run("person-supplier", "org-runtime", "RUNTIME-42", "view-limits", "admin-runtime");
    });
    assert.equal((await grant("person-supplier", "view-case")).status, 303);
    assert.equal((await grant("person-supplier", "submit-offer")).status, 303);
    const limits = { policy_version: "runtime-policy", maximum_total_value_eur: "900", maximum_negotiation_adjustment_eur: "50" };
    assert.equal((await request(base, "/limits/RUNTIME-42/publish", "admin-runtime", limits)).status, 403);
    assert.equal((await request(base, "/limits/RUNTIME-42/publish", "person-planner", limits)).status, 403);
    assert.equal((await request(base, "/limits/RUNTIME-42/publish", "agent-runtime", limits)).status, 403);
    await store.run((db) => db.prepare("INSERT INTO access_assignments VALUES (?, ?, ?, ?, 'active', ?)")
      .run("person-planner", "org-runtime", "RUNTIME-42", "manage-limits", "admin-runtime"));
    assert.equal((await request(base, "/limits/RUNTIME-42/publish", "person-planner", { ...limits, policy_version: "other-policy" })).status, 400);
    assert.equal((await request(base, "/limits/RUNTIME-42/publish", "person-planner", limits)).status, 201);
    const supplierLimits = await request(base, "/supplier/cases/RUNTIME-42", "person-supplier");
    assert.equal(supplierLimits.status, 200);
    assert.deepEqual((await supplierLimits.json()).supplier_visible_limits, { maximum_total_value_eur: 900 });
    const question = await request(base, "/supplier/cases/RUNTIME-42/questions", "person-supplier", { text: "When is delivery?" });
    assert.equal(question.status, 201);
    const disclosure = { question_id: (await question.json()).question_id, case_limits_version: "case-limits-v1",
      clarification: "Delivery is expected in ten days." };
    assert.equal((await request(base, "/cases/RUNTIME-42/clarifications", "person-planner", disclosure)).status, 409);
    assert.equal((await request(base, "/cases/RUNTIME-42/clarification-clearances", "person-planner",
      { ...disclosure, confirm_review: "yes" })).status, 201);
    assert.equal((await request(base, "/cases/RUNTIME-42/clarifications", "person-planner", disclosure)).status, 201);
    const visible = await (await request(base, "/supplier/cases/RUNTIME-42/clarifications", "person-supplier")).json();
    assert.equal(visible.clarifications[0].text, disclosure.clarification);
    assert.equal((await request(base, "/officer/cases/RUNTIME-42/offer-readiness", "person-planner")).status, 200);
    assert.equal((await request(base, "/officer/cases/RUNTIME-42/deadline-snapshot", "person-planner")).status, 200);
    assert.equal((await request(base, "/gateway/v1/cases/RUNTIME-42/offers?member=org-runtime", "agent-runtime")).status, 200);
    const submission = await request(base, "/supplier/cases/RUNTIME-42/offers", "person-supplier", {
      action_id: "runtime-submit-1", offer_version: "runtime-offer-1", signed_version: "runtime-offer-1",
      amount_eur: "500", evidence_ids: "runtime-evidence-1", confidential_content: "Private runtime offer",
    });
    assert.equal(submission.status, 201);
    assert.equal((await submission.json()).status, "accepted");
    assert.equal((await request(base, "/audit/offers/RUNTIME-42", "person-auditor")).status, 200);
    assert.equal((await request(base, "/audit/offers/RUNTIME-42", "person-supplier")).status, 403);
    assert.equal((await request(base, "/audit/offer-history/RUNTIME-42", "person-auditor")).status, 200);
    assert.equal((await request(base, "/audit/offer-history/RUNTIME-42", "person-supplier")).status, 403);
    assert.equal((await request(base, "/officer/cases/RUNTIME-42/offer-register", "person-planner")).status, 200);
    assert.equal((await request(base, "/officer/cases/RUNTIME-OTHER/offer-register", "person-planner")).status, 403);
    assert.equal((await request(base, "/supplier/cases/RUNTIME-42/offer-history", "person-supplier")).status, 200);
    const deadline = new Date(Date.now() + 1000).toISOString();
    await store.run((db) => {
      db.prepare("UPDATE offer_tenders SET deadline_at = ? WHERE tender_id = ?").run(deadline, "RUNTIME-42");
      db.prepare("INSERT INTO review_procedures VALUES (?, ?, ?, ?, ?, NULL, NULL)")
        .run("RUNTIME-42", deadline, "criteria-runtime-v1", "Specification and price", "2020-01-01T00:00:00.000Z");
      db.prepare("INSERT INTO review_tender_configuration VALUES (?, ?, NULL, 0, ?, ?, ?, ?)")
        .run("RUNTIME-42", "person-planner", "criteria-runtime-v1", "Specification and price",
          "rubric-runtime-v1", "C1 eligibility and C2 price score 0 to 5");
      db.prepare("INSERT INTO award_rubrics VALUES (?, ?, ?, ?, ?)")
        .run("RUNTIME-42", "rubric-runtime-v1", "criteria-runtime-v1",
          "C1 eligibility and C2 price score 0 to 5", "2020-01-01T00:00:00.000Z");
    });
    const reviewPath = "/officer/cases/RUNTIME-42/reviews";
    const awardPath = "/officer/cases/RUNTIME-42/award";
    assert.equal((await request(base, reviewPath, "person-planner")).status, 403);
    assert.equal((await request(base, reviewPath, "person-supplier")).status, 403);
    await store.run((db) => {
      for (const action of ["manage-reviews", "manage-award"]) {
        db.prepare("INSERT INTO access_assignments VALUES (?, ?, ?, ?, 'active', ?)")
          .run("person-planner", "org-runtime", "RUNTIME-42", action, "admin-runtime");
      }
    });
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, Date.parse(deadline) - Date.now() + 20)));
    assert.equal((await request(base, `${reviewPath}/open`, "person-planner", {})).status, 201);
    const fields = { supplier_organisation: "org-runtime", offer_version: "runtime-offer-1" };
    await store.run((db) => db.prepare("UPDATE review_procedures SET criteria_text = ? WHERE tender_id = ?")
      .run("Changed criteria", "RUNTIME-42"));
    assert.equal((await request(base, `${reviewPath}/agent`, "person-planner", fields)).status, 409);
    await store.run((db) => db.prepare("UPDATE review_procedures SET criteria_text = ? WHERE tender_id = ?")
      .run("Specification and price", "RUNTIME-42"));
    const started = await request(base, `${reviewPath}/start`, "person-planner", fields);
    assert.equal(started.status, 201);
    const review = await started.json();
    assert.equal((await request(base, `${reviewPath}/${review.review_id}/complete`, "person-planner", { status: "completed" })).status, 201);
    assert.equal((await request(base, `${awardPath}/assessment`, "person-planner", {
      ...fields, review_id: review.review_id, eligibility: "eligible", score: "4",
      evidence_refs: review.evidence_refs.join(","), rationale: "Evidence supports the assessment",
    })).status, 201);
    await store.run((db) => db.prepare("UPDATE award_rubrics SET rubric_text = ? WHERE tender_id = ?")
      .run("Changed rubric", "RUNTIME-42"));
    assert.equal((await request(base, `${awardPath}/comparison`, "person-planner", {})).status, 409);
    await store.run((db) => db.prepare("UPDATE award_rubrics SET rubric_text = ? WHERE tender_id = ?")
      .run("C1 eligibility and C2 price score 0 to 5", "RUNTIME-42"));
    const comparison = await request(base, `${awardPath}/comparison`, "person-planner", {});
    assert.equal(comparison.status, 201);
    const comparisonId = (await comparison.json()).comparison_id;
    assert.equal((await request(base, `${awardPath}/inspect`, "person-planner", { comparison_id: comparisonId })).status, 201);
    const decision = await request(base, `${awardPath}/decision`, "person-planner", {
      comparison_id: comparisonId, supplier_organisation: "org-runtime", reason: "Best eligible offer",
    });
    assert.equal(decision.status, 201);
    assert.equal((await request(base, `${awardPath}/sign`, "person-planner", { award_id: (await decision.json()).award_id })).status, 201);
    assert.equal((await request(base, "/audit/reviews/RUNTIME-42", "person-auditor")).status, 200);
    assert.equal((await request(base, "/audit/awards/RUNTIME-42", "person-auditor")).status, 200);
    await store.run((db) => {
      db.prepare("UPDATE review_tender_configuration SET group_id = ? WHERE tender_id = ?").run("RUNTIME-GROUP", "RUNTIME-42");
      db.prepare(`INSERT INTO review_tender_configuration
        SELECT 'RUNTIME-MISSING', officer, 'RUNTIME-GROUP', 1, criteria_version, criteria_text, rubric_version, rubric_text
        FROM review_tender_configuration WHERE tender_id = ?`).run("RUNTIME-42");
    });
    const groupPath = "/audit/award-cases/RUNTIME-GROUP";
    assert.equal((await request(base, groupPath, "person-auditor")).status, 403);
    await store.run((db) => db.prepare("INSERT INTO access_assignments VALUES (?, ?, ?, ?, 'active', ?)")
      .run("person-auditor", "org-runtime", "RUNTIME-MISSING", "audit-award", "admin-runtime"));
    const incompleteGroup = await request(base, groupPath, "person-auditor");
    assert.equal(incompleteGroup.status, 409);
    assert.equal((await incompleteGroup.json()).status, "review-procedure-unavailable");
    await store.run((db) => db.prepare("DELETE FROM review_procedures WHERE tender_id = ?").run("RUNTIME-42"));
    for (const [path, person] of [
      [reviewPath, "person-planner"], ["/audit/reviews/RUNTIME-42", "person-auditor"],
      [awardPath, "person-planner"], ["/audit/awards/RUNTIME-42", "person-auditor"],
    ]) {
      const missing = await request(base, path, person);
      assert.equal(missing.status, 409, path);
      assert.equal((await missing.json()).status, "review-procedure-unavailable", path);
    }
    await store.run((db) => {
      db.prepare("UPDATE access_assignments SET status = 'revoked' WHERE subject = ? AND case_id = ? AND action = ?")
        .run("person-planner", "RUNTIME-42", "manage-limits");
      db.prepare("UPDATE access_assignments SET status = 'revoked' WHERE subject = ? AND case_id = ? AND action = ?")
        .run("person-auditor", "RUNTIME-42", "audit-offer-history");
      db.prepare("UPDATE access_assignments SET status = 'revoked' WHERE subject = ? AND case_id = ? AND action = ?")
        .run("person-auditor", "RUNTIME-42", "audit-offers");
      db.prepare("UPDATE access_assignments SET status = 'revoked' WHERE subject = ? AND case_id = ? AND action = ?")
        .run("person-planner", "RUNTIME-42", "view-offer-register");
      for (const action of ["manage-reviews", "manage-award"]) {
        db.prepare("UPDATE access_assignments SET status = 'revoked' WHERE subject = ? AND organisation = ? AND case_id = ? AND action = ?")
          .run("person-planner", "org-runtime", "RUNTIME-42", action);
      }
      db.prepare("UPDATE access_assignments SET status = 'revoked' WHERE subject = ? AND case_id = ? AND action = ?")
        .run("person-auditor", "RUNTIME-42", "audit-award");
      db.prepare("DELETE FROM offer_procedure WHERE tender_id = ?").run("RUNTIME-42");
      initializeWorkspace(db);
    });
    assert.equal((await request(base, "/limits/RUNTIME-42", "person-planner")).status, 403);
    assert.equal((await request(base, "/audit/offer-history/RUNTIME-42", "person-auditor")).status, 403);
    assert.equal((await request(base, "/audit/offers/RUNTIME-42", "person-auditor")).status, 403);
    assert.equal((await request(base, "/officer/cases/RUNTIME-42/offer-register", "person-planner")).status, 403);
    assert.equal((await request(base, reviewPath, "person-planner")).status, 403);
    assert.equal((await request(base, awardPath, "person-planner")).status, 403);
    assert.equal((await request(base, "/audit/awards/RUNTIME-42", "person-auditor")).status, 403);
    const unavailable = await request(base, "/officer/cases/RUNTIME-42/offer-readiness", "person-planner");
    assert.equal((await unavailable.json()).status, "procedure-configuration-unavailable");
    const blocked = await request(base, "/supplier/cases/RUNTIME-42/offers", "person-supplier", {
      action_id: "runtime-submit-2", offer_version: "runtime-offer-1", signed_version: "runtime-offer-1",
      amount_eur: "500", evidence_ids: "runtime-evidence-1", confidential_content: "Private runtime offer",
    });
    assert.equal(blocked.status, 409);
    assert.equal((await blocked.json()).status, "procedure-configuration-unavailable");
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await store.close();
  }
});

test("supplier grants are scoped to a registered agent, member, tender and action", async () => {
  await workspace(async (base) => {
    const scope = { subject: "agent-amber-pine-01", organisation: "org-amber-pine", case: "tender-amber-17", action: "view-case" };
    const gateway = (tender, member = "org-amber-pine", identity = scope.subject) =>
      request(base, `/gateway/cases/${tender}?member=${member}`, identity);
    assert.equal((await gateway(scope.case)).status, 403);
    assert.equal((await request(base, "/access/grants", "admin-amber-pine", scope)).status, 303);
    const allowed = await gateway(scope.case);
    assert.equal(allowed.status, 200);
    assert.match(await allowed.text(), /SYNTH-amber-private-offer-7f2c91/);
    assert.equal((await gateway("tender-amber-29")).status, 403);
    assert.equal((await gateway("tender-silver-44")).status, 403);
    assert.equal((await gateway(scope.case, "org-silver-birch")).status, 403);
    assert.equal((await gateway(scope.case, "org-amber-pine", "agent-silver-birch-01")).status, 403);
    assert.equal((await gateway(scope.case, "org-amber-pine", "forged-token")).status, 403);
  });
});

test("revocation blocks new and queued case edits but preserves a completed edit", async () => {
    await workspace(async (base) => {
      const scope = { subject: "officer-cedar", organisation: "org-cedar", case: "case-cedar-41", action: "edit-case" };
      const post = (path, identity, data = scope) => request(base, path, identity, data);
      assert.equal((await post("/access/grants", "admin-cedar")).status, 303);
      assert.equal((await post("/cases/case-cedar-41/edit", "officer-cedar", { version: "case-cedar-41-REQ-V1", quantity: "11" })).status, 303);
      assert.equal((await post("/access/queue", "officer-cedar", { case: scope.case, version: "case-cedar-41-REQ-V2", quantity: "12" })).status, 303);
      assert.equal((await post("/access/revoke", "admin-river")).status, 403);
      assert.equal((await post("/access/revoke", "admin-cedar")).status, 303);
      assert.equal((await post("/access/grants", "admin-cedar")).status, 303);
      assert.equal((await post("/access/release", "officer-cedar", { id: "1" })).status, 403);
      assert.equal((await post("/access/revoke", "admin-cedar")).status, 303);
      assert.equal((await post("/cases/case-cedar-41/edit", "officer-cedar", { version: "case-cedar-41-REQ-V2", quantity: "13" })).status, 403);
      const audit = await (await request(base, "/access/audit", "admin-cedar")).json();
      assert.equal(audit.queue[0].result, "denied-revoked");
      assert.equal(audit.queue[0].commit_state, "not-applied");
      assert.ok(audit.events.find((event) => event.event === "revoke" && event.result === "revoked").created_at);
      assert.equal(audit.events.find((event) => event.event === "completed-case-edit").result, "retained");
  });
});

test("self-granted approval needs a different administrator and case separation is enforced", async () => {
    await workspace(async (base) => {
      const self = { subject: "admin-cedar", organisation: "org-cedar", case: "case-cedar-41", action: "approve-case" };
      const post = (path, identity, data = self) => request(base, path, identity, data);
      assert.equal((await post("/access/grants", "admin-cedar")).status, 303);
      assert.equal((await post("/access/approve-grant", "admin-cedar")).status, 403);
      assert.equal((await post("/access/approve-grant", "admin-river")).status, 403);
      assert.equal((await post("/access/grants", "admin-cedar-second")).status, 403);
      assert.equal((await post("/cases/case-cedar-41/approve", "admin-cedar", { version: "case-cedar-41-REQ-V1" })).status, 403);
      assert.equal((await post("/access/approve-grant", "admin-cedar-second")).status, 303);
      assert.equal((await post("/cases/case-cedar-41/approve", "admin-cedar", { version: "case-cedar-41-REQ-V1" })).status, 303);
      const conflict = { ...self, subject: "reviewer-cedar", action: "award-approver" };
      assert.equal((await post("/access/grants", "admin-cedar", conflict)).status, 403);
      const audit = await (await request(base, "/access/audit", "admin-cedar")).json();
      assert.ok(audit.events.some((event) => event.event === "grant" && event.result === "awaiting-independent-approval"));
      assert.ok(audit.events.some((event) => event.event === "approve-grant" && event.result === "rejected"));
      assert.ok(audit.events.some((event) => event.event === "approve-grant" && event.actor === "admin-cedar-second" && event.result === "approved"));
      assert.ok(audit.events.some((event) => event.subject === "reviewer-cedar" && event.reason === "case-separation-rule"));
  });
});

test("an organisation administrator onboards a fictional agent and can revoke its scoped portal access", async () => {
  await workspace(async (base) => {
    const person = { subject: "agent-amber-new", organisation: "org-amber-pine", kind: "agent" };
    assert.equal((await request(base, "/access/people", "admin-river", person)).status, 403);
    assert.equal((await request(base, "/access/people", "admin-amber-pine", person)).status, 303);
    const scope = { ...person, case: "tender-amber-17", action: "view-case" };
    assert.equal((await request(base, "/access/grants", "admin-amber-pine", scope)).status, 303);
    assert.equal((await request(base, "/gateway/cases/tender-amber-17?member=org-amber-pine", person.subject)).status, 200);
    assert.equal((await request(base, "/access/revoke", "admin-amber-pine", scope)).status, 303);
    assert.equal((await request(base, "/gateway/cases/tender-amber-17?member=org-amber-pine", person.subject)).status, 403);
    assert.equal((await request(base, "/supplier/cases/tender-amber-17", "supplier-silver-birch")).status, 403);
  });
});

test("administration and case work are accessible through scoped product pages", async () => {
    await workspace(async (base) => {
      const adminPage = await request(base, "/access", "admin-cedar");
      assert.equal(adminPage.status, 200);
      assert.match(await adminPage.text(), /Grant assignment/);
      const scope = { subject: "officer-cedar", organisation: "org-cedar", case: "case-cedar-41", action: "view-case" };
      assert.equal((await request(base, "/cases/case-cedar-41", "officer-cedar")).status, 403);
      assert.equal((await request(base, "/access/grants", "admin-cedar", scope)).status, 303);
      assert.match(await (await request(base, "/cases/case-cedar-41", "officer-cedar")).text(), /Synthetic Cedar case/);
      assert.equal((await request(base, "/cases/case-cedar-41", "officer-case-001")).status, 403);
      assert.equal((await request(base, "/access/audit", "officer-cedar")).status, 403);
      assert.equal((await request(base, "/access/grants", "admin-amber-pine", {
        subject: "agent-amber-pine-01", organisation: "org-amber-pine", case: "tender-amber-17", action: "approve-case",
      })).status, 403);
  });
});

test("mock tokens are validated and do not accept a client-supplied identity or role", async () => {
    await workspace(async (base) => {
      const login = await fetch(`${base}/login?identity=agent-amber-pine-01`, { redirect: "manual" });
      const cookie = login.headers.get("set-cookie").split(";")[0];
      assert.notEqual(cookie, "mock_session=agent-amber-pine-01");
      const forged = await fetch(`${base}/access`, { headers: { cookie: "mock_session=admin-cedar" } });
      assert.equal(forged.status, 403);
      const tampered = await fetch(`${base}/access`, { headers: { cookie: `${cookie}admin` } });
      assert.equal(tampered.status, 403);
      const valid = await fetch(`${base}/access`, { headers: { cookie, "x-role": "administrator" } });
      assert.equal(valid.status, 200);
      assert.equal((await fetch(`${base}/access/audit`, { headers: { cookie, "x-role": "administrator" } })).status, 403);
  });
});

test("the gateway requires a stub-issued member credential, not an asserted member", async () => {
    await workspace(async (base) => {
      const scope = { subject: "agent-amber-pine-01", organisation: "org-amber-pine", case: "tender-amber-17", action: "view-case" };
      assert.equal((await request(base, "/access/grants", "admin-amber-pine", scope)).status, 303);
      const login = await fetch(`${base}/login?identity=${scope.subject}`, { redirect: "manual" });
      const cookie = login.headers.get("set-cookie").split(";")[0];
      assert.equal((await fetch(`${base}/gateway/cases/tender-amber-17?member=org-amber-pine`, { headers: { cookie } })).status, 403);
      const issued = await fetch(`${base}/mock/xroad-token?member=org-amber-pine`, { headers: { cookie } });
      const { token } = await issued.json();
      assert.equal((await fetch(`${base}/gateway/cases/tender-amber-17`, { headers: { cookie, "x-mock-xroad-token": token } })).status, 200);
  });
});

test("revoked assignments remain revoked after a restart", async () => {
    const database = resolve(root, `.access-restart-${process.pid}.sqlite`);
    let server;
    const start = async () => {
      server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
        cwd: root, env: { ...process.env, PORT: "0", CASE_DB: database }, stdio: ["ignore", "pipe", "inherit"],
      });
      const [chunk] = await once(server.stdout, "data");
      return `http://127.0.0.1:${JSON.parse(chunk.toString()).port}`;
    };
    const stop = async () => {
      if (server && server.exitCode === null) {
        server.kill();
        await once(server, "exit");
      }
    };
    try {
      let base = await start();
      const scope = { subject: "officer-cedar", organisation: "org-cedar", case: "case-cedar-41", action: "view-case" };
      assert.equal((await request(base, "/access/grants", "admin-cedar", scope)).status, 303);
      assert.equal((await request(base, "/access/revoke", "admin-cedar", scope)).status, 303);
      await stop();
      base = await start();
      assert.equal((await request(base, "/cases/case-cedar-41", "officer-cedar")).status, 403);
      const audit = await (await request(base, "/access/audit", "admin-cedar")).json();
      assert.ok(audit.events.some((event) => event.event === "revoke" && event.result === "revoked"));
    } finally {
      await stop();
      await rm(database, { force: true });
    }
});
