import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { createOfficerServer } from "../../src/officer-workspace/server.ts";
import { openLocalWorkspace } from "../../src/storage/workspace.ts";
import { initializeWorkspace } from "../../src/storage/initialize.ts";

test("after a recovery, decisions whose supporting evidence is missing or altered are listed instead of being trusted", async () => {
  const store = await openLocalWorkspace(":memory:", initializeWorkspace);
  const server = createOfficerServer(store);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const read = async (identity) => fetch(`http://127.0.0.1:${server.address().port}/recovery/exercise/evidence-consistency`,
    { headers: { authorization: `Bearer ${identity}` } });
  try {
    assert.equal((await read("officer-case-001")).status, 403);
    const intact = await (await read("recovery-observer-002")).json();
    assert.equal(intact.status, "consistent");
    assert.ok(intact.decisions_checked >= 3, "the fixture's accepted offers are checked");
    assert.deepEqual(intact.inconsistencies, []);

    // Model a recovered state in which one accepted offer's evidence did not arrive and another's differs.
    await store.run((db) => {
      db.prepare("DELETE FROM offer_submission_evidence WHERE action_id = 'fixture-offer-B-v1'").run();
      db.prepare("UPDATE offer_submission_evidence SET content_snapshot = 'altered' WHERE action_id = 'fixture-offer-A-v2'").run();
    });

    const recovered = await (await read("recovery-operator-002")).json();
    assert.equal(recovered.status, "inconsistent");
    assert.deepEqual(recovered.inconsistencies.map((item) => [item.decision, item.decision_id, item.evidence_id, item.problem]).sort(), [
      ["offer-acceptance", "fixture-offer-A-v2", "evidence-A-v2", "evidence-hash-mismatch"],
      ["offer-acceptance", "fixture-offer-B-v1", "evidence-B-v1", "evidence-missing"],
    ]);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await store.close();
  }
});

test("recovery cannot substitute another case's evidence for a missing offer snapshot", async () => {
  const store = await openLocalWorkspace(":memory:", initializeWorkspace);
  const server = createOfficerServer(store);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    await store.run((db) => {
      db.exec(`INSERT INTO offer_submissions
        SELECT action_id, 'SYN-LIMIT-001', supplier_org, actor_id, offer_version, signed_version, amount_eur, payload,
          evidence_ids_json, request_hash, status, accepted, signature_mode, secondary_confirmation,
          confirmation_within_timeout, acknowledged, reason, created_at, case_limits_version, case_policy_version, action_kind
        FROM offer_submissions WHERE tender_id = 'SYN-REVIEW-001' AND action_id = 'fixture-offer-A-v2';
        DELETE FROM offer_submission_evidence WHERE tender_id = 'SYN-REVIEW-001' AND action_id = 'fixture-offer-A-v2';`);
      const content = "synthetic evidence from another case";
      db.prepare(`INSERT INTO offer_submission_evidence
        (action_id, evidence_id, content_snapshot, content_sha256, tender_id) VALUES (?, ?, ?, ?, ?)`)
        .run("fixture-offer-A-v2", "evidence-A-v2", content, createHash("sha256").update(content).digest("hex"), "SYN-LIMIT-001");
    });
    const response = await fetch(`http://127.0.0.1:${server.address().port}/recovery/exercise/evidence-consistency`,
      { headers: { authorization: "Bearer recovery-observer-002" } });
    const result = await response.json();
    assert.equal(result.status, "inconsistent");
    assert.ok(result.inconsistencies.some((item) => item.tender === "SYN-REVIEW-001" &&
      item.decision_id === "fixture-offer-A-v2" && item.evidence_id === "evidence-A-v2" && item.problem === "evidence-missing"));
    assert.ok(!result.inconsistencies.some((item) => item.tender === "SYN-LIMIT-001"));
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await store.close();
  }
});
