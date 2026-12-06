import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { dirname, resolve } from "node:path";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { rmSync } from "node:fs";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { handleEvidenceDelivery } from "../../src/officer-workspace/evidence-delivery.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const caseId = "SYN-REVIEW-001";
const officer = "review-evidence-officer";
const approver = "review-release-approver";
const auditor = "review-evidence-auditor";
const applicant = "org-amber-pine";

async function workspace(run, database = ":memory:") {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: root, env: { ...process.env, PORT: "0", CASE_DB: database },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    await run(`http://127.0.0.1:${JSON.parse(chunk.toString()).port}`);
  } finally {
    server.kill();
    await once(server, "exit");
  }
}

async function request(base, path, identity, data, extraHeaders = {}) {
  const login = await fetch(`${base}/login?identity=${identity}`, { redirect: "manual" });
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  return fetch(base + path, {
    method: data ? "POST" : "GET",
    headers: { ...(cookie ? { cookie } : {}), ...(data ? { "content-type": "application/x-www-form-urlencoded" } : {}), ...extraHeaders },
    body: data ? new URLSearchParams(data) : undefined, redirect: "manual",
  });
}

async function register(base, fields = {}) {
  const response = await request(base, "/evidence-delivery/requests", officer, {
    case: caseId, applicant, kind: "written-response", received_on: "2026-12-03",
    review_reference: "SYNTHETIC-VAKO-0001", contested_decision: "award", ...fields,
  });
  return { response, body: await response.json() };
}

async function assemble(base, requestId) {
  const response = await request(base, `/evidence-delivery/requests/${requestId}/packages`, officer, {});
  return { response, body: await response.json() };
}

// Mirrors the documented manifest hashing rule: SHA-256 over JSON with recursively sorted keys.
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

test("evidence packages use active case assignments and never collect another case's award records", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    initializeWorkspace(db, "empty");
    for (const [caseRef, supplier, suffix] of [["CASE-ACTUAL-A", "supplier-a", "a"], ["CASE-ACTUAL-B", "supplier-b", "b"]]) {
      db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, ?)").run(caseRef, supplier);
      db.prepare(`INSERT INTO award_assessments (assessment_id, supplier_org, offer_version, review_id, eligibility, score,
        evidence_refs, rationale, officer, created_at, review_cutoff, tender_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(`assessment-${suffix}`, supplier, "version-1", `review-${suffix}`, "eligible", 1, "[]", "assessed", "officer", "2026-01-01", 1, caseRef);
      db.prepare(`INSERT INTO award_decisions (award_id, comparison_id, supplier_org, reason, officer, created_at, tender_id)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(`award-${suffix}`, `comparison-${suffix}`, supplier, "reason", "officer", "2026-01-01", caseRef);
      db.prepare("INSERT INTO award_signatures VALUES (?, ?, ?)").run(`award-${suffix}`, "officer", "2026-01-02");
    }
    db.prepare("INSERT INTO evidence_delivery_assignments VALUES (?, ?, ?, ?)").run("assembler-a", "CASE-ACTUAL-A", "assembler", "active");
    db.prepare("INSERT INTO evidence_delivery_assignments VALUES (?, ?, ?, ?)").run("auditor-b", "CASE-ACTUAL-B", "auditor", "active");
    const call = async (user, path, values) => {
      const req = Readable.from(values ? [new URLSearchParams(values).toString()] : []);
      req.method = values ? "POST" : "GET";
      const res = {
        writeHead(status) { this.status = status; },
        end(body) { this.body = JSON.parse(body); },
      };
      assert.equal(await handleEvidenceDelivery(db, req, res, new URL(path, "http://localhost"), user), true);
      return res;
    };
    const registered = await call("assembler-a", "/evidence-delivery/requests", {
      case: "CASE-ACTUAL-A", applicant: "supplier-a", kind: "written-response", received_on: "2026-12-03",
      review_reference: "review-a", contested_decision: "award",
    });
    assert.equal(registered.status, 201);
    const path = `/evidence-delivery/requests/${registered.body.request_id}`;
    assert.equal((await call("auditor-b", path)).status, 403);
    const assembled = await call("assembler-a", `${path}/packages`, {});
    assert.equal(assembled.status, 201);
    const items = assembled.body.manifest.items.map((item) => item.item_id);
    assert.ok(items.includes("award_assessments:assessment-a"));
    assert.ok(items.includes("award_decisions:award-a"));
    assert.ok(items.includes("award_signatures:award-a"));
    assert.ok(!items.some((item) => item.endsWith("-b")));
    db.prepare("UPDATE evidence_delivery_assignments SET status = 'revoked' WHERE identity = ?").run("assembler-a");
    assert.equal((await call("assembler-a", path)).status, 403);
  } finally { db.close(); }
});

test("statutory response deadlines count working days and skip weekends and public holidays", async () => {
  await workspace(async (base) => {
    // Thursday; § 194(5) allows three working days: Fri 4, Mon 7, Tue 8 December 2026.
    const written = await register(base);
    assert.equal(written.response.status, 201);
    assert.equal(written.body.due_on, "2026-12-08");
    assert.equal(written.body.deadline_basis, "RHS § 194(5)");
    assert.equal(written.body.deadline_policy, "synthetic-rhs-review-deadlines-v1");
    // Friday; § 194(9) allows two working days: Mon 7, Tue 8 December 2026.
    const additional = await register(base, { kind: "additional-evidence", received_on: "2026-12-04", review_reference: "SYNTHETIC-VAKO-0002" });
    assert.equal(additional.body.due_on, "2026-12-08");
    assert.equal(additional.body.deadline_basis, "RHS § 194(9)");
    // Tuesday before Christmas: Wed 23, then 24–26 are public holidays and 27 is Sunday, Mon 28, Tue 29.
    const holiday = await register(base, { received_on: "2026-12-22", review_reference: "SYNTHETIC-VAKO-0003" });
    assert.equal(holiday.body.due_on, "2026-12-29");
    // Thursday before Good Friday 2027 (26 March): Mon 29, Tue 30, Wed 31 March.
    const easter = await register(base, { received_on: "2027-03-25", review_reference: "SYNTHETIC-VAKO-0004" });
    assert.equal(easter.body.due_on, "2027-03-31");
    // A court request has no computed term here: the ordered date must be supplied with its basis.
    const court = await register(base, { kind: "court-request", review_reference: "SYNTHETIC-COURT-0001" });
    assert.equal(court.response.status, 400);
    const ordered = await register(base, {
      kind: "court-request", review_reference: "SYNTHETIC-COURT-0001", due_on: "2026-12-11", due_basis: "Synthetic court order 1",
    });
    assert.equal(ordered.response.status, 201);
    assert.equal(ordered.body.due_on, "2026-12-11");
    assert.equal(ordered.body.deadline_basis, "Synthetic court order 1");
    // A date set by the review body, such as a § 194(7) extension, replaces the computed term.
    const extended = await register(base, { review_reference: "SYNTHETIC-VAKO-0005", due_on: "2026-12-10", due_basis: "Synthetic extension notice" });
    assert.equal(extended.body.due_on, "2026-12-10");
    assert.equal(extended.body.deadline_basis, "Synthetic extension notice");
    assert.equal((await register(base, { review_reference: "SYNTHETIC-VAKO-0006", due_on: "2026-12-10" })).response.status, 400);
  });
});

test("only assigned internal staff reach evidence delivery; suppliers, other staff and other cases are denied", async () => {
  await workspace(async (base) => {
    const { body } = await register(base);
    for (const outsider of ["supplier-amber-pine", "officer-case-001", "auditor-award-001", "reviewer-trans-a"]) {
      for (const [path, data] of [
        ["/evidence-delivery/requests", null],
        ["/evidence-delivery/requests", { case: caseId, applicant, kind: "written-response", received_on: "2026-12-03", review_reference: "X", contested_decision: "award" }],
        [`/evidence-delivery/requests/${body.request_id}`, null],
        [`/evidence-delivery/requests/${body.request_id}/packages`, {}],
        [`/evidence-delivery/requests/${body.request_id}/audit`, null],
      ]) {
        const denied = await request(base, path, outsider, data);
        assert.equal(denied.status, 403, `${outsider} ${path}`);
        assert.doesNotMatch(await denied.text(), /SYNTH-CONFIDENTIAL|org-silver-birch/);
      }
    }
    assert.equal((await register(base, { case: "SYN-LIMIT-001" })).response.status, 403);
    assert.equal((await register(base, { applicant: "org-unknown" })).response.status, 400);
    assert.equal((await request(base, "/evidence-delivery/requests", "unknown-identity")).status, 403);
    const audit = await (await request(base, `/evidence-delivery/requests/${body.request_id}/audit`, auditor)).json();
    assert.ok(audit.events.some((event) => event.action === "access-denied" && event.actor === "supplier-amber-pine"));
  });
});

test("a package is assembled from authoritative records with a verifiable manifest and a supplier-scoped party rendition", async () => {
  await workspace(async (base) => {
    const { body: registered } = await register(base);
    const { response, body: assembled } = await assemble(base, registered.request_id);
    assert.equal(response.status, 201);
    assert.equal(assembled.status, "awaiting-release-approval");
    assert.equal(assembled.manifest.source, "authoritative-workspace-records");
    assert.equal(assembled.manifest.analytics_used, false);
    assert.equal(assembled.manifest.completeness, "unknown");
    assert.equal(assembled.manifest_hash, sha256(canonical(assembled.manifest)));
    const authoritative = new Set(["review_procedures", "award_rubrics", "offer_tenders", "offer_versions", "offer_submissions",
      "offer_submission_evidence", "offer_reviews", "award_assessments", "award_comparisons", "award_decisions",
      "award_signatures", "common_clarifications", "supplier_questions"]);
    assert.ok(assembled.manifest.items.length > 0);
    for (const item of assembled.manifest.items) assert.ok(authoritative.has(item.source), item.source);
    assert.ok(assembled.manifest.items.some((item) => item.source === "offer_versions" && item.supplier_scope === "org-silver-birch" && item.confidentiality === "supplier-confidential"));

    // Before a human releases the package, nothing can be exported.
    assert.equal((await request(base, `/evidence-delivery/packages/${assembled.package_id}/export?rendition=party`, officer)).status, 409);
    const approval = await request(base, `/evidence-delivery/packages/${assembled.package_id}/decision`, approver, {
      decision: "approved", manifest_hash: assembled.manifest_hash, note: "Synthetic release check",
    });
    assert.equal(approval.status, 200);

    const full = await (await request(base, `/evidence-delivery/packages/${assembled.package_id}/export?rendition=review-body`, officer)).json();
    assert.equal(full.external_tenant_access, false);
    assert.equal(full.manifest_hash, assembled.manifest_hash);
    assert.equal(full.items.length, assembled.manifest.items.length);
    for (const item of full.items) {
      const listed = assembled.manifest.items.find((entry) => entry.item_id === item.item_id);
      assert.equal(sha256(canonical(item.record)), listed.sha256);
    }
    assert.match(JSON.stringify(full), /SYNTH-CONFIDENTIAL-B-CURRENT/);
    assert.equal(sha256(canonical(full.items)), assembled.manifest.renditions["review-body"].sha256);

    const partyResponse = await request(base, `/evidence-delivery/packages/${assembled.package_id}/export?rendition=party`, officer);
    assert.match(partyResponse.headers.get("content-disposition"), /attachment/);
    const partyText = await partyResponse.text();
    const party = JSON.parse(partyText);
    assert.match(partyText, /SYNTH-CONFIDENTIAL-A-CURRENT/);
    assert.doesNotMatch(partyText, /SYNTH-CONFIDENTIAL-B-CURRENT|org-silver-birch|offer-B-v1|evidence-B-v1/);
    assert.ok(party.items.every((item) => item.supplier_scope === null || item.supplier_scope === applicant));
    assert.equal(sha256(canonical(party.items)), assembled.manifest.renditions.party.sha256);
    // The withheld statement must not reveal how many other suppliers or records exist.
    assert.deepEqual(Object.keys(party.withheld).sort(), ["basis", "legal_determination", "policy"]);
    assert.equal(party.withheld.policy, "synthetic-review-disclosure-v1");
    assert.doesNotMatch(JSON.stringify(party.withheld), /\d+ (record|item|supplier)/);
  });
});

test("evidence packages exclude another case's offer evidence when action IDs coincide", async () => {
  await workspace(async (base) => {
    assert.equal((await request(base, "/limits/SYN-LIMIT-001/publish", "officer-case-001", {
      policy_version: "policy-limits-v3", maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000",
    })).status, 201);
    assert.equal((await request(base, "/access/grants", "admin-amber-pine", {
      subject: "supplier-amber-pine", organisation: "org-amber-pine", case: "SYN-LIMIT-001", action: "submit-offer",
    })).status, 303);
    const submission = await request(base, "/supplier/cases/SYN-LIMIT-001/offers", "supplier-amber-pine", {
      action_id: "fixture-offer-A-v2", offer_version: "offer-A-v1", signed_version: "offer-A-v1", amount_eur: "50000",
      evidence_ids: "evidence-A-v1-spec,evidence-A-v1-price", confidential_content: "SYNTHETIC-CONFIDENTIAL-OFFER-A-7f31c4",
    }, { "x-synthetic-secondary-confirmation": "positive" });
    assert.equal(submission.status, 201);

    const { body: registered } = await register(base);
    const { body: assembled } = await assemble(base, registered.request_id);
    const approval = await request(base, `/evidence-delivery/packages/${assembled.package_id}/decision`, approver, {
      decision: "approved", manifest_hash: assembled.manifest_hash,
    });
    assert.equal(approval.status, 200);
    const exported = await (await request(base, `/evidence-delivery/packages/${assembled.package_id}/export?rendition=review-body`, officer)).json();
    const evidence = exported.items.filter((item) => item.source === "offer_submission_evidence");
    assert.ok(evidence.length > 0);
    assert.ok(evidence.every((item) => item.record.tender_id === caseId));
    assert.doesNotMatch(JSON.stringify(evidence), /evidence-A-v1-price|Synthetic A price evidence/);
  });
});

test("legacy released packages export only while their case-less evidence can be bound to the case", async () => {
  const database = `legacy-evidence-package-${process.pid}.sqlite`;
  let packageId;
  try {
    await workspace(async (base) => {
      const { body: registered } = await register(base);
      const { body: assembled } = await assemble(base, registered.request_id);
      packageId = assembled.package_id;
      assert.equal((await request(base, `/evidence-delivery/packages/${packageId}/decision`, approver, {
        decision: "approved", manifest_hash: assembled.manifest_hash,
      })).status, 200);
    }, database);
    const db = new DatabaseSync(resolve(root, database));
    const pack = db.prepare("SELECT * FROM evidence_delivery_packages WHERE package_id = ?").get(packageId);
    const items = JSON.parse(pack.items_json);
    for (const item of items.filter((entry) => entry.source === "offer_submission_evidence")) delete item.record.tender_id;
    const manifest = JSON.parse(pack.manifest_json);
    manifest.items = items.map(({ record, ...item }) => ({ ...item, sha256: sha256(canonical(record)) }));
    manifest.renditions["review-body"].sha256 = sha256(canonical(items));
    manifest.renditions.party.sha256 = sha256(canonical(items.filter((item) =>
      item.supplier_scope === null || item.supplier_scope === applicant)));
    db.prepare("UPDATE evidence_delivery_packages SET items_json = ?, manifest_json = ?, manifest_hash = ? WHERE package_id = ?")
      .run(JSON.stringify(items), JSON.stringify(manifest), sha256(canonical(manifest)), packageId);
    db.close();
    await workspace(async (base) => {
      assert.equal((await request(base, `/evidence-delivery/packages/${packageId}/export?rendition=review-body`, officer)).status, 200);
    }, database);
    const changed = new DatabaseSync(resolve(root, database));
    changed.prepare("DELETE FROM offer_submission_evidence WHERE tender_id = ? AND action_id = ?")
      .run(caseId, "fixture-offer-A-v2");
    changed.close();
    await workspace(async (base) => {
      const result = await request(base, `/evidence-delivery/packages/${packageId}/export?rendition=review-body`, officer);
      assert.equal(result.status, 409);
      assert.equal((await result.json()).status, "package-crosses-case-boundary");
    }, database);
  } finally {
    for (const suffix of ["", "-shm", "-wal"]) rmSync(resolve(root, database + suffix), { force: true });
  }
});

test("release needs a second authorised human and the exact manifest; changed records make the package stale", async () => {
  await workspace(async (base) => {
    const { body: registered } = await register(base);
    const { body: assembled } = await assemble(base, registered.request_id);
    const decide = (identity, fields) => request(base, `/evidence-delivery/packages/${assembled.package_id}/decision`, identity, {
      decision: "approved", manifest_hash: assembled.manifest_hash, note: "Synthetic", ...fields,
    });
    assert.equal((await decide(officer)).status, 403);
    assert.equal((await decide("agent-amber-pine-01")).status, 403);
    assert.equal((await decide(approver, { manifest_hash: "0".repeat(64) })).status, 409);
    assert.equal((await decide(approver, { decision: "maybe" })).status, 400);

    // The authoritative case record changes after assembly: the officer opens the offers.
    assert.equal((await request(base, `/officer/cases/${caseId}/reviews/open`, "officer-case-001", {})).status, 201);
    const stale = await decide(approver);
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).status, "stale-package");
    assert.equal((await request(base, `/evidence-delivery/packages/${assembled.package_id}/export?rendition=party`, officer)).status, 409);

    const { body: fresh } = await assemble(base, registered.request_id);
    assert.notEqual(fresh.manifest_hash, assembled.manifest_hash);
    const rejected = await request(base, `/evidence-delivery/packages/${fresh.package_id}/decision`, approver, {
      decision: "rejected", manifest_hash: fresh.manifest_hash, note: "Synthetic rejection",
    });
    assert.equal(rejected.status, 200);
    assert.equal((await request(base, `/evidence-delivery/packages/${fresh.package_id}/export?rendition=party`, officer)).status, 409);
    const { body: third } = await assemble(base, registered.request_id);
    assert.equal((await request(base, `/evidence-delivery/packages/${third.package_id}/decision`, approver, {
      decision: "approved", manifest_hash: third.manifest_hash, note: "Synthetic release",
    })).status, 200);
    const view = await (await request(base, `/evidence-delivery/requests/${registered.request_id}`, approver)).json();
    assert.equal(view.status, "released");
    assert.equal(view.released_package_id, third.package_id);
  });
});

test("delivery is staff-attested against the deadline and every step is in a tamper-evident audit trail", async () => {
  await workspace(async (base) => {
    const { body: onTime } = await register(base);
    const { body: late } = await register(base, { received_on: "2026-11-02", review_reference: "SYNTHETIC-VAKO-0009" });
    assert.equal(late.due_on, "2026-11-05");
    const { body: future } = await register(base, { review_reference: "SYNTHETIC-VAKO-0011" });
    const { body: futurePackage } = await assemble(base, future.request_id);
    await request(base, `/evidence-delivery/packages/${futurePackage.package_id}/decision`, approver, {
      decision: "approved", manifest_hash: futurePackage.manifest_hash, note: "Synthetic release",
    });
    assert.equal((await request(base, `/evidence-delivery/requests/${future.request_id}/delivery`, officer, {
      delivered_on: "2999-01-01", channel_reference: "SYNTHETIC-FUTURE",
    })).status, 400);
    for (const registered of [onTime, late]) {
      const { body: assembled } = await assemble(base, registered.request_id);
      assert.equal((await request(base, `/evidence-delivery/requests/${registered.request_id}/delivery`, officer, {
        delivered_on: "2026-12-04", channel_reference: "SYNTHETIC-REGISTER-UPLOAD-1",
      })).status, 409);
      await request(base, `/evidence-delivery/packages/${assembled.package_id}/decision`, approver, {
        decision: "approved", manifest_hash: assembled.manifest_hash, note: "Synthetic release",
      });
      await request(base, `/evidence-delivery/packages/${assembled.package_id}/export?rendition=review-body`, officer);
    }
    const delivered = await request(base, `/evidence-delivery/requests/${onTime.request_id}/delivery`, officer, {
      delivered_on: "2026-12-04", channel_reference: "SYNTHETIC-REGISTER-UPLOAD-1",
    });
    assert.equal(delivered.status, 201);
    const deliveredBody = await delivered.json();
    assert.equal(deliveredBody.timeliness, "within-deadline");
    assert.equal((await request(base, `/evidence-delivery/requests/${onTime.request_id}/delivery`, officer, {
      delivered_on: "2026-12-04", channel_reference: "SYNTHETIC-REGISTER-UPLOAD-1",
    })).status, 409);
    assert.equal(deliveredBody.delivery_observation, "staff-attested-not-platform-observed");
    const lateBody = await (await request(base, `/evidence-delivery/requests/${late.request_id}/delivery`, officer, {
      delivered_on: "2026-12-04", channel_reference: "SYNTHETIC-REGISTER-UPLOAD-2",
    })).json();
    assert.equal(lateBody.timeliness, "after-deadline");

    const list = await (await request(base, "/evidence-delivery/requests?as_of=2026-12-07", officer)).json();
    assert.equal(list.external_tenant_access, false);
    assert.deepEqual(list.requests.map((item) => item.status), ["delivery-recorded", "delivery-recorded", "released"]);
    const open = await register(base, { received_on: "2026-11-02", review_reference: "SYNTHETIC-VAKO-0010" });
    const tracked = await (await request(base, "/evidence-delivery/requests?as_of=2026-12-07", officer)).json();
    assert.equal(tracked.requests.find((item) => item.request_id === open.body.request_id).deadline_state, "overdue");
    const earlier = await (await request(base, "/evidence-delivery/requests?as_of=2026-11-04", officer)).json();
    assert.equal(earlier.requests.find((item) => item.request_id === open.body.request_id).deadline_state, "within-deadline");

    assert.equal((await request(base, `/evidence-delivery/requests/${onTime.request_id}/audit`, officer)).status, 403);
    const audit = await (await request(base, `/evidence-delivery/requests/${onTime.request_id}/audit`, auditor)).json();
    assert.deepEqual(audit.events.map((event) => `${event.actor}:${event.action}`), [
      `${officer}:request-registered`, `${officer}:package-assembled`, `${officer}:delivery-refused`,
      `${approver}:release-approved`, `${officer}:package-exported`, `${officer}:delivery-recorded`,
      `${officer}:delivery-refused`, `${officer}:access-denied`,
    ]);
    assert.equal(audit.chain_verified, true);
    assert.equal(audit.integrity_scope, "same-application-hash-chain-not-independent");
    let previous = "";
    for (const event of audit.events) {
      const { event_hash, ...content } = event;
      assert.equal(content.previous_hash, previous);
      assert.equal(event_hash, sha256(canonical(content)));
      previous = event_hash;
    }
    assert.doesNotMatch(JSON.stringify(audit), /SYNTH-CONFIDENTIAL/);
  });
});
