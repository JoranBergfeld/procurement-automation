import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createOfficerServer, closeWorkspaceServers } from "../../src/officer-workspace/server.ts";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { openLocalWorkspace } from "../../src/storage/workspace.ts";
import { campaignOutcomes, loadCampaign } from "../../src/reporting/campaign.ts";
import { campaignSystemCases } from "../../src/reporting/baseline-campaign.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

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

async function request(base, path, identity, data, confirmation) {
  const login = await fetch(`${base}/login?identity=${encodeURIComponent(identity)}`, { redirect: "manual" });
  const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? `mock_session=${identity}`;
  return fetch(base + path, {
    method: data ? "POST" : "GET",
    headers: { cookie, ...(data ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      ...(confirmation ? { "x-synthetic-secondary-confirmation": confirmation } : {}) },
    body: data ? new URLSearchParams(data) : undefined,
    redirect: "manual",
  });
}

test("a supplier declares its own SME status with provenance; other organisations remain unknown", async () => {
  await workspace(async (base) => {
    const path = "/supplier/organisation/sme";
    const missing = await request(base, path, "supplier-amber-pine");
    assert.deepEqual(await missing.json(), { organisation: "org-amber-pine", status: "unknown", provenance: null });
    const recorded = await request(base, path, "supplier-amber-pine", { status: "yes" });
    assert.equal(recorded.status, 201);
    const declaration = await recorded.json();
    assert.equal(declaration.organisation, "org-amber-pine");
    assert.equal(declaration.status, "yes");
    assert.equal(declaration.provenance.source, "supplier-self-declaration");
    assert.equal(declaration.provenance.method, "onboarding-self-declaration");
    assert.equal(declaration.provenance.actor, "supplier-amber-pine");
    assert.ok(Number.isFinite(Date.parse(declaration.provenance.recordedAt)));
    assert.deepEqual(await (await request(base, path, "supplier-amber-pine")).json(), declaration);
    assert.equal((await request(base, path, "agent-amber-pine-01", { status: "no" })).status, 403);
    assert.equal((await request(base, path, "supplier-amber-pine", { status: "maybe" })).status, 400);
    const other = await (await request(base, path, "supplier-silver-birch")).json();
    assert.equal(other.status, "unknown");
    assert.equal(other.provenance, null);
  });
});

test("an unavailable business-register check is explicit and does not replace the declaration", async () => {
  await workspace(async (base) => {
    const path = "/supplier/organisation/sme";
    await request(base, path, "supplier-amber-pine", { status: "yes" });
    const before = await (await request(base, path, "supplier-amber-pine")).json();
    const response = await request(base, `${path}/register-check`, "supplier-amber-pine", {});
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      status: "unavailable", reason: "business-register integration is not configured",
    });
    assert.deepEqual(await (await request(base, path, "supplier-amber-pine")).json(), before);
  });
});

test("a configured register adapter records its result and provenance separately from the supplier declaration", async () => {
  const calls = [];
  const store = await openLocalWorkspace(":memory:", initializeWorkspace);
  const server = createOfficerServer(store, undefined, { keyRequired: false, businessRegister: {
    async check(organisation, status) {
      calls.push([organisation, status]);
      return { status: "checked", result: "mismatch", source: "synthetic-register",
        method: "synthetic-lookup", checkedAt: "2026-12-01T10:00:00.000Z" };
    },
  } });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${server.address().port}`;
    const path = "/supplier/organisation/sme";
    await request(base, path, "supplier-amber-pine", { status: "yes" });
    const checked = await request(base, `${path}/register-check`, "supplier-amber-pine", {});
    assert.equal(checked.status, 201);
    const evidence = await checked.json();
    assert.deepEqual(calls, [["org-amber-pine", "yes"]]);
    assert.deepEqual([evidence.result, evidence.source, evidence.method, evidence.checkedAt, evidence.actor],
      ["mismatch", "synthetic-register", "synthetic-lookup", "2026-12-01T10:00:00.000Z", "supplier-amber-pine"]);
    assert.equal(evidence.appliesToCurrentDeclaration, true);
    assert.ok(Number.isFinite(Date.parse(evidence.recordedAt)));
    assert.deepEqual(await (await request(base, `${path}/register-check`, "supplier-amber-pine")).json(), evidence);
    assert.equal((await (await request(base, path, "supplier-amber-pine")).json()).status, "yes");
    await request(base, path, "supplier-amber-pine", { status: "no" });
    const earlierCheck = await (await request(base, `${path}/register-check`, "supplier-amber-pine")).json();
    assert.equal(earlierCheck.declaredStatus, "yes");
    assert.equal(earlierCheck.appliesToCurrentDeclaration, false);
  } finally {
    await closeWorkspaceServers(store, [server]);
  }
});

test("a representative reconfirms SME status for one offer action and cannot rewrite it after submission", async () => {
  await workspace(async (base) => {
    const tender = "SYN-LIMIT-001", actionId = "submit-sme-001";
    await request(base, "/supplier/organisation/sme", "supplier-amber-pine", { status: "yes" });
    const grant = await request(base, "/access/grants", "admin-amber-pine", {
      subject: "supplier-amber-pine", organisation: "org-amber-pine", case: tender, action: "submit-offer",
    });
    assert.equal(grant.status, 303);
    const limits = await request(base, `/limits/${tender}/publish`, "officer-case-001", {
      policy_version: "policy-limits-v3", maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000",
    });
    assert.equal(limits.status, 201);
    const path = `/supplier/cases/${tender}/sme`;
    assert.equal((await request(base, path, "supplier-silver-birch", { action_id: actionId, status: "no" })).status, 403);
    assert.equal((await request(base, path, "agent-amber-pine-01", { action_id: actionId, status: "yes" })).status, 403);
    const confirmation = await request(base, path, "supplier-amber-pine", { action_id: actionId, status: "yes" });
    assert.equal(confirmation.status, 201);
    const evidence = await confirmation.json();
    assert.deepEqual([evidence.organisation, evidence.case, evidence.actionId, evidence.status], ["org-amber-pine", tender, actionId, "yes"]);
    assert.deepEqual([evidence.provenance.source, evidence.provenance.method, evidence.provenance.actor],
      ["supplier-self-declaration", "response-reconfirmation", "supplier-amber-pine"]);

    const submitted = await request(base, `/supplier/cases/${tender}/offers`, "supplier-amber-pine", {
      action_id: actionId, offer_version: "offer-A-v1", signed_version: "offer-A-v1", amount_eur: "50000",
      evidence_ids: "evidence-A-v1-spec,evidence-A-v1-price", confidential_content: "SYNTHETIC-CONFIDENTIAL-OFFER-A-7f31c4",
    }, "positive");
    assert.equal(submitted.status, 201);
    assert.deepEqual(await (await request(base, `${path}?action_id=${actionId}`, "supplier-amber-pine")).json(), evidence);
    assert.equal((await request(base, path, "supplier-amber-pine", { action_id: actionId, status: "no" })).status, 409);
  });
});

test("an officer records a buying-entity profile with its source and cannot write as a supplier", async () => {
  await workspace(async (base) => {
    const path = "/measurement/buyer-profile";
    assert.equal((await request(base, path, "supplier-amber-pine", {
      organisation: "SYN-MUNICIPAL-001", buyer_type: "local-authority",
    })).status, 403);
    const response = await request(base, path, "officer-case-001", {
      organisation: "SYN-MUNICIPAL-001", buyer_type: "local-authority",
    });
    assert.equal(response.status, 201);
    const profile = await response.json();
    assert.deepEqual([profile.organisation, profile.buyerType, profile.provenance.source, profile.provenance.actor],
      ["SYN-MUNICIPAL-001", "local-authority", "officer-declaration", "officer-case-001"]);
    assert.ok(Number.isFinite(Date.parse(profile.provenance.recordedAt)));
    assert.deepEqual(await (await request(base, path, "officer-case-001")).json(), profile);
  });
});

test("case creation snapshots workflow, buyer context and competition from product facts", async () => {
  await workspace(async (base) => {
    await request(base, "/measurement/buyer-profile", "officer-case-001", {
      organisation: "SYN-MUNICIPAL-001", buyer_type: "local-authority",
    });
    const created = await request(base, "/cases", "officer-case-001", {
      reference: "CASE-001-SYNTHETIC", need: "synthetic supplies", quantity: "3", procedure_type: "open-procedure",
    });
    assert.equal(created.status, 303);
    const path = "/measurement/cases/CASE-001-SYNTHETIC/context";
    const response = await request(base, path, "officer-case-001");
    assert.equal(response.status, 200);
    const context = await response.json();
    assert.deepEqual([context.procedureType, context.workflow, context.unitType, context.buyerOrganisation, context.buyerContext, context.competitive],
      ["open-procedure", "open-procedure", "procedure", "SYN-MUNICIPAL-001", "local-authority", true]);
    assert.deepEqual([context.provenance.workflow.source, context.provenance.workflow.method,
      context.provenance.buyerContext.source, context.provenance.competitive.source],
    ["case-procedure", "derived", "buyer-profile", "case-procedure"]);
    assert.ok(Number.isFinite(Date.parse(context.provenance.workflow.recordedAt)));
    await request(base, "/measurement/buyer-profile", "officer-case-001", {
      organisation: "SYN-REGIONAL-001", buyer_type: "regional-authority",
    });
    assert.deepEqual(await (await request(base, path, "officer-case-001")).json(), context);
  });
});

test("unknown and ambiguous case facts stay unknown, while contradictory facts are rejected", async () => {
  await workspace(async (base) => {
    const create = (reference, extra = {}) => request(base, "/cases", "officer-case-001", {
      reference, need: "synthetic supplies", quantity: "3", ...extra,
    });
    const context = async (reference) => (await request(base, `/measurement/cases/${reference}/context`, "officer-case-001")).json();
    assert.equal((await create("CASE-001-SYNTHETIC", { procedure_type: "simple-procedure" })).status, 303);
    const simple = await context("CASE-001-SYNTHETIC");
    assert.deepEqual([simple.workflow, simple.buyerContext, simple.competitive], ["simple-procedure", "unknown-buyer-context", null]);
    assert.equal((await create("CASE-002-SYNTHETIC")).status, 303);
    const unknown = await context("CASE-002-SYNTHETIC");
    assert.deepEqual([unknown.procedureType, unknown.workflow, unknown.unitType, unknown.competitive],
      [null, "unknown-workflow", null, null]);
    assert.equal((await create("CASE-003-SYNTHETIC", { procedure_type: "open-procedure", competition_method: "direct" })).status, 400);
    assert.equal((await request(base, "/measurement/cases/CASE-003-SYNTHETIC/context", "officer-case-001")).status, 404);
    assert.equal((await create("CASE-004-SYNTHETIC", { context: "fixture" })).status, 303);
    const fromNotice = await context("CASE-004-SYNTHETIC");
    assert.deepEqual([fromNotice.procedureType, fromNotice.buyerContext, fromNotice.competitive],
      ["open-procedure", "local-authority", true]);
    assert.match(fromNotice.provenance.procedureType.source, /^notice-context:/);
    const legacy = await context("GEO-T1");
    assert.deepEqual([legacy.workflow, legacy.buyerContext, legacy.competitive],
      ["unknown-workflow", "unknown-buyer-context", null]);
    assert.equal(legacy.provenance.workflow.recordedAt, null);
  });
});

test("product declarations and a confirmed offer reach campaign and baseline reports", async () => {
  const directory = mkdtempSync(join(tmpdir(), "product-report-"));
  const reference = "MEASUREMENT-001-SYNTHETIC", tender = "SYN-LIMIT-001", actionId = "measurement-submit-001";
  try {
    await workspace(async (base) => {
      assert.equal((await request(base, "/measurement/buyer-profile", "officer-case-001", {
        organisation: "SYN-MUNICIPAL-001", buyer_type: "local-authority",
      })).status, 201);
      assert.equal((await request(base, "/cases", "officer-case-001", {
        reference, need: "synthetic supplies", quantity: "3", procedure_type: "open-procedure",
      })).status, 303);
      assert.equal((await request(base, "/access/grants", "admin-amber-pine", {
        subject: "supplier-amber-pine", organisation: "org-amber-pine", case: tender, action: "submit-offer",
      })).status, 303);
      assert.equal((await request(base, `/limits/${tender}/publish`, "officer-case-001", {
        policy_version: "policy-limits-v3", maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000",
      })).status, 201);
      assert.equal((await request(base, "/supplier/organisation/sme", "supplier-amber-pine", { status: "yes" })).status, 201);
      assert.equal((await request(base, `/supplier/cases/${tender}/sme`, "supplier-amber-pine", {
        action_id: actionId, status: "yes",
      })).status, 201);
      assert.equal((await request(base, `/supplier/cases/${tender}/offers`, "supplier-amber-pine", {
        action_id: actionId, offer_version: "offer-A-v1", signed_version: "offer-A-v1", amount_eur: "50000",
        evidence_ids: "evidence-A-v1-spec,evidence-A-v1-price", confidential_content: "SYNTHETIC-CONFIDENTIAL-OFFER-A-7f31c4",
      }, "positive")).status, 201);
    }, join(directory, "workspace.sqlite"));

    const manifestPath = join(directory, "manifest.json");
    writeFileSync(manifestPath, JSON.stringify({ campaign: "PRODUCT-E2E", synthetic: true, exportedAt: new Date(Date.now() + 1000).toISOString(),
      suppliers: { "org-amber-pine": { sme: "no" } },
      units: [{ case: reference, workspace: "product-e2e", mode: "scripted", image: "workspace.sqlite",
        workflow: "wrong", buyerContext: "wrong", competitive: false,
        fixtures: { needCase: reference, limitsTender: tender, reviewTender: null } }] }));
    const campaign = loadCampaign(manifestPath), report = campaignOutcomes(campaign);
    const competition = report.outcomes.scripted["open-procedure"]["local-authority"].competition;
    assert.deepEqual([competition.submittedBidders, competition.sme.yes, competition.sme.no, competition.sme.unknown,
      competition.sme.participationFraction], [1, 1, 0, 0, "1/1"]);
    assert.equal(report.provenance.units[0].smeByBidder["org-amber-pine"].actionId, actionId);
    assert.equal(campaignSystemCases(campaign)[0].metrics["sme-participation"].value, 1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
