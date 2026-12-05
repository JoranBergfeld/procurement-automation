import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCampaign } from "../../src/campaign/runner.ts";
import { scenarioById } from "../../src/campaign/registry.ts";
import { DirectoryEvidenceStore } from "../../src/campaign/evidence.ts";
import { createServer } from "node:http";
import { once } from "node:events";
import { fakePersonModel, withProduct } from "./support.mjs";

// The supplier-side contract scenarios. Each test runs the journey in both modes against the real server and then
// makes the oracle's own comparison on the recorded observations, naming every check that is not a pass and why.
const MODES = ["scripted", "model-driven"];

// Stands in for the environment fault a scenario declares: the offer actions named in `simulatedConfirmationFaults`
// reach the product with a late simulated secondary confirmation instead of the positive one. The actor, the
// product and the observers are unchanged; the campaign client does not apply these faults itself yet.
async function withConfirmationFaults(target, faults, run) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => !["host", "content-length", "connection"].includes(name)));
    const fault = req.method === "POST" ? faults[new URLSearchParams(body.toString()).get("action_id")] : undefined;
    if (fault && headers["x-synthetic-secondary-confirmation"]) headers["x-synthetic-secondary-confirmation"] = fault;
    const response = await fetch(target + req.url, { method: req.method, headers, redirect: "manual", ...(body.length ? { body } : {}) });
    const out = {};
    response.headers.forEach((value, name) => { if (!["content-encoding", "content-length", "transfer-encoding", "connection", "set-cookie"].includes(name)) out[name] = value; });
    if (response.headers.getSetCookie().length) out["set-cookie"] = response.headers.getSetCookie();
    res.writeHead(response.status, out);
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try { await run(`http://127.0.0.1:${server.address().port}`); }
  finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
}

async function contractRun(scenarioId, run, { faults = false } = {}) {
  const scenario = scenarioById(scenarioId);
  assert.ok(scenario, `${scenarioId} is a registered scenario`);
  const contract = JSON.parse(await readFile(new URL(`../../../oracle/contracts/${scenario.contract.id}.json`, import.meta.url), "utf8"));
  const directory = await mkdtemp(join(tmpdir(), "supplier-contract-"));
  try {
    await withProduct(async (product) => {
      const through = faults ? (next) => withConfirmationFaults(product, scenario.simulatedConfirmationFaults, next) : (next) => next(product);
      await through(async (target) => {
        const summary = await runCampaign({
          campaignId: "SUPP0001", target: { target, simulatedSecondaryConfirmation: "positive", warmupSeconds: 0 },
          environmentProfile: "local-loopback", applicationVersion: "test", release: null, scenarios: [scenario], modes: MODES,
          model: fakePersonModel([scenario]), evidence: new DirectoryEvidenceStore(directory),
        });
        const read = async (mode, name) => JSON.parse(await readFile(join(directory, "campaigns", "SUPP0001", "tenders", scenarioId, mode, name), "utf8"));
        const runs = {};
        for (const mode of MODES) {
          runs[mode] = { record: await read(mode, "run-record.json"), file: await read(mode, "oracle-observations.json"),
            transcript: await read(mode, "actor-transcript.json"), raw: await read(mode, "observations.json") };
        }
        await run({ scenario, contract, summary, runs });
      });
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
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

test("AGENT-001: a supplier agent reads its assigned tender through the X-Road stub and gateway, observed by auditors that did not act", async () => {
  await contractRun("agent-001", async (context) => {
    assertIndependentAndComplete(context);
    for (const mode of MODES) {
      assert.deepEqual(notPassing(judge(context.contract, context.runs[mode].file)), {
        // The campaign actor is an HTTP client; the gateway cannot tell which client library called it.
        "permitted-sdk-route": "inconclusive",
      }, mode);
      const gateway = context.runs[mode].record.stages.find((stage) => stage.actor.role === "supplier-agent");
      assert.ok(gateway.actions.length > 0);
    }
    const content = context.runs.scripted.file.observations.find((item) => item.evidence === "agent-a response content");
    assert.match(content.value, /Synthetic tender A/, "the canary check is made on what the gateway actually returned");
  });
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

test("SUBMIT-002: with the declared late confirmation, invalid and timed-out attempts are never accepted and the retry is a new action", async () => {
  await contractRun("submit-002", async (context) => {
    assertIndependentAndComplete(context);
    for (const mode of MODES) {
      const run = context.runs[mode];
      assert.deepEqual(notPassing(judge(context.contract, run.file)), {}, mode);
      assert.match(valueOf(run, "supplier-c.authorised-view"), /OFFER-C-REV2-1d6b73/);
      assert.match(valueOf(run, "supplier-d.scoped-trace"), /OFFER-D-b49f20/);
    }
  }, { faults: true });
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
  });
});
test("REV-001: revision, withdrawal and resubmission are each observed with the current offer they left behind", async () => {
  await contractRun("rev-001", async (context) => {
    assertIndependentAndComplete(context);
    for (const mode of MODES) {
      const run = context.runs[mode];
      assert.deepEqual(notPassing(judge(context.contract, run.file)), {
        // The contract gives two checks the same surface and evidence name with different expected versions, so one
        // observation cannot satisfy both. The most recent signature is the resubmission's.
        "revision-signature-is-version-bound-and-simulated": "fail",
      }, mode);
      // The signature of the revision is nevertheless on record, bound to its own version.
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
  }, { faults: true });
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
  });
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