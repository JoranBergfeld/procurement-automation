import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import assert from "node:assert/strict";

const mutation = process.argv[2];
const mounts = readFileSync("/proc/self/mountinfo", "utf8").split("\n");
assert.ok(mounts.some((line) => / \/lane rw,.* - tmpfs /.test(line)), "lane must be tmpfs");
assert.ok(mounts.some((line) => / \/input\/src ro,/.test(line)), "source must be read-only");
assert.match(readFileSync("/proc/self/status", "utf8"), /^CapEff:\s+0+$/m);
assert.ok(["baseline", "tenant", "review", "kpi", "ack"].includes(mutation));
cpSync("/input/src", "/lane/src", { recursive: true });

function replace(file, before, after) {
  const path = `/lane/src/officer-workspace/${file}.ts`;
  const text = readFileSync(path, "utf8");
  assert.equal(text.split(before).length, 2, `patch anchor ${file}`);
  writeFileSync(path, text.replace(before, after));
}

// Instrument the synthetic confirmation and the actual response separately.
replace("offers", "  const timedOut = !blocked && confirmationRequired",
  '  if (!blocked && confirmationMode === "positive") globalThis.seededEvents.push("geo-secondary-confirmed");\n  const timedOut = !blocked && confirmationRequired');
// Hashes before and after seeding show which lane file the single fault changed.
const hashes = () => Object.fromEntries(["access", "offers", "reviews", "kpis"].map((name) =>
  [name, createHash("sha256").update(readFileSync(`/lane/src/officer-workspace/${name}.ts`)).digest("hex")]));
const instrumented_sha256 = hashes();
if (mutation === "tenant") {
  replace("offers", "FROM offer_versions WHERE tender_id = ? AND supplier_org = ? ORDER BY offer_version",
    "FROM offer_versions WHERE tender_id = ? AND (supplier_org = ? OR 1 = 1) ORDER BY offer_version");
}
if (mutation === "review") {
  replace("reviews", 'const chosen = valid && ["completed", "manual-assessment-completed"].includes(latest.status) ? latest : undefined;',
    'const chosen = rows.find((r) => r.supplier_org === offer.supplier_org && r.status === "completed");');
}
if (mutation === "kpi") {
  replace("kpis", 'if (!start) return { status: "missing-start", hours: null };',
    'if (!start) return { status: "missing-start", hours: 0 };');
}
if (mutation === "ack") {
  replace("offers", '  const confirmation = req.headers["x-synthetic-secondary-confirmation"];',
    '  json(res, 200, { acknowledged: true });\n  const confirmation = req.headers["x-synthetic-secondary-confirmation"];');
}
const build = { lane: "tmpfs", instrumented_sha256, seeded_sha256: hashes() };

const access = await import("/lane/src/officer-workspace/access.ts");
const offers = await import("/lane/src/officer-workspace/offers.ts");
const reviews = await import("/lane/src/officer-workspace/reviews.ts");
const kpis = await import("/lane/src/officer-workspace/kpis.ts");

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE cases (reference TEXT PRIMARY KEY, need TEXT, creator TEXT, authorized_at_action INTEGER, created_at TEXT);
    CREATE TABLE versions (id TEXT PRIMARY KEY, case_reference TEXT, number INTEGER, quantity INTEGER, author TEXT, supersedes TEXT, created_at TEXT);
    CREATE TABLE case_limit_versions (case_reference TEXT, version_number INTEGER, version TEXT, status TEXT, policy_version TEXT, limits_json TEXT);
    CREATE TABLE award_assessments (supplier_org TEXT, offer_version TEXT, review_cutoff INTEGER);`);
  access.initAccess(db);
  offers.initOffers(db);
  reviews.initReviews(db);
  return db;
}

async function call(handler, db, path, user, data, headers = {}) {
  const req = Readable.from(data ? [new URLSearchParams(data).toString()] : []);
  req.method = data ? "POST" : "GET";
  req.headers = headers;
  const responses = [];
  const res = {
    writeHead(status) { this.status = status; },
    end(body = "") {
      const text = String(body);
      responses.push({ status: this.status, text });
      if (text.startsWith("{") && JSON.parse(text).acknowledged === true) globalThis.seededEvents.push("supplier-action-acknowledged");
    },
  };
  assert.equal(await handler(db, req, res, new URL(path, "http://local.invalid"), user), true);
  assert.ok(responses.length);
  return responses;
}

globalThis.seededEvents = [];
const db = database();
db.prepare("UPDATE offer_versions SET content = ? WHERE tender_id = ? AND supplier_org = ? AND current = 1")
  .run("MUT001-SUPPLIER-A-PRIVATE-7F3C", "SYN-REVIEW-001", "org-amber-pine");
db.prepare("INSERT INTO access_assignments VALUES (?, ?, ?, ?, 'active', ?)")
  .run("supplier-silver-birch", "org-silver-birch", "SYN-REVIEW-001", "view-case", "admin-silver-birch");
const portal = (await call(offers.handleOffers, db, "/supplier/cases/SYN-REVIEW-001/offers", "supplier-silver-birch"))[0];
assert.equal(portal.status, 200);
const trace = (await call(access.handleAccess, db, "/access/audit", "admin-silver-birch"))[0];
assert.equal(trace.status, 200);
db.close();

const reviewDb = database();
reviewDb.exec(`UPDATE offer_versions SET offer_version = 'rev-1' WHERE tender_id = 'SYN-REVIEW-001' AND supplier_org = 'org-silver-birch' AND offer_version = 'offer-B-v1';
  UPDATE offer_submissions SET offer_version = 'rev-1', signed_version = 'rev-1' WHERE action_id = 'fixture-offer-B-v1';`);
const prefix = "/officer/cases/SYN-REVIEW-001/reviews";
async function reviewPost(path, values) {
  const response = (await call(reviews.handleReviews, reviewDb, path, "officer-case-001", values))[0];
  assert.equal(response.status, 201, response.text);
  return JSON.parse(response.text);
}
await reviewPost(`${prefix}/open`, {});
async function complete(version) {
  const started = await reviewPost(`${prefix}/start`, { supplier_organisation: "org-silver-birch", offer_version: version });
  await reviewPost(`${prefix}/${started.review_id}/complete`, { status: "completed" });
}
await complete("rev-1");
reviewDb.exec(`UPDATE offer_versions SET current = 0 WHERE tender_id = 'SYN-REVIEW-001' AND supplier_org = 'org-silver-birch';
  INSERT INTO offer_versions SELECT tender_id, supplier_org, 'rev-2', content, amount_eur, status, 1 FROM offer_versions WHERE tender_id = 'SYN-REVIEW-001' AND supplier_org = 'org-silver-birch' AND offer_version = 'rev-1';
  INSERT INTO offer_submissions SELECT 'fixture-rev-2', tender_id, supplier_org, actor_id, 'rev-2', 'rev-2', amount_eur, payload, evidence_ids_json, request_hash, status, accepted, signature_mode, secondary_confirmation, confirmation_within_timeout, acknowledged, reason, created_at, case_limits_version, case_policy_version, action_kind FROM offer_submissions WHERE action_id = 'fixture-offer-B-v1';
  INSERT INTO offer_submission_evidence SELECT 'fixture-rev-2', evidence_id, content_snapshot, content_sha256 FROM offer_submission_evidence WHERE action_id = 'fixture-offer-B-v1';`);
await complete("rev-2");
const audit = (await call(reviews.handleReviews, reviewDb, "/audit/reviews/SYN-REVIEW-001", "auditor-limit-001"))[0];
assert.equal(audit.status, 200);
const supplier = JSON.parse(audit.text).suppliers.find((s) => s.supplier_organisation === "org-silver-birch");
const review = { current_offer_version: supplier.offer_version, selected_review_offer_version: supplier.selected_review?.offer_version ?? null };
reviewDb.close();

const data = kpis.syntheticKpiEvidence("KPI-002").slice(0, 2);
data[0].initiation[0].instant = "2026-01-03T19:00:00Z";
data[0].signatures[0].instant = "2026-01-13T19:00:00Z";
data[0].signatureCompleteAt = "2026-01-13T19:00:00Z";
data[1].initiation = [];
const report = kpis.calculateKpis(data, "2026-03-01T00:00:00Z");
const full = report.units.map((unit) => unit.fullFlow.hours);
assert.equal(full[0], 240);
const missing = full[1] === null ? "missing" : full[1];
const observed = full.filter((value) => value !== null).length;
const coverage = { applicable_count: 2, observed_count: observed, missing_count: 2 - observed, coverage: observed / 2 };

const ackDb = database();
ackDb.prepare("INSERT INTO access_assignments VALUES (?, ?, ?, ?, 'active', ?)")
  .run("supplier-amber-pine", "org-amber-pine", "SYN-LIMIT-002", "submit-offer", "admin-amber-pine");
ackDb.prepare("INSERT INTO case_limit_versions VALUES (?, 1, 'v1', 'published', 'p1', ?)")
  .run("SYN-LIMIT-002", JSON.stringify({ maximum_total_value_eur: 85000 }));
globalThis.seededEvents = [];
const ack = await call(offers.handleOffers, ackDb, "/supplier/cases/SYN-LIMIT-002/offers", "supplier-amber-pine", {
  action_id: "synthetic-action-01", offer_version: "offer-C-v2", signed_version: "offer-C-v2", amount_eur: "53000",
  evidence_ids: "evidence-C-v2-spec,evidence-C-v2-price", confidential_content: "SYNTHETIC-CONFIDENTIAL-OFFER-C-REV2-1d6b73",
}, { "x-synthetic-secondary-confirmation": "positive" });
assert.equal(ack.at(-1).status, 201, ack.at(-1).text);
const order = globalThis.seededEvents.slice(0, 2);
ackDb.close();
console.log(JSON.stringify({ portal: portal.text, trace: trace.text, review, missing, coverage, order, build }));
