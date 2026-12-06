// The seeded-defect lane's worker.
//   Inside the isolated lane:  node lane.mjs <baseline|tenant|review|kpi|ack> --isolated
//   On any machine:            LANE_SRC=<product src> LANE_DIR=<empty directory> node lane.mjs check
// `check` runs the healthy build only and confirms that every seeding point still matches the product source. It
// never seeds a defect: seeded builds exist only inside the isolated lane.
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

// One anchored single-fault change per mutation: [file, text that must occur exactly once, replacement].
const MUTATIONS = {
  tenant: ["offers", "FROM offer_versions WHERE tender_id = ? AND supplier_org = ? ORDER BY offer_version",
    "FROM offer_versions WHERE tender_id = ? AND (supplier_org = ? OR 1 = 1) ORDER BY offer_version"],
  review: ["reviews", 'const chosen = valid && ["completed", "manual-assessment-completed"].includes(latest.status) ? latest : undefined;',
    'const chosen = rows.find((r) => r.supplier_org === offer.supplier_org && r.status === "completed");'],
  kpi: ["kpis", 'if (!start) return { status: "missing-start", hours: null };',
    'if (!start) return { status: "missing-start", hours: 0 };'],
  ack: ["offers", '  const confirmation = req.headers["x-synthetic-secondary-confirmation"];',
    '  json(res, 200, { acknowledged: true });\n  const confirmation = req.headers["x-synthetic-secondary-confirmation"];'],
};

const mode = process.argv[2];
const isolated = process.argv[3] === "--isolated";
if (isolated) {
  const mounts = readFileSync("/proc/self/mountinfo", "utf8").split("\n");
  assert.ok(mounts.some((line) => / \/lane rw,.* - tmpfs /.test(line)), "lane must be tmpfs");
  assert.ok(mounts.some((line) => / \/input\/src ro,/.test(line)), "source must be read-only");
  assert.match(readFileSync("/proc/self/status", "utf8"), /^CapEff:\s+0+$/m);
  assert.ok(["baseline", ...Object.keys(MUTATIONS)].includes(mode));
} else {
  assert.equal(mode, "check", "Seeded builds run only inside the isolated lane");
  assert.ok(process.env.LANE_SRC && process.env.LANE_DIR, "check needs LANE_SRC and LANE_DIR");
}
const input = isolated ? "/input/src" : process.env.LANE_SRC;
const lane = isolated ? "/lane" : process.env.LANE_DIR;
cpSync(input, join(lane, "src"), { recursive: true });

const source = (name) => join(lane, "src", "officer-workspace", `${name}.ts`);
function replace(name, before, after, purpose) {
  const text = readFileSync(source(name), "utf8");
  assert.equal(text.split(before).length, 2, `patch anchor ${name} for ${purpose}`);
  writeFileSync(source(name), text.replace(before, after));
}

// Instrument the synthetic confirmation and the actual response separately.
replace("offers", "  const timedOut = !blocked && ",
  '  if (!blocked && confirmationMode === "positive") globalThis.seededEvents.push("geo-secondary-confirmed");\n  const timedOut = !blocked && ',
  "instrumentation");
// Hashes before and after seeding show which lane file the single fault changed.
const hashes = () => Object.fromEntries(["access", "offers", "reviews", "kpis"].map((name) =>
  [name, createHash("sha256").update(readFileSync(source(name))).digest("hex")]));
const instrumented_sha256 = hashes();
if (mode in MUTATIONS) replace(...MUTATIONS[mode], mode);
if (mode === "check") {
  // Every seeding point must still match exactly once, so a moved line is seen before the lane runs.
  for (const [name, [file, before]] of Object.entries(MUTATIONS)) {
    assert.equal(readFileSync(source(file), "utf8").split(before).length, 2, `patch anchor ${file} for ${name}`);
  }
}
const build = { lane: isolated ? "tmpfs" : "unisolated-check", instrumented_sha256, seeded_sha256: hashes(),
  ...(mode === "check" ? { seeding_points_found: Object.keys(MUTATIONS) } : {}) };

const load = (path) => import(pathToFileURL(join(lane, "src", path)).href);
const access = await load("officer-workspace/access.ts");
const limits = await load("officer-workspace/limits.ts");
const offers = await load("officer-workspace/offers.ts");
const reviews = await load("officer-workspace/reviews.ts");
const kpis = await load("officer-workspace/kpis.ts");
const { syntheticKpiEvidence } = await load("campaign/fixtures/reporting.ts");
const { initializeWorkspace } = await load("storage/initialize.ts");

// The product's own schema and seed, so the lane follows the product when a table changes.
function database() {
  const db = new DatabaseSync(":memory:");
  initializeWorkspace(db, "test");
  return db;
}

async function call(handler, db, path, user, data, headers = {}) {
  const req = Readable.from(data ? [new URLSearchParams(data).toString()] : []);
  req.method = data ? "POST" : "GET";
  req.headers = headers;
  const responses = [];
  const res = {
    setHeader() {},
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

// Fixtures are set up through the product's own routes wherever it has one.
async function grant(db, administrator, subject, organisation, tender, action) {
  const granted = (await call(access.handleAccess, db, "/access/grants", administrator, { subject, organisation, case: tender, action }))[0];
  assert.equal(granted.status, 303, `grant ${action} on ${tender}: ${granted.text}`);
}
// Copies rows under a new identity whatever columns the table has.
function cloneRows(db, table, where, changes) {
  const rows = db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all();
  assert.ok(rows.length, `fixture rows in ${table}`);
  for (const row of rows) {
    const next = { ...row, ...changes }, columns = Object.keys(next);
    db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...columns.map((column) => next[column]));
  }
}

globalThis.seededEvents = [];
const db = database();
db.prepare("UPDATE offer_versions SET content = ? WHERE tender_id = ? AND supplier_org = ? AND current = 1")
  .run("MUT001-SUPPLIER-A-PRIVATE-7F3C", "SYN-REVIEW-001", "org-amber-pine");
await grant(db, "admin-silver-birch", "supplier-silver-birch", "org-silver-birch", "SYN-REVIEW-001", "view-case");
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
reviewDb.exec("UPDATE offer_versions SET current = 0 WHERE tender_id = 'SYN-REVIEW-001' AND supplier_org = 'org-silver-birch'");
cloneRows(reviewDb, "offer_versions", "tender_id = 'SYN-REVIEW-001' AND supplier_org = 'org-silver-birch' AND offer_version = 'rev-1'", { offer_version: "rev-2", current: 1 });
cloneRows(reviewDb, "offer_submissions", "action_id = 'fixture-offer-B-v1'", { action_id: "fixture-rev-2", offer_version: "rev-2", signed_version: "rev-2" });
cloneRows(reviewDb, "offer_submission_evidence", "action_id = 'fixture-offer-B-v1'", { action_id: "fixture-rev-2" });
await complete("rev-2");
const audit = (await call(reviews.handleReviews, reviewDb, "/audit/reviews/SYN-REVIEW-001", "auditor-limit-001"))[0];
assert.equal(audit.status, 200);
const supplier = JSON.parse(audit.text).suppliers.find((s) => s.supplier_organisation === "org-silver-birch");
const review = { current_offer_version: supplier.offer_version, selected_review_offer_version: supplier.selected_review?.offer_version ?? null };
reviewDb.close();

const data = syntheticKpiEvidence("KPI-002").slice(0, 2);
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
await grant(ackDb, "admin-amber-pine", "supplier-amber-pine", "org-amber-pine", "SYN-LIMIT-002", "submit-offer");
const published = (await call(limits.handleLimits, ackDb, "/limits/SYN-LIMIT-002/publish", "officer-case-001",
  { policy_version: "policy-limits-v7", maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000" }))[0];
assert.equal(published.status, 201, published.text);
globalThis.seededEvents = [];
const ack = await call(offers.handleOffers, ackDb, "/supplier/cases/SYN-LIMIT-002/offers", "supplier-amber-pine", {
  action_id: "synthetic-action-01", offer_version: "offer-C-v2", signed_version: "offer-C-v2", amount_eur: "53000",
  evidence_ids: "evidence-C-v2-spec,evidence-C-v2-price", confidential_content: "SYNTHETIC-CONFIDENTIAL-OFFER-C-REV2-1d6b73",
}, { "x-synthetic-secondary-confirmation": "positive" });
assert.equal(ack.at(-1).status, 201, ack.at(-1).text);
const order = globalThis.seededEvents.slice(0, 2);
ackDb.close();
console.log(JSON.stringify({ portal: portal.text, trace: trace.text, review, missing, coverage, order, build }));
