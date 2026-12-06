import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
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
