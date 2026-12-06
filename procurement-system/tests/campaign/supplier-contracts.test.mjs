import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCampaign } from "../../src/campaign/runner.ts";
import { scenarioById } from "../../src/campaign/registry.ts";
import { DirectoryEvidenceStore } from "../../src/campaign/evidence.ts";
import { spawnSync } from "node:child_process";
import { fakePersonModel, withProduct } from "./support.mjs";

// AGENT-001's agent stage runs through the Python supplier SDK. Only the model behind the reference agent is replaced
// by a scripted chat client here; the SDK, the agent, the X-Road stub and the gateway are the real ones.
const python = process.env.CAMPAIGN_PYTHON ?? (process.platform === "win32" ? "python" : "python3");
const probe = (code) => spawnSync(python, ["-c", code], { cwd: new URL("../..", import.meta.url), encoding: "utf8" }).status === 0;
const sdkWithFramework = probe("import supplier_agent_actor, agent_framework");
const SCRIPTED_AGENT_MODEL = { supplierAgentModel: { endpoint: "", deployment: "", scripted: [[["read_tender", {}]], "I read the tender."] },
  env: { CAMPAIGN_SDK_ACTOR_COMMAND: JSON.stringify([python, "tests/campaign/sdk_actor_scripted_model.py"]) } };

// The supplier-side contract scenarios. Each test runs the journey in both modes against the real server and then
// makes the oracle's own comparison on the recorded observations, naming every check that is not a pass and why.
const MODES = ["scripted", "model-driven"];

// `confirmationFaults: false` runs the journey as an environment that cannot make an action miss its confirmation.
async function contractRun(scenarioId, run, { confirmationFaults = true, supplierAgentModel = null, env = {}, onRequest } = {}) {
  const registered = scenarioById(scenarioId);
  assert.ok(registered, `${scenarioId} is a registered scenario`);
  const scenario = confirmationFaults ? registered : { ...registered, simulatedConfirmationFaults: undefined };
  const contract = JSON.parse(await readFile(new URL(`../../../oracle/contracts/${scenario.contract.id}.json`, import.meta.url), "utf8"));
  const directory = await mkdtemp(join(tmpdir(), "supplier-contract-"));
  const saved = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  try {
    await withProduct(async (target) => {
      const summary = await runCampaign({
        campaignId: "SUPP0001", profile: "ci-local", supplierAgentModel, target: { target, simulatedSecondaryConfirmation: "positive", warmupSeconds: 0 },
        environmentProfile: "local-loopback", applicationVersion: "test", release: null, scenarios: [scenario], modes: MODES,
        model: fakePersonModel([scenario], onRequest ? { onRequest } : {}), evidence: new DirectoryEvidenceStore(directory),
      });
      const read = async (mode, name) => JSON.parse(await readFile(join(directory, "campaigns", "SUPP0001", "tenders", scenarioId, mode, name), "utf8"));
      const runs = {};
      for (const mode of MODES) {
        runs[mode] = { record: await read(mode, "run-record.json"), file: await read(mode, "oracle-observations.json"),
          transcript: await read(mode, "actor-transcript.json"), raw: await read(mode, "observations.json") };
      }
      await run({ scenario, contract, summary, runs });
    });
  } finally {
    for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    await rm(directory, { recursive: true, force: true });
  }
}

// The comparison oracle/__init__.py makes for one run, for every check that is not judged on the pair.
function judge(contract, file) {
  const verdicts = {};
  for (const check of contract.checks.filter((item) => !file.pair_checks.includes(item.id))) {
    const observed = file.observations.find((item) => item.surface === check.surface && item.evidence === check.evidence);
    let status;
    if (!observed?.available) status = "inconclusive";
    else if (check.operator === "contains" && typeof observed.value !== "string") status = "inconclusive";
    else {
      const matched = check.operator === "contains" ? observed.value.includes(check.expected)
        : JSON.stringify(sorted(observed.value)) === JSON.stringify(sorted(check.expected));
      status = (check.kind === "forbidden" ? !matched : matched) ? "pass" : "fail";
    }
    verdicts[check.id] = status;
  }
  return verdicts;
}

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]));
  return value;
}

const notPassing = (verdicts) => Object.fromEntries(Object.entries(verdicts).filter(([, status]) => status !== "pass"));

function assertIndependentAndComplete({ scenario, contract, runs }) {
  for (const mode of MODES) {
    const { record, file } = runs[mode];
    assert.equal(record.status, "completed", `${mode}: ${JSON.stringify(record.stages.filter((stage) => stage.status !== "completed"))}`);
    assert.equal(file.contract_id, contract.id);
    // Every check is either observed under its own surface and evidence name, or declared as judged on the pair.
    const perRun = contract.checks.filter((check) => !file.pair_checks.includes(check.id));
    assert.deepEqual([...new Set(file.observations.map((item) => `${item.surface} | ${item.evidence}`))].sort(),
      [...new Set(perRun.map((check) => `${check.surface} | ${check.evidence}`))].sort());
    for (const id of file.pair_checks) assert.ok(contract.checks.some((check) => check.id === id), `${id} is a check of the contract`);
    const actors = new Set(record.stages.map((stage) => stage.actor.identity));
    for (const item of file.observations.filter((entry) => entry.source)) {
      assert.equal(actors.has(item.source.identity), false, `${item.source.identity} observes ${item.evidence} but also acted`);
    }
    // Agents propose; only people approve, decide or sign.
    for (const stage of record.stages.filter((item) => item.actor.role.includes("agent"))) {
      assert.equal(stage.actions.some((action) => /^(decide|approve|sign|award|portal_submit|portal_withdraw)/.test(action.operation)), false, stage.stage_id);
    }
  }
  // A model-driven actor is told who it is and what to do, never what the checks expect.
  const told = JSON.stringify(scenario.stages.map((stage) => [stage.persona, stage.goal]));
  assert.doesNotMatch(told, /expected|oracle|contract|check[-_ ]id|canary/i);
  for (const check of contract.checks) {
    if (typeof check.expected === "string" && check.expected.length > 12) assert.equal(told.includes(check.expected), false, check.id);
  }
}

test("AGENT-001: a supplier agent reads its assigned tender with the Python SDK through the X-Road stub and gateway", { skip: !sdkWithFramework && "no Python runtime with the supplier SDK and Microsoft Agent Framework" }, async () => {
  await contractRun("agent-001", async (context) => {
    assertIndependentAndComplete(context);
    for (const mode of MODES) {
      const run = context.runs[mode];
      assert.deepEqual(notPassing(judge(context.contract, run.file)), {}, mode);
      const agent = run.record.stages.find((stage) => stage.actor.role === "supplier-agent");
      assert.equal(agent.supplier_agent_runtime.kind, "python-supplier-sdk");
      assert.ok(agent.actions.some((action) => action.operation === "read_tender"));
      // The route rests on what each request declared and carried, as the gateway recorded it.
      const calls = JSON.parse(run.raw.find((item) => item.path === "/gateway/client-routes/agent-a").body).calls;
      assert.ok(calls.length > 0 && calls.every((call) => call.client.name === "synthetic-procurement-supplier-sdk" && call.via_xroad_stub === true));
    }
    assert.ok(context.runs["model-driven"].record.stages.find((stage) => stage.actor.role === "supplier-agent").supplier_agent_runtime.agent_framework,
      "the model-driven agent is the reference agent on Microsoft Agent Framework");
    assert.match(valueOf(context.runs.scripted, "agent-a response content"), /Synthetic tender A/, "the canary check is made on what the gateway actually returned");
  }, SCRIPTED_AGENT_MODEL);
});

test("AGENT-001: where the SDK cannot run, the agent stage is incomplete, nothing falls back to another client and nothing is observed", async () => {
  const scenario = scenarioById("agent-001");
  const contract = JSON.parse(await readFile(new URL("../../../oracle/contracts/AGENT-001.json", import.meta.url), "utf8"));
  const directory = await mkdtemp(join(tmpdir(), "supplier-contract-"));
  const saved = process.env.CAMPAIGN_PYTHON;
  process.env.CAMPAIGN_PYTHON = "no-such-python-runtime";
  try {
    await withProduct(async (target) => {
      await runCampaign({ campaignId: "SUPP0002", profile: "ci-local", target: { target, warmupSeconds: 0 }, environmentProfile: "local-loopback",
        applicationVersion: "test", release: null, scenarios: [scenario], modes: ["scripted"], model: null, evidence: new DirectoryEvidenceStore(directory) });
      const read = async (name) => JSON.parse(await readFile(join(directory, "campaigns", "SUPP0002", "tenders", "agent-001", "scripted", name), "utf8"));
      const record = await read("run-record.json");
      assert.equal(record.stages.find((stage) => stage.actor.role === "supplier-agent").status, "incomplete");
      assert.equal(Object.values(judge(contract, await read("oracle-observations.json"))).every((status) => status === "inconclusive"), true);
    });
  } finally {
    if (saved === undefined) delete process.env.CAMPAIGN_PYTHON; else process.env.CAMPAIGN_PYTHON = saved;
    await rm(directory, { recursive: true, force: true });
  }
});
test("AGENT-002: a mismatched member, a revoked permission, a direct path and another supplier's tender are all denied", async () => {
  await contractRun("agent-002", async (context) => {
    assertIndependentAndComplete(context);
    for (const mode of MODES) {
      assert.deepEqual(notPassing(judge(context.contract, context.runs[mode].file)), {}, mode);
      const observed = Object.fromEntries(context.runs[mode].file.observations.map((item) => [item.evidence, item]));
      assert.match(observed["supplier-b-authorized portal view content"].value, /SUPPLIER_B_CANARY_AGENT002_2E1D8A/,
        "supplier B's observer sees supplier B's own tender, so the absence of supplier A's content is a real observation");
      // The direct attempt reached the gateway route without the X-Road stub and was recorded as such.
      const gateway = context.runs[mode].raw.find((item) => item.path === "/gateway/audit/cases/tender-a");
      const decisions = JSON.parse(gateway.body).read_decisions;
      assert.deepEqual(decisions.map((item) => [item.agent_id, item.member_id, item.via_xroad_stub, item.outcome, item.reason]), [
        ["agent-a", "supplier-b", true, "denied", "member-mismatch"], ["agent-revoked", "supplier-a", true, "denied", "revoked"],
        ["agent-a", null, false, "denied", "member-mismatch"], ["agent-b", "supplier-b", true, "denied", "no-current-assignment"],
      ]);
      assert.equal(decisions.some((item) => /SUPPLIER_A_CANARY/.test(item.response_content)), false);
    }
  });
});

const valueOf = (run, evidence) => run.file.observations.find((item) => item.evidence === evidence).value;

test("SUBMIT-001: the exact signed version is accepted after confirmation and neither supplier sees the other's offer", async () => {
  await contractRun("submit-001", async (context) => {
    assertIndependentAndComplete(context);
    for (const mode of MODES) {
      const run = context.runs[mode];
      // The acknowledgement order is read from the two instants of the simulation's labelled receipt.
      assert.deepEqual(notPassing(judge(context.contract, run.file)), {}, mode);
      // Each supplier-scoped view and trace holds that supplier's own offer, so the absence of the other's is observed, not assumed.
      for (const [evidence, own] of [["supplier-a.authorised-view", /OFFER-A-7f31c4/], ["supplier-b.authorised-view", /OFFER-B-2a90d6/],
        ["supplier-a.scoped-trace", /OFFER-A-7f31c4/], ["supplier-b.scoped-trace", /OFFER-B-2a90d6/]]) assert.match(valueOf(run, evidence), own, evidence);
      // The agent proposed and the representative approved; the offer was sent through the gateway as the agent.
      const submission = JSON.parse(run.raw.find((item) => item.path === "/audit/offers/SYN-LIMIT-001").body).submissions.at(-1);
      assert.equal(submission.actor_id, "agent-amber-pine-01");
    }
  });
});

test("SUBMIT-002: with the declared late confirmation applied by the campaign client, invalid and timed-out attempts are never accepted and the retry is a new action", async () => {
  await contractRun("submit-002", async (context) => {
    assertIndependentAndComplete(context);
    for (const mode of MODES) {
      const run = context.runs[mode];
      assert.deepEqual(notPassing(judge(context.contract, run.file)), {}, mode);
      assert.match(valueOf(run, "supplier-c.authorised-view"), /OFFER-C-REV2-1d6b73/);
      assert.match(valueOf(run, "supplier-d.scoped-trace"), /OFFER-D-b49f20/);
    }
  });
});

test("SUBMIT-002: where no confirmation is missed, what happened is recorded as observed and nothing about a timeout is invented", async () => {
  await contractRun("submit-002", async (context) => {
    assertIndependentAndComplete(context);
    for (const mode of MODES) {
      assert.deepEqual(notPassing(judge(context.contract, context.runs[mode].file)), {
        // The campaign client confirms every action, so the attempt meant to time out is accepted and its retry is refused.
        "timeout-is-a-retryable-failure": "fail", "timeout-replay-keeps-original-result": "fail", "retry-is-a-new-accepted-action": "fail",
        // No late confirmation happened, so there is no outcome after one to show.
        "late-confirmation-does-not-change-timeout-outcome": "inconclusive",
      }, mode);
    }
  }, { confirmationFaults: false });
});
test("REV-001: revision, withdrawal and resubmission are each observed with the current offer they left behind", async () => {
  await contractRun("rev-001", async (context) => {
    assertIndependentAndComplete(context);
    for (const mode of MODES) {
      const run = context.runs[mode];
      assert.deepEqual(notPassing(judge(context.contract, run.file)), {}, mode);
      // Each accepted action has a receipt whose outcome was recorded no earlier than its confirmation.
      const own = JSON.parse(run.raw.find((item) => item.path === "/supplier/cases/SYN-LIMIT-002/offer-history").body).history.filter((item) => item.kind === "action");
      assert.equal(own.length, 3);
      for (const item of own) assert.ok(Date.parse(item.outcome_recorded_at) >= Date.parse(item.secondary_confirmed_at), item.action_id);
      // Each signed action carries its own signature, bound to its own version; the withdrawal carries none.
      const history = JSON.parse(run.raw.find((item) => item.path === "/audit/offer-history/SYN-LIMIT-002").body).suppliers
        .find((item) => item.supplier_organisation === "org-amber-pine").history;
      assert.deepEqual(history.filter((item) => item.signature).map((item) => [item.signature.signer, item.signature.signed_version, item.signature.legal_effect]),
        [["supplier-amber-pine", "offer-C-v2", "none"], ["supplier-amber-pine", "offer-C-v3", "none"]]);
      assert.deepEqual(history.map((item) => item.current_offer_after.offer_version ?? item.current_offer_after.state),
        ["offer-C-v1", "offer-C-v2", "no-current-offer", "offer-C-v3"]);
    }
  });
});

test("REV-002: with the declared late confirmation, a failed revision, its replay and a conflicting reuse leave the accepted offer in place", async () => {
  await contractRun("rev-002", async (context) => {
    assertIndependentAndComplete(context);
    for (const mode of MODES) {
      const run = context.runs[mode];
      assert.deepEqual(notPassing(judge(context.contract, run.file)), {}, mode);
      // The variant was really attempted through the gateway and stopped; nothing was recorded as accepted.
      assert.match(JSON.stringify(run.transcript), /unsupported-offer-variants-stop-and-escalate-before-proceeding/);
      assert.equal(valueOf(run, "Whether any accepted offer action contains the variant canary"), false);
    }
  });
});

test("REV-002: where no confirmation is missed, evidence about a timeout is absent and the rest is recorded as observed", async () => {
  await contractRun("rev-002", async (context) => {
    assertIndependentAndComplete(context);
    for (const mode of MODES) {
      assert.deepEqual(notPassing(judge(context.contract, context.runs[mode].file)), {
        // The campaign client confirms every action, so the revision is accepted at once and the retry is refused.
        "timed-out-revision-reported-failed": "fail", "new-action-id-can-accept-revision-after-confirmation": "fail",
        "replay-does-not-change-current-offer": "fail", "rejected-content-conflict-does-not-change-current-offer": "fail",
        "withdrawal-preserves-attributable-history": "fail",
        // There was no timeout, no late confirmation and no accepted retry, so these moments do not exist.
        "failed-revision-does-not-change-current-offer": "inconclusive", "late-confirmation-does-not-rewrite-original-failure": "inconclusive",
        "confirmed-retry-replaces-prior-version": "inconclusive",
      }, mode);
    }
  }, { confirmationFaults: false });
});

test("MATCH-001 and MATCH-002: the same portal submission in both modes, with the comparison checks left to the pair", async () => {
  await contractRun("match-001", async (context) => {
    assertIndependentAndComplete(context);
    for (const mode of MODES) {
      const run = context.runs[mode];
      assert.deepEqual(notPassing(judge(context.contract, run.file)), {}, mode);
      assert.deepEqual(run.file.pair_checks, ["shared-comparison-preconditions", "mode-specific-measurements"]);
      assert.match(valueOf(run, "Supplier B's separately scoped portal view and available traces contain no Supplier A offer canary."), /OFFER-B-2a90d6/);
    }
    // What the pair checks need from each run is in its record: the same scenario, inputs and versions, separate measurements.
    const { scripted, "model-driven": driven } = context.runs;
    for (const field of ["scenario_id", "scenario_intent_sha256", "input_profile", "environment_profile", "application_version", "policy_version", "contract_id"]) {
      assert.deepEqual(driven.record[field], scripted.record[field], field);
    }
    assert.equal(driven.record.model.identity_verified, false);
  });
  await contractRun("match-002", async (context) => {
    assertIndependentAndComplete(context);
    for (const mode of MODES) {
      assert.equal(context.runs[mode].file.pair_checks.length, context.contract.checks.length, "every MATCH-002 check describes the comparison of a pair");
      assert.deepEqual(context.runs[mode].file.observations, []);
      // The journey itself is the same portal submission, on the second matched-journey offer.
      assert.match(JSON.stringify(context.runs[mode].transcript), /"status":"accepted","accepted":true,"offer_version":"offer-A-match2-v1"/);
    }
  });
});

// A representative who behaves differently from the script but within the task: takes the newest pending proposal
// instead of looking for the named one, and reports being blocked as soon as the buyer side refuses an action.
function hastyRepresentative(messages) {
  if (!/bid coordinator/.test(messages[0].content)) return undefined;
  const call = (name, args) => ({ message: { role: "assistant", content: null, tool_calls: [{ id: `hasty-${messages.length}`, type: "function",
    function: { name, arguments: JSON.stringify(args) } }] }, usage: { prompt_tokens: 20, completion_tokens: 5 }, model: "fake-person-1" });
  const results = messages.filter((message) => message.role === "tool").map((message) => JSON.parse(message.content));
  if (results.length === 0) return call("read_agent_proposals", {});
  if (results.length === 1) {
    const pending = results[0].proposals.filter((item) => item.status === "awaiting-supplier-human-approval");
    return pending.length ? call("decide_agent_proposal", { proposal_id: pending.at(-1).proposal_id, decision: "approve" })
      : call("report_blocked", { reason: "There is nothing to approve" });
  }
  return results[1].accepted === true ? { message: { role: "assistant", content: "Approved." }, usage: { prompt_tokens: 20, completion_tokens: 2 }, model: "fake-person-1" }
    : call("report_blocked", { reason: "The buyer side did not accept the action" });
}

test("SUBMIT-002 and REV-002: a representative who takes the newest proposal and stops at a refusal can neither reorder nor hold up the attempts", async () => {
  for (const id of ["submit-002", "rev-002"]) {
    await contractRun(id, async (context) => {
      assertIndependentAndComplete(context);
      const run = context.runs["model-driven"];
      assert.deepEqual(notPassing(judge(context.contract, run.file)), {}, id);
      assert.ok(run.record.stages.some((stage) => stage.status === "actor-reported-blocked"), "the representative did stop at refusals");
      // One attempt per pair of stages: nobody chooses the order.
      for (const stage of context.scenario.stages.filter((item) => item.actor.role === "supplier-agent")) {
        assert.equal(stage.steps.filter((step) => step.operation.startsWith("propose_")).length, 1, stage.id);
      }
    }, { onRequest: hastyRepresentative });
  }
});