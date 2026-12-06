import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { checkNegotiationPermission, handleNegotiation, initNegotiation, negotiationLegalBasis } from "../../src/officer-workspace/negotiation.ts";
import { handleBuyerNegotiation } from "../../src/officer-workspace/buyer-negotiation.ts";
import {
  evaluateNegotiation, evaluatePosition, negotiationRules, validateEnvelope, valueBand,
  minimumTenderDate, simpleStandstillDate,
} from "../../src/officer-workspace/negotiation-rules.ts";

const facts = {
  procedureStart: "2026-12-05", contractKind: "supplies", buyerType: "central", estimatedValueEur: 85_000,
  procedure: "simple-procedure", documentsPublished: true, negotiationAnnounced: true,
  conditions: "Price and delivery are negotiable in writing with eligible tenderers.",
  buyerRules: { version: "buyer-v1", permitsNegotiation: true, allowedTerms: ["price", "delivery"] },
  publishedTerms: ["price", "delivery"], finalOffersInvited: false, synthetic: true,
  tenderDeadline: "2026-12-21", calendar: { version: "test-calendar-v1", holidays: [] },
  termDefinitions: {
    price: { kind: "price", unit: "eur-cents", label: "price" },
    delivery: { kind: "commercial", unit: "days", label: "delivery" },
  },
};
const envelope = {
  price: { kind: "price", unit: "eur-cents", label: "price", baseline: 1_000_000, minimum: 800_000, maximum: 950_000 },
  delivery: { kind: "commercial", unit: "days", label: "delivery", baseline: 20, minimum: 10, maximum: 18 },
};

test("the versioned rule set classifies each procedure without authorising unreviewed routes", () => {
  for (const [procedure, rule] of Object.entries(negotiationRules.procedures)) {
    for (const field of ["source", "eligibility", "advanceDisclosure", "terms", "participants", "rounds",
      "finalOffers", "equalTreatmentAndConfidentiality", "periods", "reason"]) assert.ok(rule[field], `${procedure}: ${field}`);
    const outcome = evaluateNegotiation({ ...facts, procedure });
    assert.equal(outcome.allowed, rule.disposition === "synthetic-conditional", procedure);
    if (!outcome.allowed) assert.equal(outcome.reason, rule.reason, procedure);
  }
  for (const procedure of ["invented", "toString", "__proto__"]) {
    assert.equal(evaluateNegotiation({ ...facts, procedure }).allowed, false);
  }
  assert.match(negotiationRules.procedures["framework-call-off"].rounds, /one sealed written round/i);
  assert.match(negotiationRules.procedures["dynamic-purchasing-call-off"].participants, /all admitted/i);
});

test("synthetic simple periods exclude the event day, roll weekends and honour the supplied holiday calendar", () => {
  assert.equal(minimumTenderDate(facts), "2026-12-21");
  assert.equal(minimumTenderDate({ ...facts, contractKind: "works" }), "2026-12-30");
  assert.equal(minimumTenderDate({ ...facts, calendar: { version: "test-v2", holidays: ["2026-12-21"] } }), "2026-12-22");
  assert.equal(simpleStandstillDate("2026-12-04", facts.calendar), "2026-12-16");
  assert.equal(simpleStandstillDate("2026-12-04", { version: "test-v2", holidays: ["2026-12-07"] }), "2026-12-17");
  assert.equal(minimumTenderDate({ ...facts, calendar: undefined }), undefined);
  assert.equal(evaluateNegotiation({ ...facts, tenderDeadline: "2026-12-20" }).allowed, false);
});

test("threshold boundaries distinguish works, central and subcentral buyers and reject uncertain versions", () => {
  const bands = [
    ["supplies", "central", 49_999, "below-simple"], ["services", "central", 50_000, "simple"],
    ["services", "central", 139_999, "simple"], ["services", "central", 140_000, "international"],
    ["supplies", "subcentral", 215_999, "simple"], ["supplies", "subcentral", 216_000, "international"],
    ["works", "central", 99_999, "below-simple"], ["works", "central", 100_000, "simple"],
    ["works", "central", 5_403_999, "simple"], ["works", "central", 5_404_000, "international"],
  ];
  for (const [contractKind, buyerType, estimatedValueEur, expected] of bands) {
    assert.equal(valueBand({ ...facts, contractKind, buyerType, estimatedValueEur }), expected);
  }
  for (const change of [
    { procedureStart: "2026-10-31" }, { procedureStart: "2027-01-01" }, { procedureStart: "2026-02-31" },
    { contractKind: "social-services" }, { buyerType: "unknown" }, { estimatedValueEur: -1 },
    { estimatedValueEur: 1.5 }, { estimatedValueEur: NaN },
  ]) assert.equal(valueBand({ ...facts, ...change }), undefined);
  for (const estimatedValueEur of [49_999, 140_000]) {
    assert.equal(evaluateNegotiation({ ...facts, estimatedValueEur }).allowed, false);
  }
});

test("synthetic simple negotiation fails closed on missing conditions, buyer rules, final offers and legal review", () => {
  assert.equal(evaluateNegotiation(facts).allowed, true);
  for (const change of [
    { synthetic: false }, { documentsPublished: false }, { negotiationAnnounced: false }, { conditions: " " },
    { buyerRules: undefined }, { buyerRules: { ...facts.buyerRules, version: "" } },
    { buyerRules: { ...facts.buyerRules, permitsNegotiation: false } }, { publishedTerms: undefined },
    { finalOffersInvited: true }, { finalOffersInvited: undefined }, { procedureStart: "2027-01-01" },
  ]) assert.equal(evaluateNegotiation({ ...facts, ...change }).allowed, false, JSON.stringify(change));
});

test("buyer and published rules narrow multi-term price and commercial envelopes", () => {
  assert.equal(validateEnvelope(facts, envelope).allowed, true);
  assert.equal(evaluatePosition(facts, envelope, "price", 900_000).allowed, true);
  assert.equal(evaluatePosition(facts, envelope, "delivery", 11).allowed, true);
  for (const [term, value] of [["price", 799_999], ["price", 950_001], ["delivery", 10.1], ["unknown", 1]]) {
    assert.equal(evaluatePosition(facts, envelope, term, value).allowed, false);
  }
  assert.equal(validateEnvelope({ ...facts, buyerRules: { ...facts.buyerRules, allowedTerms: ["delivery"] } }, envelope).allowed, false);
  assert.equal(validateEnvelope({ ...facts, publishedTerms: ["price"] }, envelope).allowed, false);
  for (const kind of ["minimum-requirement", "award-criterion", "final-offer"]) {
    assert.equal(validateEnvelope(facts, { price: { ...envelope.price, kind } }).allowed, false);
  }
  assert.equal(validateEnvelope(facts, {}).allowed, false);
  assert.equal(validateEnvelope(facts, { price: { ...envelope.price, maximum: Infinity } }).allowed, false);
});

test("amendments can remove terms or narrow bounds but cannot widen, add or reclassify them", () => {
  const narrowed = { price: { ...envelope.price, minimum: 810_000, maximum: 940_000 } };
  assert.equal(validateEnvelope(facts, narrowed, envelope).allowed, true);
  for (const term of [
    { ...envelope.price, minimum: 799_999 }, { ...envelope.price, maximum: 950_001 },
    { ...envelope.price, baseline: 999_999 }, { ...envelope.price, unit: "euros" },
    { ...envelope.price, kind: "commercial" },
  ]) assert.equal(validateEnvelope(facts, { price: term }, envelope).allowed, false);
  assert.equal(validateEnvelope(facts, envelope, narrowed).allowed, false);
});

async function liveWorkspace(t) {
  const db = new DatabaseSync(":memory:");
  initializeWorkspace(db);
  const owner = "person-runtime-buyer";
  const calls = [];
  const inference = {
    binding: { provider: "fake", deployment: "fake", modelName: "fake", modelVersion: "1", endpointHost: "fake.invalid" },
    async complete(request) {
      calls.push(request);
      return { content: JSON.stringify({ action: "propose-negotiation-position", term: "price", proposedValue: 900_000,
        caseVersion: "PUBLIC-V1", rationale: "Price proposal for human review." }), servedModel: "fake", usage: null };
    },
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (await handleBuyerNegotiation(db, req, res, url, req.headers.authorization, inference)) return;
    if (await handleNegotiation(db, req, res, url, req.headers.authorization)) return;
    res.writeHead(404); res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(() => { db.close(); resolve(); })));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (path, data, identity = owner) => fetch(origin + path, { method: "POST",
    headers: { authorization: identity, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(data) });
  const get = (path, identity = owner) => fetch(origin + path, { headers: { authorization: identity } });
  const context = {
    procedureStart: "2026-11-02", contractKind: "supplies", buyerType: "central", estimatedValueEur: 85_000,
    tenderDeadline: "2026-11-17", calendar: facts.calendar, buyerRules: facts.buyerRules,
    publishedTerms: facts.publishedTerms, termDefinitions: facts.termDefinitions,
  };
  const createCase = () => {
    const id = `runtime-${randomUUID()}`;
    db.prepare("INSERT INTO cases VALUES (?, 'Synthetic runtime case', ?, 1, ?)").run(id, owner, new Date().toISOString());
    for (const [subject, org] of [["supplier-amber-pine", "org-amber-pine"], ["supplier-silver-birch", "org-silver-birch"]]) {
      db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, ?)").run(id, org);
      db.prepare("INSERT INTO access_assignments VALUES (?, ?, ?, 'view-case', 'active', ?)")
        .run(subject, org, id, owner);
    }
    return id;
  };
  const record = (id, overrides = {}, procedure = "simple-procedure") => post(`/negotiation/${id}/procedure`, {
    procedure_type: procedure, documents_published: "yes", documents_reference: "runtime-published-documents",
    negotiation_conditions: facts.conditions, rule_context: JSON.stringify({ ...context, ...overrides }),
  });
  const publish = (id, terms = envelope, overrides = {}) => post(`/negotiation/${id}/envelope`, {
    policy_version: negotiationRules.version, case_version: "PUBLIC-V1",
    terms: JSON.stringify(Object.fromEntries(Object.entries(terms).map(([key, term]) =>
      [key, { baseline: term.baseline, minimum: term.minimum, maximum: term.maximum }]))), ...overrides,
  });
  return { db, owner, calls, post, get, createCase, record, publish, context };
}

test("a runtime-created case negotiates price and delivery through the live gate with exact-hash approval", async (t) => {
  const { createCase, record, publish, post, get } = await liveWorkspace(t);
  const id = createCase();
  assert.equal((await record(id)).status, 201);
  assert.equal((await publish(id)).status, 201);
  const agentPath = `/cases/${id}/negotiation-agent`;
  const proposed = await post(agentPath, { operation: "draft", term: "price", objective: "Propose 900000 cents." });
  assert.equal(proposed.status, 201, await proposed.clone().text());
  const run = await proposed.json();
  assert.equal((await post(agentPath, { operation: "apply", run_id: run.runId })).status, 409);
  assert.equal((await post(agentPath, { operation: "approve", run_id: run.runId,
    output_hash: run.record.outputHash, message_hash: "stale" })).status, 409);
  assert.equal((await post(agentPath, { operation: "approve", run_id: run.runId,
    output_hash: run.record.outputHash, message_hash: run.messageHash })).status, 200);
  assert.equal((await post(agentPath, { operation: "apply", run_id: run.runId })).status, 200);
  const sent = await (await get(`/negotiation/${id}`)).json();
  assert.equal(sent.positions[0].policy_basis.system_version, negotiationRules.version);
  assert.equal(sent.positions[0].policy_basis.source, "RHS-103072026007");
  const [a, b] = await Promise.all(["supplier-amber-pine", "supplier-silver-birch"]
    .map(async (identity) => (await get(`/supplier/cases/${id}/negotiation`, identity)).json()));
  assert.equal(a.messages[0].text, b.messages[0].text);
  assert.doesNotMatch(JSON.stringify(a), /800000|950000|envelope|rationale/);
  assert.equal((await post(`/negotiation/${id}/positions`, { term: "price", value: "950001", case_version: "PUBLIC-V1" })).status, 409);
  assert.equal((await publish(id, { price: { ...envelope.price, maximum: 910_000 } },
    { case_version: "PUBLIC-V2", current_case_version: "PUBLIC-V1", reason: "Narrow the price and remove delivery." })).status, 201);
  assert.equal((await post(`/negotiation/${id}/positions`, { term: "price", value: "900000", case_version: "PUBLIC-V1" })).status, 409);
  assert.equal((await post(`/negotiation/${id}/positions`, { term: "delivery", value: "12", case_version: "PUBLIC-V2" })).status, 409);
  assert.equal((await post(`/negotiation/${id}/positions`, { term: "price", value: "900000", case_version: "PUBLIC-V2" })).status, 201);
  assert.equal((await get(`/negotiation/${id}`, "unassigned-person")).status, 403);
});

test("every procedure disposition and missing or restrictive rule context reaches the live gate", async (t) => {
  const { db, createCase, record, publish, post } = await liveWorkspace(t);
  for (const [procedure, rule] of Object.entries(negotiationRules.procedures)) {
    const id = createCase();
    assert.equal((await record(id, {}, procedure)).status, 201);
    const result = checkNegotiationPermission(db, id);
    assert.equal(result.allowed, false);
    assert.equal(result.reason, rule.disposition === "synthetic-conditional" ? "missing negotiation envelope"
      : rule.disposition === "prohibited" ? "negotiation prohibited in this procedure" : "unverified negotiation permission");
  }
  for (const change of [
    { estimatedValueEur: 49_999 }, { estimatedValueEur: 140_000 }, { procedureStart: "2026-10-31" },
    { tenderDeadline: "2026-11-03" }, { calendar: { version: "", holidays: [] } },
    { buyerRules: { ...facts.buyerRules, permitsNegotiation: false } }, { publishedTerms: [] },
  ]) {
    const id = createCase();
    const response = await record(id, change);
    if (response.status === 201) {
      assert.equal((await publish(id)).status, 409);
      assert.equal((await post(`/negotiation/${id}/positions`, { term: "price", value: "900000", case_version: "PUBLIC-V1" })).status, 409);
    } else assert.equal(response.status, 400);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM negotiation_positions WHERE case_reference = ?").get(id).n, 0);
  }
});

test("documented assumptions, switchable by configuration, are the recorded legal basis and never an approval", async (t) => {
  const { db, createCase, record, publish, post, get } = await liveWorkspace(t);
  const id = createCase();
  assert.equal((await record(id)).status, 201);
  assert.equal((await publish(id)).status, 201);
  const saved = process.env.NEGOTIATION_LEGAL_BASIS;
  t.after(() => { if (saved === undefined) delete process.env.NEGOTIATION_LEGAL_BASIS; else process.env.NEGOTIATION_LEGAL_BASIS = saved; });
  delete process.env.NEGOTIATION_LEGAL_BASIS;
  for (const value of [undefined, "documented-assumptions", "disabled", "", "approved", "qualified-legal-review"]) {
    const basis = negotiationLegalBasis(value === undefined ? {} : { NEGOTIATION_LEGAL_BASIS: value });
    assert.equal(basis.approval, null);
    assert.equal(basis.legal_review, "pending");
    assert.equal(basis.mode, value === undefined || value === "documented-assumptions" ? "documented-assumptions"
      : value === "disabled" ? "disabled" : "unrecognised", String(value));
  }
  assert.equal(checkNegotiationPermission(db, id).allowed, true);
  const sent = await post(`/negotiation/${id}/positions`, { term: "price", value: "900000", case_version: "PUBLIC-V1" });
  assert.equal(sent.status, 201);
  assert.equal((await sent.json()).legal_basis.label, "assumed in lieu of legal review — not legal approval");
  for (const value of ["disabled", "approved"]) {
    process.env.NEGOTIATION_LEGAL_BASIS = value;
    const blocked = checkNegotiationPermission(db, id);
    assert.equal(blocked.allowed, false);
    assert.match(blocked.detail, /NEGOTIATION_LEGAL_BASIS/);
    assert.equal((await post(`/negotiation/${id}/positions`, { term: "price", value: "900000", case_version: "PUBLIC-V1" })).status, 409);
  }
  delete process.env.NEGOTIATION_LEGAL_BASIS;
  const evidence = await (await get(`/negotiation/${id}`)).json();
  assert.equal(evidence.legal_basis.mode, "documented-assumptions");
  assert.equal(evidence.legal_basis.assumptions_record, "docs/assumptions/negotiation-policy.md");
  assert.equal(evidence.positions[0].legal_basis.mode, "documented-assumptions");
  assert.deepEqual(evidence.attempts.map((attempt) => attempt.legal_basis.mode), ["disabled", "unrecognised"]);
  assert.equal(evidence.system_policy.review_status, "synthetic-policy-pending-legal-review");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM negotiation_positions WHERE case_reference = ?").get(id).n, 1);
});

test("restored legacy records and approval assertions cannot bypass the new fail-closed gate", async (t) => {
  const { db, createCase, record, publish, post, context, calls } = await liveWorkspace(t);
  const id = createCase();
  db.prepare(`INSERT INTO negotiation_case_facts
    (case_reference, procedure_type, documents_published, documents_reference, negotiation_conditions, recorded_by, recorded_at)
    VALUES (?, 'simple-procedure', 1, 'legacy-documents', 'Negotiation reserved', 'legacy-officer', '2026-11-02')`).run(id);
  initNegotiation(db);
  assert.equal(checkNegotiationPermission(db, id).allowed, false);
  assert.equal((await post(`/cases/${id}/negotiation-agent`, { operation: "draft", term: "price", objective: "x" })).status, 409);
  assert.equal(calls.length, 0);
  assert.equal((await post(`/negotiation/${id}/context`, { rule_context: JSON.stringify(context) })).status, 201);
  assert.equal((await post(`/negotiation/${id}/context`, { rule_context: JSON.stringify(context) })).status, 409);
  assert.equal((await publish(id)).status, 201);
  const second = createCase();
  assert.equal((await record(second, { synthetic: true })).status, 400, "request cannot assert synthetic authority");
  const saved = process.env.DATA_HANDLING_MODE;
  try {
    process.env.DATA_HANDLING_MODE = "real-data";
    assert.equal(checkNegotiationPermission(db, id).allowed, false);
  } finally {
    if (saved === undefined) delete process.env.DATA_HANDLING_MODE; else process.env.DATA_HANDLING_MODE = saved;
  }
  db.prepare("UPDATE negotiation_policies SET review_status = 'approved' WHERE policy_version = ?").run(negotiationRules.version);
  assert.equal(checkNegotiationPermission(db, id).allowed, false, "a database approval flag is not qualified legal review");
});

test("malformed buyer bounds and restored rule context are rejected rather than bypassing restrictions", async (t) => {
  const { db, createCase, record, post, get, context, calls } = await liveWorkspace(t);
  for (const bounds of [null, [], "unbounded", { price: null }, { price: { minimum: "1", maximum: 950000 } },
    { price: { minimum: 950001, maximum: 950000 } }, { unknown: { minimum: 1, maximum: 2 } }]) {
    const id = createCase();
    assert.equal((await record(id, { buyerRules: { ...context.buyerRules, bounds } })).status, 400);
    assert.equal(db.prepare("SELECT 1 FROM negotiation_case_facts WHERE case_reference = ?").get(id), undefined);
  }
  const id = createCase();
  assert.equal((await record(id)).status, 201);
  for (const stored of ["{", JSON.stringify({ ...context, synthetic: true }),
    JSON.stringify({ ...context, buyerRules: { ...context.buyerRules, bounds: null } })]) {
    db.prepare("UPDATE negotiation_case_facts SET rule_context_json = ? WHERE case_reference = ?").run(stored, id);
    assert.equal(checkNegotiationPermission(db, id).allowed, false);
    assert.equal((await post(`/cases/${id}/negotiation-agent`, { operation: "draft", term: "price", objective: "x" })).status, 409);
    const response = await get(`/negotiation/${id}`);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).procedure.rule_context_status, "invalid");
  }
  assert.equal(calls.length, 0);
});
