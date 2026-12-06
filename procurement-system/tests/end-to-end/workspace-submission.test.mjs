import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const decode = (value) => value.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

async function portal(env = {}) {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: root, env: { ...process.env, PORT: "0", CASE_DB: ":memory:", ...env }, stdio: ["ignore", "pipe", "inherit"],
  });
  const [chunk] = await once(server.stdout, "data");
  const base = `http://127.0.0.1:${JSON.parse(chunk.toString()).port}`;
  async function login(identity) {
    return (await fetch(`${base}/login?identity=${identity}`, { redirect: "manual" })).headers.get("set-cookie").split(";")[0];
  }
  async function request(path, cookie, data, locale = "et") {
    return fetch(base + path, {
      method: data ? "POST" : "GET",
      headers: { cookie: `${cookie}; workspace_locale=${locale}`, ...(data ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
      body: data, redirect: "manual",
    });
  }
  async function page(path, cookie, locale = "et") {
    const response = await request(path, cookie, undefined, locale);
    assert.equal(response.status, 200, `GET ${path}`);
    return response.text();
  }
  // Presses a visible button the way a browser would: hidden fields and checked boxes of its own form only.
  async function press(html, label, cookie, locale = "et", edit = (values) => values) {
    const form = [...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)]
      .find(([, , body]) => new RegExp(`<button[^>]*>${label}</button>`).test(body));
    assert.ok(form, `No visible button ${label}`);
    const action = decode(/action="([^"]*)"/.exec(form[1])[1]);
    const values = new URLSearchParams();
    for (const [input] of form[2].matchAll(/<input\b[^>]*>/g)) {
      const name = /name="([^"]*)"/.exec(input)?.[1], value = decode(/value="([^"]*)"/.exec(input)?.[1] ?? "");
      if (name && (/type="hidden"/.test(input) || (/type="checkbox"/.test(input) && /\bchecked\b/.test(input)))) values.append(name, value);
    }
    const response = await request(action, cookie, edit(values), locale);
    const location = response.headers.get("location");
    return { status: response.status, location, html: location ? await page(location, cookie, locale) : await response.text() };
  }
  async function stop() {
    server.kill();
    await once(server, "exit");
  }
  return { login, request, page, press, stop };
}

async function prepare(p, caseId = "SYN-LIMIT-001") {
  const officer = await p.login("officer-case-001");
  assert.equal((await p.request(`/limits/${caseId}/publish`, officer, new URLSearchParams({
    policy_version: "policy-limits-v3", maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000",
  }))).status, 201);
  const admin = await p.login("admin-amber-pine");
  for (const action of ["view-case", "submit-offer"]) {
    assert.equal((await p.request("/access/grants", admin, new URLSearchParams({
      subject: "supplier-amber-pine", organisation: "org-amber-pine", case: caseId, action,
    }))).status, 303);
  }
  return { supplier: await p.login("supplier-amber-pine"), admin };
}

async function audit(p, caseId = "SYN-LIMIT-001") {
  return (await p.request(`/audit/offers/${caseId}`, await p.login(`auditor-limit-${caseId.slice(-3)}`))).json();
}

test("a supplier signs then submits the exact displayed version from the visible portal", async () => {
  const p = await portal();
  try {
    const { supplier } = await prepare(p);
    const path = "/workspace/supplier/SYN-LIMIT-001/offer-A-match-v1";
    let html = await p.page(path, supplier, "en");
    assert.doesNotMatch(html, /<button>Submit offer<\/button>/, "submission requires the simulated signature first");
    html = (await p.press(html, "Simulate signing this version", supplier, "en")).html;
    assert.match(html, /Signing simulated/);
    assert.match(html, /not proof of actual regional durability/);
    const result = await p.press(html, "Submit offer", supplier, "en");
    assert.equal(result.status, 303);
    assert.match(result.html, /role="status"[^>]*>[^<]*Accepted/);
    assert.doesNotMatch(result.html, /<button>Submit offer<\/button>/);
    const record = await audit(p);
    const accepted = record.submissions.filter((s) => s.offer_version === "offer-A-match-v1" && s.status === "accepted");
    assert.equal(accepted.length, 1);
    assert.equal(accepted[0].actor_id, "supplier-amber-pine");
    assert.equal(accepted[0].secondary_confirmation, "positive-simulated");
    assert.equal(accepted[0].protected_evidence.integrity, "verified");
    assert.deepEqual(accepted[0].protected_evidence.items.map((i) => i.evidence_id), ["evidence-A-match-price", "evidence-A-match-spec"]);
    assert.ok(record.offers.some((o) => o.offer_version === "offer-A-match-v1" && o.status === "accepted" && o.current));
    const estonian = await p.page(path, supplier, "et");
    assert.match(estonian, /Vastu võetud/);
    assert.match(estonian, /ei tõenda tegelikku piirkondlikku püsivust/);
  } finally {
    await p.stop();
  }
});

test("the supplier portal records an organisation declaration and reconfirms it for the submitted offer", async () => {
  const p = await portal();
  try {
    const { supplier } = await prepare(p);
    const profile = await p.page("/workspace/supplier", supplier, "en");
    assert.match(profile, /Organisation SME status/);
    assert.match(profile, /self-declared.*not a register determination/i);
    const declared = await p.press(profile, "Save SME declaration", supplier, "en", (values) => {
      values.set("status", "yes"); return values;
    });
    assert.equal(declared.status, 303);
    assert.equal((await (await p.request("/supplier/organisation/sme", supplier)).json()).status, "yes");

    const path = "/workspace/supplier/SYN-LIMIT-001/offer-A-match-v1";
    const signed = (await p.press(await p.page(path, supplier, "en"), "Simulate signing this version", supplier, "en")).html;
    assert.match(signed, /Reconfirm SME status for this offer/);
    assert.match(signed, /name="sme_status" required/);
    const submitted = await p.press(signed, "Submit offer", supplier, "en", (values) => {
      values.set("sme_status", "unknown"); return values;
    });
    assert.equal(submitted.status, 303);
    assert.match(submitted.html, /Accepted/);
    assert.match(submitted.html, /Supplier effort self-report/);
    const actionId = new URL(submitted.location, "http://example.test").searchParams.get("action");
    const evidence = await (await p.request(`/supplier/cases/SYN-LIMIT-001/sme?action_id=${actionId}`, supplier)).json();
    assert.deepEqual([evidence.status, evidence.actionId, evidence.provenance.method], ["unknown", actionId, "response-reconfirmation"]);
    assert.equal((await (await p.request("/supplier/organisation/sme", supplier)).json()).status, "yes");

    const changedReplay = await p.press(signed, "Submit offer", supplier, "en", (values) => {
      values.set("sme_status", "yes"); return values;
    });
    assert.equal(changedReplay.status, 409);
    assert.equal((await (await p.request(`/supplier/cases/SYN-LIMIT-001/sme?action_id=${actionId}`, supplier)).json()).status, "unknown");
  } finally {
    await p.stop();
  }
});

test("mismatched, unevidenced, stale or unauthorised portal submissions never replace the accepted offer", async () => {
  const p = await portal();
  try {
    const { supplier, admin } = await prepare(p);
    const matched = "/workspace/supplier/SYN-LIMIT-001/offer-A-match-v1";
    const signedMatch = (await p.press(await p.page(matched, supplier), "Simuleeri selle versiooni allkirjastamist", supplier)).html;
    const acceptedForm = signedMatch;
    assert.match((await p.press(acceptedForm, "Esita pakkumus", supplier)).html, /Vastu võetud/);
    const replay = await p.press(acceptedForm, "Esita pakkumus", supplier);
    assert.equal(replay.status, 303, "replaying the same action returns its recorded outcome");

    const other = "/workspace/supplier/SYN-LIMIT-001/offer-A-v1";
    const signed = (await p.press(await p.page(other, supplier), "Simuleeri selle versiooni allkirjastamist", supplier)).html;
    const mismatch = await p.press(signed, "Esita pakkumus", supplier, "et", (v) => { v.set("version", "offer-A-v2"); return v; });
    assert.match(mismatch.html, /role="status"[^>]*>[^<]*Tagasi lükatud \(signed-version-mismatch\)/);
    const unevidenced = await p.press(await p.page(other, supplier), "Esita pakkumus", supplier, "et", (v) => { v.delete("evidence_id"); return v; });
    assert.match(unevidenced.html, /Tagasi lükatud \(required-evidence-missing-or-inaccessible\)/);
    const stale = await p.press(await p.page(other, supplier), "Esita pakkumus", supplier, "et", (v) => { v.set("content_hash", "0".repeat(64)); return v; });
    assert.equal(stale.status, 409);
    assert.equal((await p.request("/access/revoke", admin, new URLSearchParams({
      subject: "supplier-amber-pine", organisation: "org-amber-pine", case: "SYN-LIMIT-001", action: "submit-offer",
    }))).status, 303);
    const revoked = await p.press(signed, "Esita pakkumus", supplier);
    assert.equal(revoked.status, 403);
    assert.doesNotMatch(await p.page(other, supplier), /<button>Esita pakkumus<\/button>/);

    const record = await audit(p);
    const mine = record.submissions.filter((s) => s.supplier_organisation === "org-amber-pine");
    assert.deepEqual(mine.map((s) => [s.offer_version, s.status]), [
      ["offer-A-match-v1", "accepted"], ["offer-A-v1", "blocked"], ["offer-A-v1", "blocked"],
    ]);
    assert.deepEqual(record.offers.filter((o) => o.supplier_organisation === "org-amber-pine" && o.current).map((o) => o.offer_version), ["offer-A-match-v1"]);
  } finally {
    await p.stop();
  }
});

test("an authorised representative cannot submit on the strength of another actor's simulated signature", async () => {
  const dir = mkdtempSync(join(tmpdir(), "workspace-submission-"));
  const database = join(dir, "cases.sqlite");
  const p = await portal({ CASE_DB: database });
  try {
    const { supplier } = await prepare(p);
    const path = "/workspace/supplier/SYN-LIMIT-001/offer-A-match-v1";
    let html = await p.page(path, supplier, "en");
    const contentHash = /name="content_hash" value="([0-9a-f]{64})"/.exec(html)[1];
    const store = new DatabaseSync(database);
    try {
      store.prepare("INSERT INTO workspace_signatures VALUES (?, ?, ?, ?, ?, 'simulated', ?)")
        .run("SYN-LIMIT-001", "org-amber-pine", "offer-A-match-v1", contentHash, "supplier-amber-pine-colleague", new Date().toISOString());
    } finally {
      store.close();
    }
    html = await p.page(path, supplier, "en");
    assert.doesNotMatch(html, /Signing simulated/, "another actor's signature is not this actor's");
    assert.doesNotMatch(html, /<button>Submit offer<\/button>/);
    const forged = await p.request(`${path}/submit`, supplier, new URLSearchParams({
      action_id: "portal-forged", version: "offer-A-match-v1", content_hash: contentHash,
      evidence_id: "evidence-A-match-price",
    }), "en");
    assert.equal(forged.status, 409);
    assert.match(await forged.text(), /Only this exact version with its simulated signature can be submitted/);
    assert.deepEqual((await audit(p)).submissions, [], "no attempt is recorded for a borrowed signature");

    html = (await p.press(html, "Simulate signing this version", supplier, "en")).html;
    assert.match((await p.press(html, "Submit offer", supplier, "en")).html, /role="status"[^>]*>[^<]*Accepted/);
    const record = await audit(p);
    assert.deepEqual(record.submissions.map((s) => [s.actor_id, s.status]), [["supplier-amber-pine", "accepted"]]);
  } finally {
    await p.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a simulated late secondary confirmation fails honestly and only a new action can later be accepted", async () => {
  const dir = mkdtempSync(join(tmpdir(), "workspace-submission-"));
  const database = join(dir, "cases.sqlite");
  try {
    let p = await portal({ CASE_DB: database, SYNTHETIC_SECONDARY_CONFIRMATION: "late" });
    const path = "/workspace/supplier/SYN-LIMIT-001/offer-A-match-v1";
    let failedForm;
    try {
      const { supplier } = await prepare(p);
      failedForm = (await p.press(await p.page(path, supplier, "en"), "Simulate signing this version", supplier, "en")).html;
      const failed = await p.press(failedForm, "Submit offer", supplier, "en");
      assert.match(failed.html, /role="status"[^>]*>[^<]*Failed: secondary confirmation did not arrive within the timeout/);
      assert.match(failed.html, /<button>Submit offer<\/button>/, "retry is offered as a new action");
      const replay = await p.press(failedForm, "Submit offer", supplier, "en");
      assert.match(replay.html, /role="status"[^>]*>[^<]*Failed:/);
      const record = await audit(p);
      assert.deepEqual(record.submissions.map((s) => [s.status, s.secondary_confirmation, s.accepted]),
        [["retryable-failure", "late-positive-simulated", false]]);
      assert.ok(!record.offers.some((o) => o.offer_version === "offer-A-match-v1" && o.current));
    } finally {
      await p.stop();
    }
    p = await portal({ CASE_DB: database, SYNTHETIC_SECONDARY_CONFIRMATION: "positive" });
    try {
      const supplier = await p.login("supplier-amber-pine");
      const replay = await p.press(failedForm, "Submit offer", supplier, "en");
      assert.match(replay.html, /role="status"[^>]*>[^<]*Failed:/, "the timed-out action stays a failure");
      const retried = await p.press(replay.html, "Submit offer", supplier, "en");
      assert.match(retried.html, /role="status"[^>]*>[^<]*Accepted/);
      const record = await audit(p);
      assert.deepEqual(record.submissions.map((s) => s.status), ["retryable-failure", "accepted"]);
      assert.notEqual(record.submissions[0].action_id, record.submissions[1].action_id);
    } finally {
      await p.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
