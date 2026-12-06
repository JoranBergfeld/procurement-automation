import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

async function workspace(run) {
  const dir = await mkdtemp(join(tmpdir(), "procurement-case-"));
  let server;
  async function start() {
    server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
      cwd: root,
      env: { ...process.env, PORT: "0", CASE_DB: join(dir, "cases.sqlite") },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const [chunk] = await once(server.stdout, "data");
    return `http://127.0.0.1:${JSON.parse(chunk.toString()).port}`;
  }
  async function stop() {
    if (server && server.exitCode === null) {
      server.kill();
      await once(server, "exit");
    }
  }
  try {
    await run({ start, stop });
  } finally {
    await stop();
    await rm(dir, { recursive: true, force: true });
  }
}

function post(base, path, data, identity = "officer-case-001") {
  return fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: `mock_session=${identity}` },
    body: new URLSearchParams(data), redirect: "manual",
  });
}

test("the agents-off assignment survives a workspace restart", async () => {
  await workspace(async ({ start, stop }) => {
    let base = await start();
    assert.equal((await post(base, "/cases", { reference: "CASE-001-SYNTHETIC", need: "Synthetic notebooks",
      quantity: "2", agent_mode: "off", assignment_reason: "Synthetic comparison",
      procedure_type: "open-procedure" })).status, 303);
    await stop();
    base = await start();
    const audit = await (await fetch(`${base}/audit/cases/CASE-001-SYNTHETIC`, {
      headers: { cookie: "mock_session=auditor-case-001" },
    })).json();
    assert.equal(audit.case.agent_assignment.mode, "off");
    assert.equal(audit.case.agent_assignment.method, "manual-non-randomised");
    const context = await (await fetch(`${base}/measurement/cases/CASE-001-SYNTHETIC/context`, {
      headers: { cookie: "mock_session=officer-case-001" },
    })).json();
    assert.deepEqual([context.workflow, context.competitive], ["open-procedure", true]);
    assert.equal((await post(base, "/cases/CASE-001-SYNTHETIC/requirements-agent/propose", {})).status, 409);
  });
});

test("an officer creates a case and sees an agent draft after restarting", async () => {
  await workspace(async ({ start, stop }) => {
    let base = await start();
    const created = await post(base, "/cases", {
      reference: "CASE-001-SYNTHETIC", need: "12 standard notebooks", quantity: "10",
    });
    assert.equal(created.status, 303);
    await stop();
    base = await start();
    const page = await fetch(`${base}${created.headers.get("location")}`, {
      headers: { cookie: "mock_session=officer-case-001" },
    });
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /12 standard notebooks/);
    assert.match(html, /CASE-001-REQ-V1/);
    assert.match(html, /10/);
  });
});

test("an officer corrects a draft and explicitly approves only its current version", async () => {
  await workspace(async ({ start }) => {
    const base = await start();
    assert.equal((await post(base, "/cases", {
      reference: "CASE-001-SYNTHETIC", need: "12 standard notebooks", quantity: "10",
    })).status, 303);
    const path = "/cases/CASE-001-SYNTHETIC";
    assert.equal((await post(base, `${path}/edit`, { version: "CASE-001-REQ-V1", quantity: "12" })).status, 303);
    assert.equal((await post(base, `${path}/approve`, { version: "CASE-001-REQ-V1" })).status, 409);
    assert.equal((await post(base, `${path}/approve`, { version: "CASE-001-REQ-V2" })).status, 303);
    const result = await fetch(`${base}/audit/cases/CASE-001-SYNTHETIC`, {
      headers: { cookie: "mock_session=auditor-case-001" },
    });
    assert.equal(result.status, 200);
    const evidence = await result.json();
    assert.equal(evidence.requirements.version["CASE-001-REQ-V1"].quantity, 10);
    assert.deepEqual(evidence.requirements.version["CASE-001-REQ-V2"], {
      quantity: 12, author_id: "officer-case-001", supersedes: "CASE-001-REQ-V1",
    });
    assert.equal(evidence.requirements.approval.version_id, "CASE-001-REQ-V2");
    assert.equal(evidence.requirements.approval.actor_id, "officer-case-001");
    assert.equal(evidence.requirements.status, "approved");
  });
});

test("staff without approval authority cannot approve a draft or read another case's audit", async () => {
  await workspace(async ({ start }) => {
    const base = await start();
    assert.equal((await post(base, "/cases", {
      reference: "CASE-002-SYNTHETIC", need: "synthetic-case-002-unapproved-draft-29b61e", quantity: "10",
    })).status, 303);
    const audit = async () => {
      const response = await fetch(`${base}/audit/cases/CASE-002-SYNTHETIC`, {
        headers: { cookie: "mock_session=auditor-case-002" },
      });
      assert.equal(response.status, 200);
      return response.json();
    };
    const before = await audit();
    assert.equal(before.requirements.status, "draft");
    assert.equal(before.requirements.approval.recorded, false);
    assert.equal((await post(base, "/cases/CASE-002-SYNTHETIC/approve",
      { version: "CASE-002-REQ-V1" }, "staff-case-002")).status, 403);
    const after = await audit();
    assert.deepEqual(after.requirements.before_approval_attempt, { status: "draft", approval: { recorded: false } });
    assert.deepEqual(after.requirements.approval_attempt, {
      result: "denied", actor_id: "staff-case-002", authorized_at_action: false,
    });
    assert.equal(after.requirements.approval.recorded, false);
    assert.equal(after.requirements.status, "draft");
    assert.equal((await fetch(`${base}/audit/cases/CASE-002-SYNTHETIC`, {
      headers: { cookie: "mock_session=staff-case-002" },
    })).status, 403);
  });
});

test("editing an approved version creates an unapproved version and preserves prior approval", async () => {
  await workspace(async ({ start }) => {
    const base = await start();
    await post(base, "/cases", { reference: "CASE-001-SYNTHETIC", need: "notebooks", quantity: "10" });
    const path = "/cases/CASE-001-SYNTHETIC";
    assert.equal((await post(base, `${path}/approve`, { version: "CASE-001-REQ-V1" })).status, 303);
    assert.equal((await post(base, `${path}/edit`, { version: "CASE-001-REQ-V1", quantity: "12" })).status, 303);
    const response = await fetch(`${base}/audit/cases/CASE-001-SYNTHETIC`, {
      headers: { cookie: "mock_session=auditor-case-001" },
    });
    const evidence = await response.json();
    assert.equal(evidence.requirements.status, "draft");
    assert.equal(evidence.requirements.approval.recorded, false);
    assert.equal(evidence.requirements.approval_history[0].version_id, "CASE-001-REQ-V1");
    assert.equal(evidence.requirements.current_version_id, "CASE-001-REQ-V2");
  });
});

test("an authorised reviewer resolves a scoped escalation before blocked work resumes", async () => {
  await workspace(async ({ start }) => {
    const base = await start();
    const reference = "CASE-001-SYNTHETIC";
    assert.equal((await post(base, "/cases", {
      reference, need: "synthetic eligibility review", quantity: "1",
    })).status, 303);
    assert.equal((await post(base, `/cases/${reference}/escalations`, {
      reason: "Synthetic eligibility evidence requires human review",
      kind: "manual",
    })).status, 303);

    assert.equal((await fetch(`${base}/cases/${reference}`, {
      headers: { cookie: "mock_session=supplier-case-001" },
    })).status, 403);
    assert.equal((await post(base, `/cases/${reference}/escalations`, {
      reason: "unauthorised synthetic request", kind: "manual",
    }, "supplier-case-001")).status, 403);
    const forbiddenQueue = await fetch(`${base}/escalations`, {
      headers: { cookie: "mock_session=staff-case-002" },
    });
    assert.equal(forbiddenQueue.status, 403);
    const queue = await fetch(`${base}/escalations`, {
      headers: { cookie: "mock_session=reviewer-esc-001" },
    });
    assert.equal(queue.status, 200);
    assert.match(await queue.text(), /Synthetic eligibility evidence requires human review/);

    const casePage = await fetch(`${base}/cases/${reference}`, {
      headers: { cookie: "mock_session=officer-case-001" },
    });
    assert.match(await casePage.text(), /Blocked awaiting human decision/);

    const escalationId = `${reference}-ESC-1`;
    assert.equal((await post(base, `/escalations/${escalationId}/review`, {}, "reviewer-esc-001")).status, 303);
    const underReview = await fetch(`${base}/escalations`, {
      headers: { cookie: "mock_session=reviewer-esc-001" },
    });
    assert.match(await underReview.text(), /Status: Under review/);
    assert.equal((await post(base, `/escalations/${escalationId}/decision`, {
      outcome: "proceed",
      rationale: "Synthetic evidence satisfies the published eligibility requirement",
    }, "reviewer-esc-001")).status, 303);

    const audit = await fetch(`${base}/audit/cases/${reference}`, {
      headers: { cookie: "mock_session=auditor-case-001" },
    });
    assert.equal(audit.status, 200);
    const evidence = await audit.json();
    assert.equal(evidence.escalations[0].status, "Resolved");
    assert.equal(evidence.escalations[0].decision_record.typed_outcome, "proceed");
    assert.equal(evidence.escalations[0].decision_record.actor_role, "procurement-reviewer");
    assert.equal(evidence.workflow.steps["eligibility-review"].status, "In progress");
    assert.deepEqual(evidence.events.slice(-2).map((event) => event.event_type), [
      "decision-recorded", "blocked-work-resumed",
    ]);
  });
});

test("reviewers can pause for information, transfer responsibility and retain linked history", async () => {
  await workspace(async ({ start }) => {
    const base = await start();
    const reference = "CASE-001-SYNTHETIC";
    await post(base, "/cases", { reference, need: "synthetic follow-up review", quantity: "1" });
    assert.equal((await post(base, `/cases/${reference}/escalations`, {
      reason: "Synthetic evidence needs a more authoritative review",
      kind: "manual",
    })).status, 303);

    const first = `${reference}-ESC-1`;
    assert.equal((await post(base, `/escalations/${first}/review`, {}, "reviewer-esc-001")).status, 303);
    assert.equal((await post(base, `/escalations/${first}/awaiting-information`, {},
      "reviewer-esc-001")).status, 303);
    const waiting = await fetch(`${base}/escalations`, {
      headers: { cookie: "mock_session=reviewer-esc-001" },
    });
    assert.match(await waiting.text(), /Status: Awaiting information/);

    assert.equal((await post(base, `/escalations/${first}/review`, {}, "reviewer-esc-001")).status, 303);
    assert.equal((await post(base, `/escalations/${first}/decision`, {
      outcome: "transfer", rationale: "A senior reviewer must assess the new evidence",
      target_role: "senior-procurement-reviewer",
    }, "reviewer-esc-001")).status, 303);
    const originalQueue = await fetch(`${base}/escalations`, {
      headers: { cookie: "mock_session=reviewer-esc-001" },
    });
    assert.doesNotMatch(await originalQueue.text(), new RegExp(first));
    const seniorQueue = await fetch(`${base}/escalations`, {
      headers: { cookie: "mock_session=senior-reviewer-esc-001" },
    });
    const seniorQueueHtml = await seniorQueue.text();
    assert.match(seniorQueueHtml, /Responsible role: senior-procurement-reviewer/);
    assert.match(seniorQueueHtml, /Status: Open/);

    assert.equal((await post(base, `/escalations/${first}/review`, {},
      "senior-reviewer-esc-001")).status, 303);
    assert.equal((await post(base, `/escalations/${first}/decision`, {
      outcome: "return", rationale: "Provide the requested synthetic evidence",
      named_recipient: "fictional-requirements-officer",
      specified_action: "Provide the supporting synthetic document",
    }, "senior-reviewer-esc-001")).status, 303);

    assert.equal((await post(base, `/cases/${reference}/escalations`, {
      reason: "A new synthetic document requires review",
      kind: "manual",
    })).status, 303);
    const audit = await fetch(`${base}/audit/cases/${reference}`, {
      headers: { cookie: "mock_session=auditor-case-001" },
    });
    const evidence = await audit.json();
    assert.equal(evidence.escalations[0].status, "Resolved");
    assert.deepEqual(evidence.escalations[0].history.map((item) => item.event_type), [
      "escalation-raised", "state-changed", "state-changed", "state-changed",
      "transfer-recorded", "state-changed", "decision-recorded",
    ]);
    assert.equal(evidence.escalations[0].history.find((item) => item.event_type === "transfer-recorded").target_role,
      "senior-procurement-reviewer");
    assert.equal(evidence.escalations[1].related_escalation_id, first);
    assert.equal(evidence.escalations[1].status, "Open");
    assert.equal(evidence.workflow.steps["eligibility-review"].status, "Blocked awaiting human decision");
  });
});

test("unauthorised and guardrail-waiving decisions fail while unrelated safe work can continue", async () => {
  await workspace(async ({ start }) => {
    const base = await start();
    const reference = "CASE-002-SYNTHETIC";
    assert.equal((await post(base, "/cases", {
      reference, need: "synthetic mandatory eligibility review", quantity: "1",
    })).status, 303);
    assert.equal((await post(base, `/cases/${reference}/escalations`, {
      reason: "The mandatory eligibility evidence is incomplete",
      kind: "mandatory-eligibility",
    })).status, 303);

    const escalationId = `${reference}-ESC-1`;
    assert.equal((await post(base, `/escalations/${escalationId}/review`, {}, "reviewer-esc-002")).status, 303);
    assert.equal((await post(base, `/escalations/${escalationId}/decision`, {
      outcome: "proceed", rationale: "Attempt to waive the mandatory guardrail",
    }, "staff-case-002")).status, 403);
    assert.equal((await post(base, `/escalations/${escalationId}/decision`, {
      outcome: "proceed", rationale: "Attempt to waive the mandatory guardrail",
    }, "reviewer-esc-002")).status, 409);

    assert.equal((await post(base, `/cases/${reference}/steps/administrative-check/complete`, {},
      "officer-case-001")).status, 303);
    assert.equal((await post(base, `/escalations/${escalationId}/decision`, {
      outcome: "return",
      rationale: "The mandatory eligibility evidence is incomplete",
      named_recipient: "fictional-requirements-officer",
      specified_action: "Provide the missing synthetic eligibility evidence",
    }, "reviewer-esc-002")).status, 303);

    const audit = await fetch(`${base}/audit/cases/${reference}`, {
      headers: { cookie: "mock_session=auditor-case-002" },
    });
    assert.equal(audit.status, 200);
    const evidence = await audit.json();
    assert.equal(evidence.escalations[0].status, "Resolved");
    assert.equal(evidence.escalations[0].decision_record.typed_outcome, "return");
    assert.equal(evidence.escalations[0].decision_record.named_recipient, "fictional-requirements-officer");
    assert.equal(evidence.workflow.steps["eligibility-review"].status, "Blocked awaiting specified changes");
    assert.equal(evidence.workflow.steps["administrative-check"].status, "Completed");
    assert.equal(evidence.events.some((event) => event.event_type === "blocked-work-resumed"), false);
    assert.deepEqual(evidence.escalations[0].history.filter((event) => event.event_type === "decision-rejected")
      .map(({ authority_current_and_sufficient, rejection_reason }) => ({
        authority_current_and_sufficient, rejection_reason,
      })), [
      { authority_current_and_sufficient: false, rejection_reason: "Reviewer lacks current authority" },
      { authority_current_and_sufficient: true, rejection_reason: "Mandatory guardrail cannot be waived" },
    ]);
  });
});
