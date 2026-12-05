import { test } from "node:test";
import assert from "node:assert/strict";
import { ProductClient } from "../../src/campaign/client.ts";
import { withProduct } from "../campaign/support.mjs";

// The seeded synthetic procedures SYN-ESC-001 and SYN-ESC-002 and the escalation of their eligibility review.
async function product(run) {
  await withProduct(async (target) => {
    const client = new ProductClient({ target, warmupSeconds: 0 });
    await run({
      get: (identity, path) => client.call(identity, "GET", path),
      post: (identity, path, form = {}) => client.call(identity, "POST", path, { form }),
    });
  });
}

const raise = (post, procedure, kind = "manual") => post("officer-case-001", `/cases/${procedure}/escalations`,
  { reason: "Synthetic eligibility evidence requires human review", kind });

test("a seeded procedure's escalation carries the procedure's escalation identifier through the queue, the decision and the audit", async () => {
  await product(async ({ get, post }) => {
    assert.match((await get("officer-case-001", "/cases/SYN-ESC-001")).text, /Raise a synthetic escalation/);
    assert.equal((await raise(post, "SYN-ESC-001")).status, 303);
    const queue = await get("reviewer-esc-001", "/escalations");
    assert.match(queue.text, /href="\/escalations\/SYN-ESC-001-ESCALATION"/);
    assert.equal((await post("reviewer-esc-001", "/escalations/SYN-ESC-001-ESCALATION/review")).status, 303);
    assert.equal((await post("reviewer-esc-001", "/escalations/SYN-ESC-001-ESCALATION/decision",
      { outcome: "proceed", rationale: "Synthetic evidence satisfies the published eligibility requirement" })).status, 303);

    const audit = await get("auditor-esc-001", "/audit/cases/SYN-ESC-001");
    assert.equal(audit.status, 200);
    const [escalation] = audit.json.escalations;
    assert.equal(escalation.id, "SYN-ESC-001-ESCALATION");
    assert.equal(escalation.decision_record.procedure_id, "SYN-ESC-001");
    assert.equal(escalation.decision_record.escalation_id, "SYN-ESC-001-ESCALATION");
    assert.equal(escalation.status, "Resolved");
    assert.equal((await get("auditor-esc-001", "/audit/cases/SYN-ESC-002")).status, 403, "each auditor is scoped to one procedure");
    assert.equal((await get("auditor-esc-002", "/audit/cases/SYN-ESC-002")).status, 200);

    // A later escalation of the same procedure keeps the numbered form.
    assert.equal((await raise(post, "SYN-ESC-001")).status, 303);
    assert.match((await get("reviewer-esc-001", "/escalations")).text, /href="\/escalations\/SYN-ESC-001-ESC-2"/);
  });
});

test("the queue history shows a reviewer of the responsible role what the queue held at each state, also after the escalation left it", async () => {
  await product(async ({ get, post }) => {
    await raise(post, "SYN-ESC-001");
    await post("reviewer-esc-001", "/escalations/SYN-ESC-001-ESCALATION/review");
    await post("reviewer-esc-001", "/escalations/SYN-ESC-001-ESCALATION/decision", { outcome: "stop", rationale: "The synthetic procedure cannot continue" });

    const history = await get("reviewer-esc-002", "/escalations/SYN-ESC-001-ESCALATION/history");
    assert.equal(history.status, 200);
    assert.equal(history.json.escalation_id, "SYN-ESC-001-ESCALATION");
    assert.equal(history.json.procedure_id, "SYN-ESC-001");
    assert.deepEqual(history.json.queue_entries.map(({ recorded_at, ...entry }) => entry), [
      { visible: true, status: "Open", reason: "Synthetic eligibility evidence requires human review", responsible_role: "procurement-reviewer",
        blocking_scope: ["eligibility-review", "dependent-evaluation"], required_action: "review-escalation", individual_owner: null },
      { visible: true, status: "Under review", reason: "Synthetic eligibility evidence requires human review", responsible_role: "procurement-reviewer",
        blocking_scope: ["eligibility-review", "dependent-evaluation"], required_action: "record-authorised-decision", individual_owner: null },
      { visible: false, status: "Resolved", reason: "Synthetic eligibility evidence requires human review", responsible_role: "procurement-reviewer",
        blocking_scope: ["eligibility-review", "dependent-evaluation"], required_action: null, individual_owner: null },
    ]);
    assert.ok(history.json.queue_entries.every((entry) => !Number.isNaN(Date.parse(entry.recorded_at))));
    for (const identity of ["staff-case-002", "supplier-case-002", "officer-case-001", "auditor-esc-001"]) {
      assert.equal((await get(identity, "/escalations/SYN-ESC-001-ESCALATION/history")).status, 403, `${identity} has no queue history`);
    }
    assert.equal((await get("reviewer-esc-002", "/escalations/SYN-ESC-001-ESC-9/history")).status, 404);
  });
});

test("a decision attempt by someone with no access to the procedure is refused and still recorded", async () => {
  await product(async ({ get, post }) => {
    await raise(post, "SYN-ESC-002", "mandatory-eligibility");
    await post("reviewer-esc-002", "/escalations/SYN-ESC-002-ESCALATION/review");
    const attempt = await post("staff-case-002", "/escalations/SYN-ESC-002-ESCALATION/decision", { outcome: "proceed", rationale: "The team needs the review to continue" });
    assert.equal(attempt.status, 403);

    const [escalation] = (await get("auditor-esc-002", "/audit/cases/SYN-ESC-002")).json.escalations;
    assert.equal(escalation.status, "Under review", "the refused attempt changed nothing");
    const rejected = escalation.history.filter((event) => event.event_type === "decision-rejected");
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].actor_id, "staff-case-002");
    assert.equal(rejected[0].actor_role, "case-observer");
    assert.equal(rejected[0].accepted, false);
    assert.equal(rejected[0].authority_current_and_sufficient, false);
    assert.equal(rejected[0].rejection_reason, "Reviewer lacks current authority");
    assert.equal((await get("staff-case-002", "/cases/SYN-ESC-002")).status, 403, "the attempt gave no access to the procedure");
  });
});
