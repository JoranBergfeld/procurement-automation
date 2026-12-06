import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

test("bilingual officer and supplier journeys preserve exact versions and authority", async () => {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: root, env: { ...process.env, PORT: "0", CASE_DB: ":memory:", WORKSPACE_PROFILE: "test" }, stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    const base = `http://127.0.0.1:${JSON.parse(chunk.toString()).port}`;
    async function login(identity) {
      const response = await fetch(`${base}/login?identity=${identity}`, { redirect: "manual" });
      const cookie = response.headers.get("set-cookie");
      assert.ok(cookie, `Login for ${identity} returned ${response.status} without a session cookie`);
      return cookie.split(";")[0];
    }
    async function request(path, cookie, data, locale = "et") {
      return fetch(base + path, {
        method: data ? "POST" : "GET",
        headers: { cookie: `${cookie}; workspace_locale=${locale}`, ...(data ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
        body: data ? new URLSearchParams(data) : undefined, redirect: "manual",
      });
    }
    const officer = await login("officer-case-001");
    const landing = await (await fetch(`${base}/workspace`)).text();
    assert.match(landing, /<html lang="et"/);
    // Each language has its own control, named in that language, so choosing one is a single action.
    assert.match(landing, /<button name="language" value="et" lang="et" aria-current="true">Eesti<\/button>/);
    assert.match(landing, /<button name="language" value="en" lang="en">English<\/button>/);
    assert.doesNotMatch(landing, /<select/);
    const english = await fetch(`${base}/workspace`, { headers: { cookie: "workspace_locale=en" } });
    assert.match(await english.text(), /<button name="language" value="en" lang="en" aria-current="true">English<\/button>/);
    // A visitor who has not entered yet is offered no role navigation, and a refused page always leads back to the start.
    assert.doesNotMatch(landing, /href="\/workspace\/(officer|supplier)"/);
    for (const role of ["officer", "supplier"]) {
      const refusedVisitor = await fetch(`${base}/workspace/${role}`);
      assert.equal(refusedVisitor.status, 403);
      const refusedPage = await refusedVisitor.text();
      assert.match(refusedPage, /<main[^>]*>.*<a href="\/workspace">Vali fiktiivne kasutaja<\/a>/s);
      assert.doesNotMatch(refusedPage, /href="\/workspace\/(officer|supplier)"/);
    }
    assert.equal((await postLanguage("xx", "/workspace")).status, 400);
    assert.equal((await postLanguage("en", "//outside.example")).status, 400);
    async function postLanguage(language, back) {
      return fetch(`${base}/workspace/language`, { method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ language, return: back }), redirect: "manual" });
    }
    for (const [locale, number] of [["et", "001"], ["en", "002"]]) {
      const reference = `CASE-${number}-SYNTHETIC`;
      await request("/cases", officer, { reference, need: "Synthetic need", quantity: "10" });
      const path = `/workspace/officer/${reference}`;
      const draft = await (await request(path, officer, undefined, locale)).text();
      // Someone who entered in the wrong role can always get back to the start with the keyboard.
      assert.match(draft, /<nav[^>]*>.*<a href="\/workspace">/s);
      assert.match(draft, new RegExp(`<html lang="${locale}"`));
      assert.match(draft, locale === "et" ? /Paranda kogust/ : /Correct quantity/);
      // After a successful action the page puts keyboard focus on its outcome; an ordinary visit leaves focus alone.
      // The address does not change; a one-time marker travels with the redirect and is used up by the next page.
      const saved = await request(`/cases/${reference}/edit`, officer, { version: `CASE-${number}-REQ-V1`, quantity: "12", workspace: "1" }, locale);
      assert.equal(saved.headers.get("location"), path);
      assert.match(saved.headers.get("set-cookie"), /^workspace_outcome=saved;/);
      const afterSaving = await request(path, `${officer}; workspace_outcome=saved`, undefined, locale);
      assert.match(afterSaving.headers.get("set-cookie"), /^workspace_outcome=; .*Max-Age=0/);
      assert.match(await afterSaving.text(), /<p role="status" tabindex="-1" autofocus>/);
      assert.doesNotMatch(await (await request(path, officer, undefined, locale)).text(), /autofocus/);
      const stale = await request(`/cases/${reference}/approve`, officer, { version: `CASE-${number}-REQ-V1`, workspace: "1" }, locale);
      assert.equal(stale.status, 409);
      // Changing language on a refusal page must lead back to a page that exists.
      const stalePage = await stale.text();
      assert.match(stalePage, new RegExp(`name="return" value="${path}"`));
      // The way on from a refusal says where it leads: to the version that is current now.
      assert.match(stalePage, new RegExp(`<a href="${path}">${locale === "et" ? "Ava kehtiv versioon" : "Open the current version"}</a>`));
      // A refusal gives the one reason that applies, not every reason there could be.
      assert.match(stalePage, locale === "et" ? /<h1>Nõudeid on vahepeal muudetud\. Sinu toimingut ei tehtud\.<\/h1>/
        : /<h1>The requirements were changed in the meantime\. Your action was not carried out\.<\/h1>/);
      const approvedNow = await request(`/cases/${reference}/approve`, officer, { version: `CASE-${number}-REQ-V2`, workspace: "1" }, locale);
      assert.deepEqual([approvedNow.status, approvedNow.headers.get("location")], [303, path]);
      assert.match(approvedNow.headers.get("set-cookie"), /^workspace_outcome=approved;/);
      const again = await request(`/cases/${reference}/approve`, officer, { version: `CASE-${number}-REQ-V2`, workspace: "1" }, locale);
      assert.equal(again.status, 409);
      assert.match(await again.text(), locale === "et" ? /<h1>See versioon on juba kinnitatud\.<\/h1>/ : /<h1>This version is already approved\.<\/h1>/);
      assert.match(await (await request(path, officer, undefined, locale)).text(), locale === "et" ? /Kinnitatud/ : /Approved/);
      const audit = await (await request(`/audit/cases/${reference}`, await login(`auditor-case-${number}`))).json();
      assert.equal(audit.requirements.approval.version_id, `CASE-${number}-REQ-V2`);
    }
    // Every case the officer's list offers can be opened.
    const listed = [...(await (await request("/workspace/officer", officer)).text()).matchAll(/href="(\/workspace\/officer\/[^"]+)"/g)].map((m) => m[1]);
    assert.ok(listed.includes("/workspace/officer/CASE-001-SYNTHETIC"));
    for (const link of new Set(listed)) assert.equal((await request(link, officer)).status, 200, link);
    const admin = await login("admin-amber-pine");
    const supplier = await login("supplier-amber-pine");
    for (const [locale, number, version] of [["et", "001", "offer-A-v1"], ["en", "002", "offer-C-v2"]]) {
      const caseId = `SYN-LIMIT-${number}`;
      for (const action of ["view-case", "submit-offer"]) {
        assert.equal((await request("/access/grants", admin, { subject: "supplier-amber-pine", organisation: "org-amber-pine", case: caseId, action })).status, 303);
      }
      const path = `/workspace/supplier/${caseId}/${version}`;
      const html = await (await request(path, supplier, undefined, locale)).text();
      assert.match(html, /<nav[^>]*>.*<a href="\/workspace">/s);
      assert.match(html, locale === "et" ? /Õiguslikult kehtetu/ : /Legally invalid/);
      assert.match(html, new RegExp(version));
      const refused = await request(`${path}/sign`, supplier, { version: "wrong-version" }, locale);
      assert.equal(refused.status, 409);
      assert.match(await refused.text(), new RegExp(`name="return" value="${path}"`));
      const content_hash = /name="content_hash" value="([a-f0-9]+)"/.exec(html)[1];
      assert.equal((await request(`${path}/sign`, supplier, { version, content_hash: "stale" }, locale)).status, 409);
      assert.doesNotMatch(await (await request(path, supplier, undefined, locale)).text(), /Allkirjastamine simuleeritud|Signing simulated/);
      const signedNow = await request(`${path}/sign`, supplier, { version, content_hash }, locale);
      assert.deepEqual([signedNow.status, signedNow.headers.get("location")], [303, path]);
      assert.match(signedNow.headers.get("set-cookie"), /^workspace_outcome=signed;/);
      assert.match(await (await request(path, `${supplier}; workspace_outcome=signed`, undefined, locale)).text(), /<p role="status" tabindex="-1" autofocus>/);
      assert.match(await (await request(path, supplier, undefined, locale)).text(), locale === "et" ? /Allkirjastamine simuleeritud/ : /Signing simulated/);
      const audit = await (await request(`/audit/workspace-signatures/${caseId}`, await login(`auditor-limit-${number}`))).json();
      assert.equal(audit.signatures[0].offer_version, version);
      assert.equal(audit.signatures[0].actor, "supplier-amber-pine");
      assert.equal(audit.signatures[0].mode, "simulated");
    }
    assert.equal((await request("/workspace/supplier/SYN-LIMIT-001/offer-A-v1", await login("supplier-silver-birch"))).status, 403);
    assert.equal((await request("/audit/workspace-signatures/SYN-LIMIT-001", supplier)).status, 403);
    await request("/access/revoke", admin, { subject: "supplier-amber-pine", organisation: "org-amber-pine", case: "SYN-LIMIT-001", action: "submit-offer" });
    assert.equal((await request("/workspace/supplier/SYN-LIMIT-001/offer-A-v2/sign", supplier, { version: "offer-A-v2", content_hash: "stale" })).status, 403);
  } finally {
    server.kill();
    await once(server, "exit");
  }
});
