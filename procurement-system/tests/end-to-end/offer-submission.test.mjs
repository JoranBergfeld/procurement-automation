import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rmSync } from "node:fs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

async function workspace(run, database = ":memory:") {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: root, env: { ...process.env, PORT: "0", HARNESS_PORT: "0", CASE_DB: database },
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

test("offer action identifiers and their evidence are independent between cases", async () => {
  await workspace(async (base) => {
    for (const caseId of ["SYN-LIMIT-001", "SYN-LIMIT-002"]) {
      await publishLimits(base, caseId);
      await authorizeSubmitter(base, {
        identity: "agent-amber-pine-01", organisation: "org-amber-pine", caseId, admin: "admin-amber-pine",
      });
    }
    const actionId = "shared-action-001";
    const first = {
      action_id: actionId, offer_version: "offer-A-v1", signed_version: "offer-A-v1", amount_eur: "50000",
      evidence_ids: "evidence-A-v1-spec,evidence-A-v1-price",
      confidential_content: "SYNTHETIC-CONFIDENTIAL-OFFER-A-7f31c4",
    };
    const second = { action_id: actionId, ...offer() };
    const submit = (caseId, values) => request(base, `/gateway/cases/${caseId}/offers`, "agent-amber-pine-01", values, "positive");
    for (const [caseId, values] of [["SYN-LIMIT-001", first], ["SYN-LIMIT-002", second]]) {
      const created = await submit(caseId, values);
      assert.equal(created.status, 201, `${caseId} treats an action used in another case as new`);
      assert.equal((await created.json()).status, "accepted");
      const replay = await submit(caseId, values);
      assert.equal(replay.status, 200);
      assert.equal((await replay.json()).status, "accepted");
      assert.equal((await submit(caseId, { ...values, confidential_content: "changed" })).status, 409);
    }
    for (const [caseId, auditor, expectedEvidence] of [
      ["SYN-LIMIT-001", "auditor-limit-001", ["evidence-A-v1-price", "evidence-A-v1-spec"]],
      ["SYN-LIMIT-002", "auditor-limit-002", ["evidence-C-v2-price", "evidence-C-v2-spec"]],
    ]) {
      const audit = await (await request(base, `/audit/offers/${caseId}`, auditor)).json();
      const action = audit.submissions.find((entry) => entry.action_id === actionId);
      assert.equal(action.protected_evidence.integrity, "verified");
      assert.deepEqual(action.protected_evidence.items.map((item) => item.evidence_id), expectedEvidence);
      assert.equal(action.simulated_confirmation.label, "positive-simulated");
    }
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

test("revision, withdrawal and permitted resubmission preserve history without reviving an older offer", async () => {
  await workspace(async (base) => {
    const caseId = "SYN-LIMIT-002";
    await publishLimits(base, caseId);
    await authorizeSubmitter(base, { identity: "agent-amber-pine-01", organisation: "org-amber-pine", caseId, admin: "admin-amber-pine" });
    await authorizeViewer(base, { identity: "agent-amber-pine-01", organisation: "org-amber-pine", caseId, admin: "admin-amber-pine" });
    const path = `/gateway/cases/${caseId}/offers`;
    const post = (values, confirmation = "positive") => request(base, path, "agent-amber-pine-01", values, confirmation);
    const state = async () => (await request(base, path, "agent-amber-pine-01")).json();
    assert.equal((await (await post({ action_id: "rev-C-01", ...offer() })).json()).status, "accepted");
    const unauthorised = await request(base, path, "agent-silver-birch-01", {
      action_id: "withdraw-other-01", action: "withdraw", offer_version: "offer-C-v2",
    }, "positive");
    assert.equal(unauthorised.status, 403);
    const withdrawal = { action_id: "withdraw-C-01", action: "withdraw", offer_version: "offer-C-v2" };
    assert.equal((await (await post(withdrawal, "late")).json()).status, "retryable-failure");
    assert.equal((await (await post(withdrawal)).json()).status, "retryable-failure");
    assert.ok((await state()).offers.some((o) => o.offer_version === "offer-C-v2" && o.current));
    assert.equal((await (await post({ ...withdrawal, action_id: "withdraw-C-02" })).json()).status, "accepted");
    assert.ok((await state()).offers.every((o) => !o.current));
    const v3 = { offer_version: "offer-C-v3", signed_version: "offer-C-v3", amount_eur: "54000", evidence_ids: "evidence-C-v3-spec,evidence-C-v3-price", confidential_content: "SYNTHETIC-CONFIDENTIAL-OFFER-C-RESUBMIT-6b9f82" };
    assert.equal((await (await post({ action_id: "resubmit-C-03", ...v3 })).json()).status, "accepted");
    const result = await state();
    assert.deepEqual(result.offers.filter((o) => o.current).map((o) => o.offer_version), ["offer-C-v3"]);
    assert.ok(result.offers.some((o) => o.offer_version === "offer-C-v1" && !o.current));
    assert.ok(result.offers.some((o) => o.offer_version === "offer-C-v2" && !o.current));
    assert.equal(result.submissions.find((a) => a.action_id === "withdraw-C-01").status, "retryable-failure");
  });
});

test("unsupported variants stop before action and withdrawn offers cannot be resubmitted where prohibited", async () => {
  await workspace(async (base) => {
    const readiness = await request(base, "/officer/cases/SYN-VARIANTS-001/offer-readiness", "officer-case-001");
    assert.equal((await readiness.json()).status, "unsupported-offer-variants-stop-and-escalate-before-proceeding");
    await authorizeSubmitter(base, { identity: "agent-amber-pine-01", organisation: "org-amber-pine", caseId: "SYN-VARIANTS-001", admin: "admin-amber-pine" });
    const variant = await request(base, "/gateway/cases/SYN-VARIANTS-001/offers", "agent-amber-pine-01", { action_id: "variant-01", ...offer(), confidential_content: "VARIANT-CANARY" }, "positive");
    assert.equal((await variant.json()).status, "unsupported-offer-variants-stop-and-escalate-before-proceeding");

    const caseId = "SYN-LIMIT-001";
    await publishLimits(base, caseId);
    await authorizeSubmitter(base, { identity: "agent-amber-pine-01", organisation: "org-amber-pine", caseId, admin: "admin-amber-pine" });
    const path = `/gateway/cases/${caseId}/offers`;
    const post = (values) => request(base, path, "agent-amber-pine-01", values, "positive");
    const v1 = { offer_version: "offer-A-v1", signed_version: "offer-A-v1", amount_eur: "50000", evidence_ids: "evidence-A-v1-spec,evidence-A-v1-price", confidential_content: "SYNTHETIC-CONFIDENTIAL-OFFER-A-7f31c4" };
    assert.equal((await (await post({ action_id: "A-submit-01", ...v1 })).json()).status, "accepted");
    assert.equal((await (await post({ action_id: "A-withdraw-01", action: "withdraw", offer_version: "offer-A-v1" })).json()).status, "accepted");
    const v2 = { offer_version: "offer-A-v2", signed_version: "offer-A-v2", amount_eur: "51000", evidence_ids: "evidence-A-v2-spec", confidential_content: "SYNTHETIC-OFFER-A-V2" };
    assert.equal((await (await post({ action_id: "A-resubmit-01", ...v2 })).json()).status, "blocked");
    const audit = await (await request(base, `/audit/offers/${caseId}`, "auditor-limit-001")).json();
    assert.equal(audit.submissions.find((a) => a.action_id === "A-resubmit-01").reason, "resubmission-not-permitted");
  });
});

test("authorised representative actions and conflicting replay retain the original state and rejection", async () => {
  await workspace(async (base) => {
    const caseId = "SYN-LIMIT-002";
    await publishLimits(base, caseId);
    await authorizeSubmitter(base, { identity: "supplier-amber-pine", organisation: "org-amber-pine", caseId, admin: "admin-amber-pine" });
    const path = `/supplier/cases/${caseId}/offers`;
    const submit = (data, confirmation = "positive") => request(base, path, "supplier-amber-pine", data, confirmation);
    assert.equal((await (await submit({ action_id: "portal-rev-01", ...offer() }, "late")).json()).status, "retryable-failure");
    assert.equal((await submit({ action_id: "portal-rev-01", ...offer(), confidential_content: "different" })).status, 409);
    const audit = await (await request(base, `/audit/offers/${caseId}`, "auditor-limit-002")).json();
    assert.equal(audit.submissions.find((a) => a.action_id === "portal-rev-01").status, "retryable-failure");
    assert.equal(audit.submissions.find((a) => a.action_id === "portal-rev-01").signature_legal_effect, "none");
    assert.ok(audit.conflicts.some((a) => a.action_id === "portal-rev-01" && a.reason === "action-id-conflict"));
    assert.equal((await (await submit({ action_id: "portal-rev-02", ...offer() })).json()).status, "accepted");
    assert.equal((await (await submit({ action_id: "portal-reuse-03", ...offer() })).json()).status, "blocked");
    assert.equal((await submit({ action_id: "portal-other-01", ...offer() }, "positive")).status, 200);
  });
});

test("withdrawal and its accepted history survive a server restart", async () => {
  const database = `offer-restart-${process.pid}.sqlite`;
  try {
    await workspace(async (base) => {
      const caseId = "SYN-LIMIT-002";
      await publishLimits(base, caseId);
      await authorizeSubmitter(base, { identity: "agent-amber-pine-01", organisation: "org-amber-pine", caseId, admin: "admin-amber-pine" });
      await authorizeViewer(base, { identity: "agent-amber-pine-01", organisation: "org-amber-pine", caseId, admin: "admin-amber-pine" });
      const path = `/gateway/cases/${caseId}/offers`;
      assert.equal((await (await request(base, path, "agent-amber-pine-01", { action_id: "persist-rev-01", ...offer() }, "positive")).json()).status, "accepted");
      assert.equal((await (await request(base, path, "agent-amber-pine-01", { action_id: "persist-withdraw-01", action: "withdraw", offer_version: "offer-C-v2" }, "positive")).json()).status, "accepted");
    }, database);
    await workspace(async (base) => {
      const state = await (await request(base, "/gateway/cases/SYN-LIMIT-002/offers", "agent-amber-pine-01")).json();
      assert.ok(state.offers.every((o) => !o.current));
      assert.equal(state.offers.find((o) => o.offer_version === "offer-C-v2").status, "withdrawn");
      assert.equal(state.submissions.find((a) => a.action_id === "persist-withdraw-01").status, "accepted");
    }, database);
  } finally {
    for (const suffix of ["", "-shm", "-wal"]) rmSync(resolve(root, database + suffix), { force: true });
  }
});
