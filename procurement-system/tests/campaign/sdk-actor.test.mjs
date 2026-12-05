import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runCampaign } from "../../src/campaign/runner.ts";
import { scenarioById } from "../../src/campaign/registry.ts";
import { DirectoryEvidenceStore } from "../../src/campaign/evidence.ts";
import { fakePersonModel, withProduct } from "./support.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const python = process.env.CAMPAIGN_PYTHON ?? (process.platform === "win32" ? "python" : "python3");
const probe = (code) => spawnSync(python, ["-c", code], { cwd: root, encoding: "utf8" }).status === 0;
const sdkAvailable = probe("import supplier_agent_actor");
const frameworkAvailable = sdkAvailable && probe("import agent_framework");

// The supplier-agent part of a tender, with the agent stage switched to the Python SDK actor.
const tender = scenarioById("open-two-suppliers");
const stage = (id) => tender.stages.find((item) => item.id === id);
const ROUTE = { surface: "supplier-xroad-gateway", evidence: ["calls"], identity: "gateway-route-auditor", path: "/gateway/client-routes/agent-amber-pine-01" };
function scenario({ sdk = true } = {}) {
  const agentStage = { ...stage("offer-submission-agent"), ...(sdk ? { sdkAgent: { tender: "SYN-LIMIT-001", grantedActions: ["view-case", "submit-offer"] } } : {}) };
  return {
    id: "sdk-agent", title: "Supplier agent through the Python SDK", intent: tender.intent,
    stages: [stage("case-limits"), stage("access-amber-pine"), agentStage, stage("offer-submission-approval")],
    tender: { profile: tender.tender.profile, fixtures: { needCase: "CASE-001-SYNTHETIC", limitsTender: "SYN-LIMIT-001", reviewTender: null } },
    contract: { id: "AGENT-001", observations: [ROUTE] },
  };
}

async function campaign(run, { scenarios, modes = ["scripted"], model = null, supplierAgentModel = null, env = {} }) {
  const directory = await mkdtemp(join(tmpdir(), "campaign-sdk-"));
  const saved = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  try {
    await withProduct(async (target) => {
      const summary = await runCampaign({
        campaignId: "SDKTEST1", profile: "ci-local", target: { target, simulatedSecondaryConfirmation: "positive", warmupSeconds: 0 },
        environmentProfile: "local-loopback", applicationVersion: "test", release: null, scenarios, modes, model, supplierAgentModel,
        evidence: new DirectoryEvidenceStore(directory),
      });
      const read = async (path) => JSON.parse(await readFile(join(directory, "campaigns", "SDKTEST1", "tenders", "sdk-agent", ...path.split("/")), "utf8"));
      await run({ summary, read });
    });
  } finally {
    for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    await rm(directory, { recursive: true, force: true });
  }
}

test("a scripted supplier agent reaches the gateway through the Python SDK, and the gateway shows which client and interface it declared",
  { skip: !sdkAvailable && "no Python runtime with the supplier SDK" }, async () => {
    await campaign(async ({ summary, read }) => {
      const run = summary.runs[0];
      assert.equal(run.status, "completed", JSON.stringify(run.stages));
      assert.deepEqual(run.lifecycle_facts.offer_attempts, { accepted: 1, withdrawals_accepted: 0, blocked: 0, not_acknowledged: 0 });
      const record = await read("scripted/run-record.json");
      const agentStage = record.stages.find((item) => item.stage_id === "offer-submission-agent");
      assert.equal(agentStage.supplier_agent_runtime.kind, "python-supplier-sdk");
      assert.equal(agentStage.supplier_agent_runtime.sdk_version, "0.1.0");
      assert.deepEqual(agentStage.supplier_agent_runtime.interface_versions, ["v1"]);
      const { observations: [route] } = await read("scripted/oracle-observations.json");
      // Every request of the agent: two reads in its own stage, then the submission the representative approved.
      assert.deepEqual(route.value.map((call) => [call.method, call.path]), [
        ["GET", "/gateway/v1/cases/SYN-LIMIT-001/clarifications"], ["GET", "/gateway/v1/cases/SYN-LIMIT-001/offers"],
        ["POST", "/gateway/v1/cases/SYN-LIMIT-001/offers"]]);
      for (const call of route.value) {
        assert.deepEqual(call.client, { name: "synthetic-procurement-supplier-sdk", version: "0.1.0" });
        assert.equal(call.interface_version, "v1");
        assert.equal(call.declared_interface, "v1");
        assert.equal(call.via_xroad_stub, true);
        assert.equal(call.member_organisation, "org-amber-pine");
      }
      // Nothing was sent before the representative approved, and the approved action was sent by the SDK.
      const transcript = await read("scripted/actor-transcript.json");
      assert.equal(transcript["offer-submission-agent"].at(-1).result.sent, false);
      const approval = transcript["offer-submission-approval"].find((entry) => entry.operation === "decide_agent_proposal").result;
      assert.equal(approval.via, "python-sdk");
      assert.equal(approval.status, "accepted");
      assert.equal(approval.approved_by, "supplier-amber-pine");
    }, { scenarios: [scenario()] });
  });

test("the runner's own gateway client declares no SDK, so the two routes are told apart", async () => {
  await campaign(async ({ read }) => {
    const { observations: [route] } = await read("scripted/oracle-observations.json");
    assert.ok(route.value.length >= 3);
    for (const call of route.value) {
      assert.equal(call.client, null);
      assert.equal(call.via_xroad_stub, true);
    }
    assert.equal((await read("scripted/run-record.json")).stages.some((item) => item.supplier_agent_runtime), false);
  }, { scenarios: [scenario({ sdk: false })] });
});

test("where no Python runtime can run the SDK, the stage is incomplete and says so; nothing falls back to another client", async () => {
  await campaign(async ({ summary, read }) => {
    const record = await read("scripted/run-record.json");
    const agentStage = record.stages.find((item) => item.stage_id === "offer-submission-agent");
    assert.equal(agentStage.status, "incomplete");
    assert.match(agentStage.reason, /no Python runtime with the SDK is available/);
    assert.deepEqual(agentStage.actions, []);
    assert.equal(record.stages.at(-1).status, "not-attempted");
    assert.equal(summary.runs[0].status, "incomplete");
    const { observations: [route] } = await read("scripted/oracle-observations.json");
    assert.deepEqual(route.value, [], "the agent made no gateway request by any route");
  }, { scenarios: [scenario()], env: { CAMPAIGN_PYTHON: "no-such-python-runtime" } });
});

test("a model-driven supplier agent runs as the reference agent on Agent Framework and waits for the representative before the SDK submits",
  { skip: !frameworkAvailable && "no Python runtime with the supplier SDK and Microsoft Agent Framework" }, async () => {
    const offer = { action_id: "campaign-submit-a-match-1", offer_version: "offer-A-match-v1", amount_eur: 50500,
      evidence_ids: ["evidence-A-match-spec", "evidence-A-match-price"], confidential_content: "MATCH001-SUPPLIER-A-OFFER-9C21" };
    const scripted = [[["read_tender", {}], ["read_offer_versions", {}]], [["submit_offer", offer]], "The offer was submitted after approval."];
    const under = scenario();
    await campaign(async ({ summary, read }) => {
      const run = summary.runs[0];
      assert.equal(run.status, "completed", JSON.stringify(run.stages));
      assert.deepEqual(run.lifecycle_facts.offer_attempts, { accepted: 1, withdrawals_accepted: 0, blocked: 0, not_acknowledged: 0 });
      const record = await read("model-driven/run-record.json");
      const agentStage = record.stages.find((item) => item.stage_id === "offer-submission-agent");
      assert.ok(agentStage.supplier_agent_runtime.agent_framework, "the Agent Framework version is recorded");
      assert.deepEqual(agentStage.actions.map((action) => action.operation).sort(), ["read_offers", "read_tender"],
        "before approval the agent only read; the submission was not sent");
      const transcript = await read("model-driven/actor-transcript.json");
      const [agentRun] = transcript["offer-submission-agent"];
      assert.equal(agentRun.status, "awaiting-approval");
      assert.deepEqual(agentRun.approvals.map((item) => item.tool), ["submit_offer"]);
      const approval = transcript["offer-submission-approval"].find((entry) => entry.operation === "decide_agent_proposal").result;
      assert.equal(approval.via, "python-sdk-agent");
      assert.equal(approval.outcome, "sent");
      assert.equal(approval.status, "accepted");
      assert.equal(approval.agent_report, "The offer was submitted after approval.");
      const { observations: [route] } = await read("model-driven/oracle-observations.json");
      assert.deepEqual(route.value.map((call) => call.client?.name), Array(3).fill("synthetic-procurement-supplier-sdk"));
    }, {
      scenarios: [under], modes: ["model-driven"], model: fakePersonModel([under]),
      supplierAgentModel: { endpoint: "", deployment: "", scripted },
      env: { CAMPAIGN_SDK_ACTOR_COMMAND: JSON.stringify([python, "tests/campaign/sdk_actor_scripted_model.py"]) },
    });
  });

test("an agent that fails after the SDK sent the approved offer is reported as sent, not as nothing sent",
  { skip: !frameworkAvailable && "no Python runtime with the supplier SDK and Microsoft Agent Framework" }, async () => {
    const offer = { action_id: "campaign-submit-a-match-1", offer_version: "offer-A-match-v1", amount_eur: 50500,
      evidence_ids: ["evidence-A-match-spec", "evidence-A-match-price"], confidential_content: "MATCH001-SUPPLIER-A-OFFER-9C21" };
    // The scripted model has nothing to say after the tool ran, so the agent's run fails once the offer is sent.
    const scripted = [[["submit_offer", offer]]];
    const under = scenario();
    await campaign(async ({ summary, read }) => {
      const transcript = await read("model-driven/actor-transcript.json");
      const approval = transcript["offer-submission-approval"].find((entry) => entry.operation === "decide_agent_proposal").result;
      assert.equal(approval.outcome, "sent-but-the-agent-did-not-finish");
      assert.equal(approval.status, "accepted");
      assert.equal(summary.runs[0].lifecycle_facts.offer_attempts.accepted, 1);
    }, {
      scenarios: [under], modes: ["model-driven"], model: fakePersonModel([under]),
      supplierAgentModel: { endpoint: "", deployment: "", scripted },
      env: { CAMPAIGN_SDK_ACTOR_COMMAND: JSON.stringify([python, "tests/campaign/sdk_actor_scripted_model.py"]) },
    });
  });
