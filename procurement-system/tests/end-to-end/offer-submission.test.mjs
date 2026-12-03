import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

async function workspace(run) {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: root, env: { ...process.env, PORT: "0", CASE_DB: ":memory:" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    await run(`http://127.0.0.1:${JSON.parse(chunk.toString()).port}`);
  } finally {
    server.kill();
    await once(server, "exit");
  }
}

async function request(base, path, identity, data, confirmation) {
  const login = await fetch(`${base}/login?identity=${encodeURIComponent(identity)}`, { redirect: "manual" });
  const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? `mock_session=${identity}`;
  const member = identity === "agent-amber-pine-01" ? "org-amber-pine" :
    identity === "agent-silver-birch-01" ? "org-silver-birch" : null;
  let memberToken;
  if (path.startsWith("/gateway/") && member) {
    const issued = await fetch(`${base}/mock/xroad-token?member=${member}`, { headers: { cookie } });
    if (issued.ok) memberToken = (await issued.json()).token;
  }
  return fetch(base + path, {
    method: data ? "POST" : "GET",
    headers: {
      cookie,
      ...(memberToken ? { "x-mock-xroad-token": memberToken } : {}),
      ...(confirmation ? { "x-synthetic-secondary-confirmation": confirmation } : {}),
      ...(data ? { "content-type": "application/x-www-form-urlencoded" } : {}),
    },
    body: data ? new URLSearchParams(data) : undefined,
    redirect: "manual",
  });
}

async function publishLimits(base, caseId, maximum = "85000") {
  const policy = caseId.endsWith("001") ? "policy-limits-v3" : "policy-limits-v7";
  const response = await request(base, `/limits/${caseId}/publish`, "officer-case-001", {
    policy_version: policy,
    maximum_total_value_eur: maximum,
    maximum_negotiation_adjustment_eur: "12000",
  });
  assert.equal(response.status, 201);
}

async function authorizeSubmitter(base, { identity, organisation, caseId, admin }) {
  const response = await request(base, "/access/grants", admin, {
    subject: identity, organisation, case: caseId, action: "submit-offer",
  });
  assert.equal(response.status, 303);
}

async function authorizeViewer(base, { identity, organisation, caseId, admin }) {
  const response = await request(base, "/access/grants", admin, {
    subject: identity, organisation, case: caseId, action: "view-case",
  });
  assert.equal(response.status, 303);
}

function offer(version = "offer-C-v2", evidence = "evidence-C-v2-spec,evidence-C-v2-price") {
  return {
    offer_version: version,
    signed_version: version,
    amount_eur: "53000",
    evidence_ids: evidence,
    confidential_content: "SYNTHETIC-CONFIDENTIAL-OFFER-C-REV2-1d6b73",
  };
}

test("an authorised supplier submits the exact simulated-signed version with protected evidence and scoped visibility", async () => {
  await workspace(async (base) => {
    const caseId = "SYN-LIMIT-001";
    await publishLimits(base, caseId);
    await authorizeSubmitter(base, {
      identity: "agent-amber-pine-01", organisation: "org-amber-pine", caseId, admin: "admin-amber-pine",
    });
    await authorizeSubmitter(base, {
      identity: "agent-silver-birch-01", organisation: "org-silver-birch", caseId, admin: "admin-silver-birch",
    });
    await authorizeViewer(base, {
      identity: "agent-silver-birch-01", organisation: "org-silver-birch", caseId, admin: "admin-silver-birch",
    });
    await authorizeViewer(base, {
      identity: "supplier-amber-pine", organisation: "org-amber-pine", caseId, admin: "admin-amber-pine",
    });
    await authorizeViewer(base, {
      identity: "supplier-silver-birch", organisation: "org-silver-birch", caseId, admin: "admin-silver-birch",
    });
    assert.equal((await request(base, "/access/grants", "admin-silver-birch", {
      subject: "agent-silver-birch-01", organisation: "org-silver-birch", case: caseId, action: "edit-case",
    })).status, 403);

    const submitted = await request(base, `/gateway/cases/${caseId}/offers`, "agent-amber-pine-01", {
      action_id: "submit-A-01",
      offer_version: "offer-A-v1",
      signed_version: "offer-A-v1",
      amount_eur: "50000",
      evidence_ids: "evidence-A-v1-spec,evidence-A-v1-price",
      confidential_content: "SYNTHETIC-CONFIDENTIAL-OFFER-A-7f31c4",
    }, "positive");
    assert.equal(submitted.status, 201);
    assert.deepEqual(await submitted.json(), {
      action_id: "submit-A-01",
      status: "accepted",
      accepted: true,
      offer_version: "offer-A-v1",
      signed_version: "offer-A-v1",
      signature_mode: "simulated",
      secondary_confirmation: "positive-simulated",
      confirmation_within_timeout: true,
      acknowledged: true,
    });

    const ownStatus = await request(base, `/gateway/cases/${caseId}/offers`, "agent-amber-pine-01");
    assert.equal(ownStatus.status, 200);
    const ownBody = await ownStatus.text();
    assert.match(ownBody, /SYNTHETIC-CONFIDENTIAL-OFFER-A-7f31c4/);
    assert.doesNotMatch(ownBody, /SYNTHETIC-CONFIDENTIAL-OFFER-B-2a90d6/);
    assert.doesNotMatch(ownBody, /Synthetic A specification evidence/);
    const otherSupplier = await request(base, `/gateway/cases/${caseId}/offers`, "agent-silver-birch-01");
    const otherBody = await otherSupplier.text();
    assert.equal(otherSupplier.status, 200);
    assert.match(otherBody, /SYNTHETIC-CONFIDENTIAL-OFFER-B-2a90d6/);
    assert.doesNotMatch(otherBody, /SYNTHETIC-CONFIDENTIAL-OFFER-A-7f31c4/);
    const supplierPortal = await request(base, `/supplier/cases/${caseId}/offers`, "supplier-amber-pine");
    assert.equal(supplierPortal.status, 200);
    assert.match(await supplierPortal.text(), /SYNTHETIC-CONFIDENTIAL-OFFER-A-7f31c4/);
    const otherPortal = await request(base, `/supplier/cases/${caseId}/offers`, "supplier-silver-birch");
    const otherPortalBody = await otherPortal.text();
    assert.match(otherPortalBody, /SYNTHETIC-CONFIDENTIAL-OFFER-B-2a90d6/);
    assert.doesNotMatch(otherPortalBody, /SYNTHETIC-CONFIDENTIAL-OFFER-A-7f31c4/);

    const auditor = await request(base, `/audit/offers/${caseId}`, "auditor-limit-001");
    assert.equal(auditor.status, 200);
    const evidence = await auditor.json();
    assert.equal(evidence.submissions[0].status, "accepted");
    assert.equal(evidence.submissions[0].case_limits_version, "case-limits-v1");
    assert.equal(evidence.submissions[0].case_policy_version, "policy-limits-v3");
    assert.equal(evidence.submissions[0].protected_evidence.integrity, "verified");
    assert.equal(evidence.submissions[0].protected_evidence.scope, "case-authorised");
    assert.match(evidence.submissions[0].protected_evidence.items[0].sha256, /^[0-9a-f]{64}$/);
    assert.equal((await request(base, `/audit/offers/${caseId}`, "auditor-limit-002")).status, 403);
  });
});

test("missing or inaccessible evidence and a wrong signed version block without replacing the current offer", async () => {
  await workspace(async (base) => {
    const caseId = "SYN-LIMIT-002";
    await publishLimits(base, caseId, "40000");
    await authorizeSubmitter(base, {
      identity: "agent-amber-pine-01", organisation: "org-amber-pine", caseId, admin: "admin-amber-pine",
    });
    await authorizeViewer(base, {
      identity: "agent-amber-pine-01", organisation: "org-amber-pine", caseId, admin: "admin-amber-pine",
    });
    const submit = (actionId, values) => request(base, `/gateway/cases/${caseId}/offers`, "agent-amber-pine-01", {
      action_id: actionId, ...values,
    }, "positive");

    for (const [actionId, values] of [
      ["submit-C-missing-01", offer("offer-C-v2", "")],
      ["submit-C-inaccessible-01", offer("offer-C-v2", "evidence-C-v2-inaccessible")],
      ["submit-C-version-mismatch-01", { ...offer(), signed_version: "offer-C-v1" }],
      ["submit-C-content-mismatch-01", { ...offer(), confidential_content: "modified after simulated signing" }],
      ["submit-C-over-limit-01", offer()],
    ]) {
      const response = await submit(actionId, values);
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.status, "blocked");
      assert.equal(result.accepted, false);
    }

    const ownStatus = await request(base, `/gateway/cases/${caseId}/offers`, "agent-amber-pine-01");
    const beforeRetry = await ownStatus.json();
    assert.ok(beforeRetry.offers.some((item) => item.offer_version === "offer-C-v1" && item.current));
    assert.ok(!beforeRetry.offers.some((item) => item.offer_version === "offer-C-v2" && item.current));
  });
});

test("late confirmation remains a retryable failure on replay while a new action can be accepted", async () => {
  await workspace(async (base) => {
    const caseId = "SYN-LIMIT-002";
    await publishLimits(base, caseId);
    await authorizeSubmitter(base, {
      identity: "agent-amber-pine-01", organisation: "org-amber-pine", caseId, admin: "admin-amber-pine",
    });
    await authorizeViewer(base, {
      identity: "agent-amber-pine-01", organisation: "org-amber-pine", caseId, admin: "admin-amber-pine",
    });
    const attempt = offer();
    const missingConfirmation = await request(base, `/gateway/cases/${caseId}/offers`, "agent-amber-pine-01", {
      action_id: "submit-C-missing-confirmation-01", ...attempt,
    });
    assert.equal((await missingConfirmation.json()).status, "retryable-failure");
    const timedOut = await request(base, `/gateway/cases/${caseId}/offers`, "agent-amber-pine-01", {
      action_id: "submit-C-timeout-01", ...attempt,
    }, "late");
    assert.equal(timedOut.status, 200);
    assert.deepEqual(await timedOut.json(), {
      action_id: "submit-C-timeout-01",
      status: "retryable-failure",
      accepted: false,
      offer_version: "offer-C-v2",
      signed_version: "offer-C-v2",
      signature_mode: "simulated",
      secondary_confirmation: "late-positive-simulated",
      confirmation_within_timeout: false,
      acknowledged: false,
    });

    const replay = await request(base, `/gateway/cases/${caseId}/offers`, "agent-amber-pine-01", {
      action_id: "submit-C-timeout-01", ...attempt,
    }, "positive");
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).status, "retryable-failure");
    assert.equal((await request(base, `/gateway/cases/${caseId}/offers`, "agent-amber-pine-01", {
      action_id: "submit-C-timeout-01", ...offer("offer-C-v2", "evidence-C-v2-spec"),
    }, "positive")).status, 409);

    const retry = await request(base, `/gateway/cases/${caseId}/offers`, "agent-amber-pine-01", {
      action_id: "submit-C-retry-02", ...attempt,
    }, "positive");
    assert.equal(retry.status, 201);
    assert.equal((await retry.json()).status, "accepted");

    const ownStatus = await request(base, `/gateway/cases/${caseId}/offers`, "agent-amber-pine-01");
    const status = await ownStatus.json();
    assert.ok(status.offers.some((item) => item.offer_version === "offer-C-v2" && item.current));
    const audit = await request(base, `/audit/offers/${caseId}`, "auditor-limit-002");
    const evidence = await audit.json();
    assert.equal(evidence.submissions.find((item) => item.action_id === "submit-C-timeout-01").status, "retryable-failure");
    assert.equal(evidence.submissions.find((item) => item.action_id === "submit-C-timeout-01").accepted, false);
    assert.equal(evidence.submissions.find((item) => item.action_id === "submit-C-timeout-01").reason,
      "secondary-confirmation-not-within-timeout");
  });
});
