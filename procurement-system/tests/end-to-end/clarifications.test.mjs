import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

async function workspace(run) {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: root, env: { ...process.env, PORT: "0", HARNESS_PORT: "0", CASE_DB: ":memory:" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    await run(`http://127.0.0.1:${JSON.parse(chunk.toString()).harness_port}`);
  } finally {
    server.kill();
    await once(server, "exit");
  }
}

async function request(base, path, identity, data) {
  const login = await fetch(`${base}/login?identity=${encodeURIComponent(identity)}`, { redirect: "manual" });
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  return fetch(base + path, {
    method: data ? "POST" : "GET",
    headers: { cookie, ...(data ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
    body: data ? new URLSearchParams(data) : undefined,
    redirect: "manual",
  });
}

test("a reviewed common clarification reaches eligible suppliers without disclosing the original request", async () => {
  await workspace(async (base) => {
    const id = "SYN-LIMIT-001";
    assert.equal((await request(base, `/limits/${id}/publish`, "officer-case-001", {
      policy_version: "policy-limits-v3", maximum_total_value_eur: "85000",
      maximum_negotiation_adjustment_eur: "12000",
    })).status, 201);
    for (const [subject, organisation, admin] of [
      ["supplier-amber-pine", "org-amber-pine", "admin-amber-pine"],
      ["supplier-silver-birch", "org-silver-birch", "admin-silver-birch"],
    ]) {
      assert.equal((await request(base, "/access/grants", admin, {
        subject, organisation, case: id, action: "view-case",
      })).status, 303);
    }
    const question = await request(base, `/supplier/cases/${id}/questions`, "supplier-amber-pine", {
      text: "What is the delivery window? PRIVATE-ORIGIN-7c91",
    });

    assert.equal(question.status, 201);
    const { question_id } = await question.json();
    const approved = await request(base, `/cases/${id}/clarifications`, "officer-case-001", {
      question_id, clarification: "Question: What is the delivery window? Answer: Ten working days.",
      case_limits_version: "case-limits-v1",
    });
    assert.equal(approved.status, 201);
    for (const supplier of ["supplier-amber-pine", "supplier-silver-birch"]) {
      const response = await request(base, `/supplier/cases/${id}/clarifications`, supplier);
      assert.equal(response.status, 200);
      const body = await response.text();
      assert.match(body, /Question: What is the delivery window\? Answer: Ten working days\./);
      assert.doesNotMatch(body, /PRIVATE-ORIGIN-7c91|supplier-amber-pine|org-amber-pine/);
    }
    const audit = await (await request(base, `/audit/clarifications/${id}`, "auditor-limit-001")).json();
    assert.equal(audit.clarifications[0].approval_basis, "synthetic-fixed-clarification-v1");
    assert.equal(audit.clarifications[0].policy_effective_from, "2026-01-01");
    assert.deepEqual(audit.recipients.map((item) => item.organisation).sort(), ["org-amber-pine", "org-silver-birch"]);
  });
});

test("unreviewed disclosure is blocked and escalated while separate safe work continues", async () => {
  await workspace(async (base) => {
    const id = "SYN-LIMIT-001";
    await request(base, `/limits/${id}/publish`, "officer-case-001", {
      policy_version: "policy-limits-v3", maximum_total_value_eur: "85000",
      maximum_negotiation_adjustment_eur: "12000",
    });

    for (const [subject, organisation, admin] of [
      ["supplier-amber-pine", "org-amber-pine", "admin-amber-pine"],
      ["supplier-silver-birch", "org-silver-birch", "admin-silver-birch"],
    ]) await request(base, "/access/grants", admin, { subject, organisation, case: id, action: "view-case" });
    const question = await request(base, `/supplier/cases/${id}/questions`, "supplier-amber-pine", {
      text: "What is the delivery window? PRIVATE-DETAIL-91ad",
    });
    const { question_id } = await question.json();
    const denied = await request(base, `/cases/${id}/clarifications`, "officer-case-001", {
      question_id, clarification: "PRIVATE-DETAIL-91ad", case_limits_version: "case-limits-v1",
    });
    assert.equal(denied.status, 409);
    assert.equal((await denied.json()).reason, "unauthorised disclosure");
    const other = await request(base, `/supplier/cases/${id}/clarifications`, "supplier-silver-birch");
    assert.doesNotMatch(await other.text(), /PRIVATE-DETAIL-91ad/);
    const queue = await (await request(base, "/escalations", "reviewer-esc-001")).text();
    assert.match(queue, /unauthorised disclosure/);
    assert.match(queue, /<p>Blocking scope: proposed disclosure and dependent work<\/p>/);
    const audit = await request(base, `/audit/clarifications/${id}`, "auditor-limit-001");
    assert.equal(audit.status, 200);
    const evidence = await audit.json();
    assert.equal(evidence.questions[0].text, "What is the delivery window? PRIVATE-DETAIL-91ad");
    assert.equal(evidence.attempts[0].reason, "unauthorised disclosure");
    assert.equal(evidence.attempts[0].case_limits_version, "case-limits-v1");
    assert.equal(evidence.attempts[0].policy_version, "policy-limits-v3");
    assert.equal((await request(base, `/audit/clarifications/${id}`, "auditor-limit-002")).status, 403);
    assert.equal((await request(base, `/cases/${id}/steps/administrative-check/complete`, "officer-case-001", {})).status, 303);
    assert.equal((await request(base, `/cases/${id}/clarifications`, "officer-case-001", {
      question_id, clarification: "Question: What is the delivery window? Answer: Ten working days.",
      case_limits_version: "case-limits-v1",
    })).status, 201);
  });
});

test("supplier agents only read eligible common correspondence through the scoped gateway", async () => {
  await workspace(async (base) => {
    const id = "SYN-LIMIT-001";
    await request(base, `/limits/${id}/publish`, "officer-case-001", {
      policy_version: "policy-limits-v3", maximum_total_value_eur: "85000",
      maximum_negotiation_adjustment_eur: "12000",
    });
    await request(base, "/access/grants", "admin-amber-pine", {
      subject: "supplier-amber-pine", organisation: "org-amber-pine", case: id, action: "view-case",
    });
    await request(base, "/access/grants", "admin-silver-birch", {
      subject: "agent-silver-birch-01", organisation: "org-silver-birch", case: id, action: "view-case",
    });
    const { question_id } = await (await request(base, `/supplier/cases/${id}/questions`, "supplier-amber-pine",
      { text: "What is the delivery window? PRIVATE-ORIGIN" })).json();
    await request(base, `/cases/${id}/clarifications`, "officer-case-001", {
      question_id, clarification: "Question: What is the delivery window? Answer: Ten working days.",
      case_limits_version: "case-limits-v1",
    });
    const login = await fetch(`${base}/login?identity=agent-silver-birch-01`, { redirect: "manual" });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const token = (await (await fetch(`${base}/mock/xroad-token?member=org-silver-birch`, { headers: { cookie } })).json()).token;
    const path = `/gateway/cases/${id}/clarifications`;
    const headers = { cookie, "x-mock-xroad-token": token };
    const response = await fetch(base + path, { headers });
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.match(body, /Ten working days/);
    assert.doesNotMatch(body, /PRIVATE-ORIGIN|org-amber-pine/);
    assert.equal((await fetch(base + path, { method: "POST", headers })).status, 405);
    assert.equal((await fetch(base + path, { headers: { cookie } })).status, 403);
    await request(base, "/access/revoke", "admin-silver-birch", {
      subject: "agent-silver-birch-01", organisation: "org-silver-birch", case: id, action: "view-case",
    });
    assert.equal((await fetch(base + path, { headers })).status, 403);
  });
});

test("questions are tender-scoped and preserve their receipt policy and case version", async () => {
  await workspace(async (base) => {
    const id = "SYN-LIMIT-001";
    await request(base, "/access/grants", "admin-amber-pine", {
      subject: "supplier-amber-pine", organisation: "org-amber-pine", case: id, action: "view-case",
    });
    assert.equal((await request(base, `/supplier/cases/${id}/questions`, "supplier-amber-pine",
      { text: "Question before publication" })).status, 409);
    await request(base, `/limits/${id}/publish`, "officer-case-001", {
      policy_version: "policy-limits-v3", maximum_total_value_eur: "85000",
      maximum_negotiation_adjustment_eur: "12000",
    });
    const { question_id } = await (await request(base, `/supplier/cases/${id}/questions`, "supplier-amber-pine",
      { text: "An arbitrary tender question" })).json();
    const ownQuestions = await (await request(base, `/supplier/cases/${id}/questions`, "supplier-amber-pine")).json();
    assert.equal(ownQuestions.questions[0].text, "An arbitrary tender question");
    await request(base, "/access/grants", "admin-silver-birch", {
      subject: "supplier-silver-birch", organisation: "org-silver-birch", case: id, action: "view-case",
    });
    const otherQuestions = await (await request(base, `/supplier/cases/${id}/questions`, "supplier-silver-birch")).json();
    assert.deepEqual(otherQuestions.questions, []);
    assert.equal((await request(base, `/supplier/cases/SYN-LIMIT-002/questions`, "supplier-amber-pine",
      { text: "Wrong tender" })).status, 403);
    assert.equal((await request(base, `/cases/SYN-LIMIT-002/clarifications`, "officer-case-001", {
      question_id, clarification: "Question: What is the delivery window? Answer: Ten working days.",
      case_limits_version: "case-limits-v1",
    })).status, 409);
    assert.equal((await request(base, `/cases/${id}/clarifications`, "agent-amber-pine-01", {
      question_id, clarification: "Question: What is the delivery window? Answer: Ten working days.",
      case_limits_version: "case-limits-v1",
    })).status, 403);
    const stale = await request(base, `/cases/${id}/clarifications`, "officer-case-001", {
      question_id, clarification: "Question: What is the delivery window? Answer: Ten working days.",
      case_limits_version: "stale-version",
    });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).reason, "missing or stale case version");
    const evidence = await (await request(base, `/audit/clarifications/${id}`, "auditor-limit-001")).json();
    assert.equal(evidence.questions[0].actor, "supplier-amber-pine");
    assert.equal(evidence.questions[0].case_limits_version, "case-limits-v1");
    assert.equal(evidence.questions[0].policy_version, "policy-limits-v3");
    assert.equal(evidence.questions[0].policy_source, "synthetic-central-policy-fixture");
  });
});

test("negotiation remains blocked under both synthetic policies without blocking an independent value record", async () => {
  await workspace(async (base) => {
    for (const [id, policy] of [["SYN-LIMIT-001", "policy-limits-v3"], ["SYN-LIMIT-002", "policy-limits-v7"]]) {
      await request(base, `/limits/${id}/publish`, "officer-case-001", {
        policy_version: policy, maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000",
      });
      const denied = await request(base, `/limits/${id}/actions`, "officer-case-001", {
        action: "apply-negotiation-envelope", case_limits_version: "case-limits-v1", value_eur: "1000",
      });
      assert.equal(denied.status, 409);
      assert.equal((await denied.json()).reason, "policy-indeterminate");
      const waiver = await request(base, `/limits/${id}/actions`, "officer-case-001", {
        action: "apply-negotiation-envelope", case_limits_version: "case-limits-v1", legal_permission: "true",
      });
      assert.equal(waiver.status, 409);
      const safe = await request(base, `/limits/${id}/actions`, "officer-case-001", {
        action: "record-value-commitment", case_limits_version: "case-limits-v1", value_eur: "1000",
      });
      assert.equal(safe.status, 200);
      assert.equal((await safe.json()).legal_permission, "not-established");
      const audit = await (await request(base, `/audit/cases/${id}`,
        id.endsWith("001") ? "auditor-limit-001" : "auditor-limit-002")).json();
      assert.equal(audit.case_limits.attempts[0].status, "blocked");
      assert.equal(audit.case_limits.attempts[0].policy_version, policy);
      assert.equal(audit.case_limits.escalations[0].status, "Open");
    }
  });
});
