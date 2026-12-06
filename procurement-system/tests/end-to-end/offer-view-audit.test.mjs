import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

test("a supplier's offer views appear in its organisation's scoped access export, without offer content", async () => {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: root, env: { ...process.env, PORT: "0", CASE_DB: ":memory:" }, stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    const base = `http://127.0.0.1:${JSON.parse(chunk.toString()).port}`;
    const login = async (identity) => (await fetch(`${base}/login?identity=${identity}`, { redirect: "manual" })).headers.get("set-cookie").split(";")[0];
    const get = (path, cookie) => fetch(base + path, { headers: { cookie }, redirect: "manual" });
    const admin = await login("admin-silver-birch"), supplier = await login("supplier-silver-birch");
    const grant = await fetch(`${base}/access/grants`, { method: "POST", redirect: "manual",
      headers: { cookie: admin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ subject: "supplier-silver-birch", organisation: "org-silver-birch", case: "SYN-REVIEW-001", action: "view-case" }) });
    assert.equal(grant.status, 303);

    const before = Date.now();
    const view = await get("/supplier/cases/SYN-REVIEW-001/offers", supplier);
    assert.equal(view.status, 200);
    const offers = (await view.json()).offers;
    assert.ok(offers.length > 0);
    assert.equal((await get("/supplier/cases/SYN-LIMIT-001/offers", supplier)).status, 403);

    const exported = await (await get("/access/audit", admin)).text();
    const views = JSON.parse(exported).events.filter((event) => event.action === "view-offers");
    assert.deepEqual(views.map((event) => [event.actor, event.organisation, event.case_id, event.event, event.result, event.reason]), [
      // The record names whose offers were returned, which is where a broken tenant check would show.
      ["supplier-silver-birch", "org-silver-birch", "SYN-REVIEW-001", "offer-view", "allowed", "offers-of:org-silver-birch"],
      ["supplier-silver-birch", "org-silver-birch", "SYN-LIMIT-001", "offer-view", "denied", "no-current-assignment"],
    ]);
    for (const event of views) assert.ok(Date.parse(event.created_at) >= before - 1000 && Date.parse(event.created_at) <= Date.now() + 1000);
    // Who looked, where and with what outcome; never what the offer says or what it costs.
    for (const offer of offers) {
      assert.ok(!exported.includes(String(offer.content)));
      assert.equal("supplier_org" in offer, false, "the supplier's own view is unchanged");
    }
    // The export stays scoped: another organisation's administrator sees none of these views.
    const other = JSON.parse(await (await get("/access/audit", await login("admin-amber-pine"))).text());
    assert.deepEqual(other.events.filter((event) => event.actor === "supplier-silver-birch"), []);
  } finally {
    server.kill();
    await once(server, "exit");
  }
});
