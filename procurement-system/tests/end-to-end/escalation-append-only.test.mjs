import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { escalationAuditEvidence, raisePolicyEscalation } from "../../src/officer-workspace/escalation.ts";

// An escalation's history is append-only and its recorded parts are final. The store enforces this, and the audit
// export says so only because the store does.
const reference = "CASE-NO-ELIGIBLE-OFFERS";
function raised() {
  const db = new DatabaseSync(":memory:");
  initializeWorkspace(db);
  const id = raisePolicyEscalation(db, reference, "officer-syn-002", "Synthetic reason", "criteria-syn-002-v1", "award-recommendation",
    { required_action: "human review" }, ["award-recommendation"]);
  return { db, id, exported: () => escalationAuditEvidence(db, reference).escalations.find((item) => item.id === id) };
}

test("an open escalation asks for human review and is reported append-only", () => {
  const { db, exported } = raised();
  const escalation = exported();
  assert.equal(escalation.status, "Open");
  assert.equal(escalation.required_action, "human review");
  assert.equal(escalation.append_only, true);
  assert.equal(escalation.history.length, 1);
  db.close();
});

test("the store refuses to change or delete an escalation's history, its raising record or a recorded decision", () => {
  const { db, id, exported } = raised();
  const before = JSON.stringify(exported());
  for (const statement of [
    "UPDATE case_events SET payload = '{}' WHERE escalation_id = ?",
    "DELETE FROM case_events WHERE escalation_id = ?",
    "DELETE FROM escalations WHERE id = ?",
    "UPDATE escalations SET reason = 'rewritten' WHERE id = ?",
    "UPDATE escalations SET raised_by = 'someone-else' WHERE id = ?",
    "UPDATE escalations SET blocking_scope = '[]' WHERE id = ?",
  ]) assert.throws(() => db.prepare(statement).run(id), /append-only|final|fixed|never deleted/, statement);
  assert.equal(JSON.stringify(exported()), before);

  // The workflow's own transitions still work, and once a decision is recorded nothing about the escalation changes.
  db.prepare("UPDATE escalations SET status = 'Under review' WHERE id = ?").run(id);
  assert.equal(exported().required_action, "record-authorised-decision");
  db.prepare("UPDATE escalations SET status = 'Resolved', decision_record = ? WHERE id = ?").run(JSON.stringify({ typed_outcome: "stop" }), id);
  for (const statement of [
    "UPDATE escalations SET decision_record = '{}' WHERE id = ?",
    "UPDATE escalations SET status = 'Open' WHERE id = ?",
  ]) assert.throws(() => db.prepare(statement).run(id), /final/, statement);
  assert.deepEqual(exported().decision_record, { typed_outcome: "stop" });
  db.close();
});

test("the append-only statement follows the enforcement: without it the export does not make the claim", () => {
  const { db, exported } = raised();
  db.exec("DROP TRIGGER case_events_append_only_update");
  assert.equal(exported().append_only, false);
  db.close();
});