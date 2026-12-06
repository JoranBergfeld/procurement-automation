import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findBrowser, openBrowser, startPortal } from "../browser/harness.mjs";
import { effortPrompt, effortSubmissionScript } from "../../src/officer-workspace/effort.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const executable = findBrowser();
const required = process.env.REQUIRE_BROWSER === "1";

test("the effort prompt is submitted in the page and shows the saved status", {
  skip: !executable && !required ? "No Chromium-based browser found; set CHROME_PATH" : false, timeout: 120000,
}, async () => {
  const portal = await startPortal(root);
  let browser;
  try {
    const cookie = await portal.login("officer-case-001");
    const reference = "EFFORT-BROWSER-SYNTHETIC";
    assert.ok((await portal.post("/cases", cookie, { reference, need: "Synthetic chairs", quantity: "3" })).status < 400);

    browser = await openBrowser(executable, root);
    await browser.cmd("Page.navigate", { url: `${portal.base}/login?identity=officer-case-001` });
    await browser.wait("location.pathname !== '/login' && document.readyState === 'complete'");
    const markup = effortPrompt(reference, "buyer", "case-close", {
      title: "Effort", question: "How many hours?", hours: "Hours", submit: "Save", saved: "Effort saved", failed: "Effort not saved",
    }) + effortSubmissionScript;
    await browser.evaluate(`document.open(); document.write(${JSON.stringify(`<!doctype html><body>${markup}</body>`)}); document.close(); location.pathname`);
    const before = await browser.evaluate("location.href");
    await browser.evaluate(`(() => { const form = document.querySelector("[data-effort-prompt] form");
      form.elements.hours.value = "1.25"; form.requestSubmit(); })()`);
    await browser.wait(`document.querySelector("[data-effort-status]")?.textContent === "Effort saved"`);
    assert.equal(await browser.evaluate("location.href"), before);
    assert.equal(await browser.evaluate(`document.querySelector("[data-effort-prompt] form").hidden`), true);

    const view = await (await fetch(`${portal.base}/measurement/effort?case=${reference}`, {
      headers: { cookie: "mock_session=assurance-owner" } })).json();
    assert.deepEqual(view.reports.map((r) => [r.subject, r.hours, r.kind, r.activity]), [["buyer", 1.25, "measured", "case-close"]]);
    assert.deepEqual(view.complete.map((c) => c.subject), ["buyer"]);
  } finally {
    await browser?.close();
    await portal.stop();
  }
});
