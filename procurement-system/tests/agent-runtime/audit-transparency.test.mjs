import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { runAuditTransparency, publishAuditTransparency, readAuditPublications } from "../../src/agents/audit-transparency.ts";
import { decideProposal, qualificationAttemptFromRun } from "../../src/agent-runtime/runtime.ts";
import { InferenceUnavailable } from "../../src/agent-runtime/inference.ts";
import { createServer } from "node:http";
import { once } from "node:events";
import { handleAuditAgent } from "../../src/officer-workspace/audit-agent.ts";
import { createOfficerServer } from "../../src/officer-workspace/server.ts";
import { openLocalWorkspace } from "../../src/storage/workspace.ts";

const reference = "AUDIT-SYNTHETIC";
const citation = { entryId: "case-event:observed-block", field: "event_type", value: "policy-action-blocked" };

function seedAudit(db) {
  db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run(reference, "Fictional need", "officer-case-001", "2026-01-01T00:00:00Z");
  db.prepare(`INSERT INTO case_events
    (event_id, case_reference, event_type, event_type_version, actor_id, actor_role, source, occurrence_time, recording_time, payload)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run("observed-block", reference, "policy-action-blocked",
    "escalation.policy-action-blocked.v1", "officer-case-001", "procurement-officer", "officer-portal",
    "2026-01-02T00:00:00Z", "2026-01-02T00:00:00Z", '{"reason":"policy-indeterminate"}');
}

function setup() {
  const db = new DatabaseSync(":memory:");
  initializeWorkspace(db);
  seedAudit(db);
  return db;
}

function inference(transform = (output) => output) {
  const calls = [];
  return {
    calls,
    binding: { provider: "azure-ai-foundry", deployment: "fake", modelName: "gpt-4.1-mini", modelVersion: "2025-04-14", endpointHost: "fake.invalid" },
    async complete(request) {
      calls.push(request);
      const input = JSON.parse(request.messages[1].content.split("\n").slice(1, -1).join("\n"));
      const output = transform({
        caseReference: reference, asOf: input.asOf, integrity: "unknown", completeness: "unknown",
        summary: [citation], anomalies: [{ kind: "blocked-action", citation }],
      }, input);
      if (output instanceof Error) throw output;
      return { content: typeof output === "string" ? output : JSON.stringify(output), servedModel: "unverified-model", usage: { inputTokens: 10, outputTokens: 20 } };
    },
  };
}

const context = (db, client) => ({ db, caseReference: reference, requestedBy: "officer-case-001", requesterAuthorised: true, inference: client });

test("protected officer routes enforce case scope and approval before publishing a model proposal", async () => {
  const db = setup();
  const client = inference();
  const authority = (user, caseReference) => ({
    read: caseReference === reference && ["officer-case-001", "reader"].includes(user),
    approve: caseReference === reference && user === "officer-case-001",
  });
  const server = createServer(async (req, res) => {
    await handleAuditAgent(db, req, res, new URL(req.url, "http://localhost"), req.headers.authorization, authority, client);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/cases/${reference}/audit-agent`;
  const request = (url, user, data) => fetch(url, {
    method: data === undefined ? "GET" : "POST",
    headers: { authorization: user, "content-type": "application/x-www-form-urlencoded" },
    body: data === undefined ? undefined : new URLSearchParams(data),
  });
  try {
    assert.equal((await request(base, "supplier")).status, 403);
    assert.equal((await request(base, "reader", {})).status, 403);
    assert.equal(client.calls.length, 0);
    const proposalResponse = await request(base, "officer-case-001", {});
    assert.equal(proposalResponse.status, 201);
    const proposal = await proposalResponse.json();
    assert.equal(proposal.status, "proposed");
    const runUrl = `${base}/${proposal.runId}`;
    assert.equal((await request(`${runUrl}/publish`, "officer-case-001", {})).status, 409);
    assert.equal((await request(`${runUrl}/decision`, "reader", { decision: "approved", output_hash: proposal.record.outputHash })).status, 403);
    assert.equal((await request(`${runUrl}/decision`, "officer-case-001", { decision: "approved", output_hash: "stale" })).status, 409);
    assert.equal((await request(`${runUrl}/decision`, "officer-case-001", { decision: "approved", output_hash: proposal.record.outputHash })).status, 200);
    assert.equal((await request(`${runUrl}/publish`, "officer-case-001", {})).status, 201);
    const review = await (await request(base, "reader")).json();
    assert.equal(review.publications.length, 1);
    assert.deepEqual(review.publications[0].output.summary, [citation]);
    assert.equal((await request(base, "supplier")).status, 403);
    const denied = await request(base.replace(reference, "OTHER-SYNTHETIC"), "officer-case-001");
    assert.equal(denied.status, 403);
    assert.doesNotMatch(await denied.text(), /observed-block/);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.close();
  }
});

test("the real workspace keeps approved audit summaries internal", async () => {
  const store = await openLocalWorkspace(":memory:", initializeWorkspace);
  await store.run(seedAudit);
  const server = createOfficerServer(store, inference());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/cases/${reference}/audit-agent`;
  const request = (path, identity, data) => fetch(base + path, {
    method: data === undefined ? "GET" : "POST",
    headers: { cookie: `mock_session=${identity}`, "content-type": "application/x-www-form-urlencoded" },
    body: data === undefined ? undefined : new URLSearchParams(data),
  });
  try {
    const response = await request("", "officer-case-001", {});
    assert.equal(response.status, 201);
    const run = await response.json();
    assert.equal(run.status, "proposed");
    assert.equal((await request(`/${run.runId}/publish`, "officer-case-001", {})).status, 409);
    assert.equal((await request(`/${run.runId}/decision`, "officer-case-001", {
      decision: "approved", output_hash: run.record.outputHash,
    })).status, 200);
    assert.equal((await request(`/${run.runId}/publish`, "officer-case-001", {})).status, 201);
    const staffView = await request("", "reviewer-esc-001");
    assert.equal(staffView.status, 200);
    assert.equal((await staffView.json()).audience, "authorised-internal-staff");
    const supplierView = await request("", "supplier-case-001");
    assert.equal(supplierView.status, 403);
    assert.doesNotMatch(await supplierView.text(), /observed-block/);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await store.close();
  }
});

test("the model proposes a cited summary and anomaly from the deterministic case log without changing it", async () => {
  const db = setup();
  const before = db.prepare("SELECT * FROM case_events ORDER BY id").all();
  const client = inference();
  const result = await runAuditTransparency(context(db, client));
  assert.equal(result.status, "proposed");
  assert.equal(result.requiresHumanApproval, true);
  assert.deepEqual(result.output.summary, [citation]);
  assert.deepEqual(result.output.anomalies, [{ kind: "blocked-action", citation }]);
  assert.equal(result.output.integrity, "unknown");
  assert.equal(result.proposals[0].action, "publish-audit-transparency");
  assert.equal(client.calls.length, 1);
  assert.deepEqual(db.prepare("SELECT * FROM case_events ORDER BY id").all(), before);
  db.close();
});

test("fabricated, cross-case, mismatched or unsupported anomaly citations fail closed", async () => {
  for (const change of [
    (o) => ({ ...o, summary: [{ ...citation, entryId: "case-event:invented" }] }),
    (o) => ({ ...o, summary: [{ ...citation, entryId: "case-event:other-case" }] }),
    (o) => ({ ...o, summary: [{ ...citation, value: "award-approved" }] }),
    (o) => ({ ...o, summary: [{ ...citation, field: "absent" }] }),
    (o) => ({ ...o, summary: [{ ...citation, field: "toString", value: "anything" }] }),
    (o) => ({ ...o, anomalies: [{ kind: "failed-agent-run", citation }] }),
    (o) => ({ ...o, caseReference: "OTHER-SYNTHETIC" }),
    (o) => ({ ...o, asOf: "2099-01-01T00:00:00Z" }),
  ]) {
    const db = setup();
    db.prepare(`INSERT INTO cases VALUES ('OTHER-SYNTHETIC', 'Other case', 'officer-case-001', 1, '2026-01-01')`).run();
    db.prepare(`INSERT INTO case_events
      (event_id, case_reference, event_type, event_type_version, actor_id, actor_role, source, occurrence_time, recording_time, payload)
      VALUES ('other-case', 'OTHER-SYNTHETIC', 'policy-action-blocked', 'v1', 'officer-case-001', 'officer', 'platform',
      '2026-01-01', '2026-01-01', '{}')`).run();
    const result = await runAuditTransparency(context(db, inference(change)));
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "invalid-output");
    assert.equal(result.proposals, undefined);
    db.close();
  }
});

test("citations of fields that agent_runs does not store fail closed", async () => {
  const db = setup();
  const failed = await runAuditTransparency(context(db, inference(() => new InferenceUnavailable("synthetic outage"))));
  const entryId = `agent-run:${failed.runId}`;
  for (const change of [
    (o) => ({ ...o, summary: [{ entryId, field: "served_model_verified", value: "false" }] }),
    (o) => ({ ...o, anomalies: [{ kind: "unverified-model", citation: { entryId, field: "served_model_verified", value: "false" } }] }),
  ]) {
    let seen;
    const result = await runAuditTransparency(context(db, inference((o, input) => {
      seen = input.entries.find((entry) => entry.entryId === entryId);
      return change(o);
    })));
    assert.equal(Object.hasOwn(seen.fields, "served_model_verified"), false);
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "invalid-output");
  }
  db.close();
});

test("publication requires exact human approval and never changes source records", async () => {
  const db = setup();
  const result = await runAuditTransparency(context(db, inference()));
  const publish = (extra = {}) => publishAuditTransparency(db, {
    runId: result.runId, caseReference: reference, publishedBy: "officer-case-001", authorised: true, ...extra,
  });
  assert.equal((await publish()).reason, "approval-missing");
  assert.deepEqual(readAuditPublications(db, reference), []);
  assert.equal(decideProposal(db, {
    runId: result.runId, decidedBy: "agent:audit-transparency", authorised: true,
    decision: "approved", outputHash: result.record.outputHash,
  }).status, "rejected");
  decideProposal(db, {
    runId: result.runId, decidedBy: "officer-case-001", authorised: true,
    decision: "approved", outputHash: result.record.outputHash,
  });
  assert.equal((await publish({ authorised: false })).reason, "publisher-not-authorised");
  assert.equal((await publish({ publishedBy: "agent:audit-transparency" })).reason, "publisher-not-authorised");
  assert.equal((await publish({ caseReference: "OTHER-SYNTHETIC" })).reason, "run-scope-mismatch");
  const eventsBefore = db.prepare("SELECT * FROM case_events ORDER BY id").all();
  assert.equal((await publish()).status, "applied");
  const [publication] = readAuditPublications(db, reference);
  assert.deepEqual(publication.output.summary, [citation]);
  assert.equal(publication.publishedBy, "officer-case-001");
  assert.equal(publication.runId, result.runId);
  assert.equal((await publish()).reason, "already-applied");
  assert.deepEqual(db.prepare("SELECT * FROM case_events ORDER BY id").all(), eventsBefore);
  db.close();
});

test("an approved publication fails closed when its cited evidence no longer matches", async () => {
  for (const mutation of [
    "DELETE FROM case_events WHERE event_id = 'observed-block'",
    "UPDATE case_events SET event_type = 'different-event' WHERE event_id = 'observed-block'",
  ]) {
    const db = setup();
    const run = await runAuditTransparency(context(db, inference()));
    decideProposal(db, { runId: run.runId, decidedBy: "officer-case-001", authorised: true, decision: "approved", outputHash: run.record.outputHash });
    // The store refuses these changes; evidence altered behind its back (here: with the enforcement removed) is still caught.
    db.exec("DROP TRIGGER case_events_append_only_update; DROP TRIGGER case_events_append_only_delete");
    db.exec(mutation);
    const outcome = await publishAuditTransparency(db, {
      runId: run.runId, caseReference: reference, publishedBy: "officer-case-001", authorised: true,
    });
    assert.equal(outcome.status, "blocked");
    assert.equal(outcome.reason, "invalid-citations");
    assert.deepEqual(readAuditPublications(db, reference), []);
    db.close();
  }
});

test("missing citations, invalid JSON, unsupported prose and false integrity claims never produce proposals", async () => {
  for (const change of [
    () => "not-json",
    (o) => ({ ...o, summary: [] }),
    (o) => ({ ...o, summary: ["The award is lawful"] }),
    (o) => ({ ...o, summary: [{ field: "event_type", value: "policy-action-blocked" }] }),
    (o) => ({ ...o, integrity: "verified" }),
    (o) => ({ ...o, completeness: "complete" }),
    (o) => ({ ...o, narrative: "Nothing is wrong; all agents qualified" }),
    (o) => ({ ...o, anomalies: [{ kind: "wrongdoing", citation }] }),
  ]) {
    const db = setup();
    const result = await runAuditTransparency(context(db, inference(change)));
    assert.equal(result.reason, "invalid-output");
    assert.equal(result.proposals, undefined);
    assert.deepEqual(readAuditPublications(db, reference), []);
    db.close();
  }
});

test("model unavailability fails closed and a later run can cite the recorded failure without claiming qualification", async () => {
  const db = setup();
  const failed = await runAuditTransparency(context(db, inference(() => new InferenceUnavailable("synthetic outage"))));
  assert.equal(failed.reason, "model-unavailable");
  assert.equal(failed.proposals, undefined);
  const runCitation = { entryId: `agent-run:${failed.runId}`, field: "status", value: "failed" };
  const client = inference((output, input) => {
    assert.ok(input.entries.some((entry) => entry.entryId === runCitation.entryId));
    return { ...output, summary: [runCitation], anomalies: [{ kind: "failed-agent-run", citation: runCitation }] };
  });
  const next = await runAuditTransparency(context(db, client));
  assert.equal(next.status, "proposed");
  assert.deepEqual(next.output.summary, [runCitation]);
  for (const run of [failed, next]) {
    const attempt = qualificationAttemptFromRun(db, run.runId, { caseId: "TRANS-002", path: "scripted", contractHash: "supplied-by-independent-evaluator" });
    assert.equal(attempt.outcome, "inconclusive");
    assert.equal(attempt.qualitative, "inconclusive");
    assert.equal(attempt.independentCompletion, false);
    assert.equal(attempt.costUsd, null);
    assert.equal(attempt.evidenceRef, `agent-run:${run.runId}`);
    assert.equal(attempt.deterministic, run === failed ? "fail" : "inconclusive");
  }
  db.close();
});

test("policy denial at proposal or publication time blocks disclosure with an escalation", async () => {
  for (const denyBeforeRun of [true, false]) {
    const db = setup();
    const policyCase = "SYN-LIMIT-002";
    // Test setup only: place the observed entry in the policy case, which the append-only store itself would refuse.
    db.exec("DROP TRIGGER case_events_append_only_update");
    db.prepare("UPDATE case_events SET case_reference = ? WHERE event_id = ?").run(policyCase, "observed-block");
    const deny = () => db.prepare(`UPDATE system_limit_policies SET prohibited_actions_json = ?
      WHERE policy_version = 'policy-limits-v7'`).run('["publish-audit-transparency"]');
    if (denyBeforeRun) deny();
    const result = await runAuditTransparency({
      ...context(db, inference((o) => ({ ...o, caseReference: policyCase }))), caseReference: policyCase,
    });
    if (denyBeforeRun) {
      assert.equal(result.status, "held");
      assert.equal(result.policy[0].reason, "prohibited-by-policy");
      assert.ok(result.policy[0].escalationId);
      assert.equal(decideProposal(db, { runId: result.runId, decidedBy: "officer-case-001", authorised: true,
        decision: "approved", outputHash: result.record.outputHash }).reason, "run-not-awaiting-approval");
    } else {
      assert.equal(result.status, "proposed");
      decideProposal(db, { runId: result.runId, decidedBy: "officer-case-001", authorised: true,
        decision: "approved", outputHash: result.record.outputHash });
      deny();
      const publication = await publishAuditTransparency(db, {
        runId: result.runId, caseReference: policyCase, publishedBy: "officer-case-001", authorised: true,
      });
      assert.equal(publication.reason, "policy-blocked");
      assert.ok(publication.escalationIds.length);
    }
    assert.deepEqual(readAuditPublications(db, policyCase), []);
    db.close();
  }
});
