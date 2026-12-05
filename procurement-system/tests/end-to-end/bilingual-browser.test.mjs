import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findBrowser, openBrowser, startPortal } from "../browser/harness.mjs";
import { contractHash, judge } from "../seeded-defects/verify.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const executable = findBrowser();
const required = process.env.REQUIRE_BROWSER === "1";
const evidenceDir = process.env.BILINGUAL_EVIDENCE_DIR && resolve(process.env.BILINGUAL_EVIDENCE_DIR);
const axeSource = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const wcagTags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
// The CSS viewport and device scale factor that browser zoom gives a 1280 x 900 window.
const desktop = { width: 1280, height: 900, deviceScaleFactor: 1 };
const zooms = { "200%": { width: 640, height: 450, deviceScaleFactor: 2 }, "400%": { width: 320, height: 225, deviceScaleFactor: 4 } };
const controlRoles = ["button", "link", "textbox", "spinbutton", "combobox", "checkbox"];

// Visible wording an officer or supplier must meet, copied by hand from the agreed Estonian and English texts.
const labels = {
  et: {
    officerLogin: "Sisene hankijana", supplierLogin: "Sisene pakkujana (Amber Pine)", language: "Vali tööruumi keel", change: "Muuda keelt",
    quantity: "Paranda kogust", save: "Salvesta uus versioon", approve: "Kinnita see versioon", approved: "Kinnitatud",
    conflict: "Nõudeid on muudetud", back: "Tagasi töölauda", sign: "Simuleeri selle versiooni allkirjastamist",
    signed: "Allkirjastamine simuleeritud", invalid: "Õiguslikult kehtetu", submit: "Esita pakkumus", accepted: "Vastu võetud",
  },
  en: {
    officerLogin: "Enter as officer", supplierLogin: "Enter as supplier (Amber Pine)", language: "Choose workspace language", change: "Change language",
    quantity: "Correct quantity", save: "Save new version", approve: "Approve this version", approved: "Approved",
    conflict: "Requirements have changed", back: "Back to workspace", sign: "Simulate signing this version",
    signed: "Signing simulated", invalid: "Legally invalid", submit: "Submit offer", accepted: "Accepted",
  },
};
// Where keyboard focus sits once a confirmation page has loaded; recorded as an observation, not judged.
const focusLocation = `document.activeElement === document.body ? "start of page" : document.activeElement.tagName.toLowerCase()`;
const statusShows = (text) => `[...document.querySelectorAll("[role=status]")].some((e) => e.innerText.includes(${JSON.stringify(text)}))`;

test("keyboard-only officer and supplier journeys in Estonian and English with automated WCAG 2.1 A and AA checks",
  { skip: !executable && !required ? "No Chromium-based browser found; set CHROME_PATH" : false, timeout: 240000 }, async (t) => {
    assert.ok(executable, "REQUIRE_BROWSER=1 but no Chromium-based browser was found");
    if (evidenceDir) mkdirSync(evidenceDir, { recursive: true });
    const findings = [];
    const evidence = {
      statement: "Automated checks on synthetic journeys. They do not replace a specialist accessibility audit and do not establish WCAG 2.1 AA, EN 301 549 or legal compliance.",
      started_at: new Date().toISOString(), input: "keyboard only (Tab, Enter, ArrowDown, Ctrl+A and typed text)",
      axe: { version: null, tags: wcagTags }, viewport: desktop, zoom_emulation: zooms, journeys: [], findings, contracts: {},
    };
    const portal = await startPortal(root);
    let browser, context, shots = 0;
    try {
      const officer = await portal.login("officer-case-001"), admin = await portal.login("admin-amber-pine");
      for (const n of ["001", "002"]) {
        assert.equal((await portal.post("/cases", officer, { reference: `CASE-${n}-SYNTHETIC`, need: "Synthetic need", quantity: "10" })).status, 303);
        assert.equal((await portal.post(`/limits/SYN-LIMIT-${n}/publish`, officer, { policy_version: n === "001" ? "policy-limits-v3" : "policy-limits-v7",
          maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000" })).status, 201);
        for (const action of ["view-case", "submit-offer"]) {
          assert.equal((await portal.post("/access/grants", admin, { subject: "supplier-amber-pine", organisation: "org-amber-pine", case: `SYN-LIMIT-${n}`, action })).status, 303);
        }
      }
      const audit = async (path, identity) => {
        const response = await portal.get(path, await portal.login(identity));
        assert.equal(response.status, 200, `${identity} must be able to read ${path}`);
        return response.json();
      };

      browser = await openBrowser(executable, root);
      const { cmd, evaluate, wait, key } = browser;
      evidence.browser = browser.version;
      await cmd("Emulation.setDeviceMetricsOverride", { ...desktop, mobile: false });
      const finding = (category, detail) => findings.push({
        role: context.role, language: context.language, fixture: context.fixture, page: context.page, category, ...detail,
      });
      const press = async (name, modifiers) => {
        await key(name, modifiers);
        context.steps.push({ action: "key", key: modifiers === 2 ? `Control+${name}` : name, at: new Date().toISOString() });
      };
      const tabTo = async (selector, expectedName) => {
        for (let presses = 0; presses <= 40; presses++) {
          if (await evaluate(`document.activeElement.matches(${JSON.stringify(selector)})`)) {
            const outline = await evaluate("(() => { const s = getComputedStyle(document.activeElement); return s.outlineStyle + ' ' + s.outlineWidth; })()");
            if (outline.startsWith("none") || parseFloat(outline.split(" ")[1]) < 2) finding("focus-not-visible", { selector, outline });
            const focused = (await cmd("Accessibility.getFullAXTree")).nodes
              .find((n) => !n.ignored && n.properties?.some((p) => p.name === "focused" && p.value.value === true) && controlRoles.includes(n.role?.value));
            const name = focused?.name?.value ?? "";
            if (expectedName !== undefined && name !== expectedName) finding("accessible-name-mismatch", { selector, expected: expectedName, observed: name });
            context.steps.push({ action: "focus", selector, role: focused?.role?.value ?? null, name, tab_presses: presses, at: new Date().toISOString() });
            return;
          }
          await key("Tab");
        }
        finding("essential-control-unreachable", { selector });
        throw new Error(`Keyboard could not reach ${selector}`);
      };
      const inspect = async (page) => {
        context.page = page;
        const record = { page, path: await evaluate("location.pathname"), lang: await evaluate("document.documentElement.lang"), title: await evaluate("document.title") };
        if (record.lang !== context.language) finding("language", { expected: context.language, observed: record.lang });
        if (!record.title.trim()) finding("title-missing", {});
        await evaluate(`${axeSource}; true`);
        evidence.axe.version = await evaluate("axe.version");
        record.axe = JSON.parse(await evaluate(`axe.run(document, { runOnly: { type: "tag", values: ${JSON.stringify(wcagTags)} } }).then((r) => {
          const brief = (items) => items.map((i) => ({ id: i.id, impact: i.impact, help: i.help, targets: i.nodes.map((n) => n.target.join(" ")) }));
          return JSON.stringify({ violations: brief(r.violations), needs_review: brief(r.incomplete), rules_passed: r.passes.length });
        })`));
        for (const violation of record.axe.violations) finding("axe-violation", violation);
        const controls = (await cmd("Accessibility.getFullAXTree")).nodes.filter((n) => controlRoles.includes(n.role?.value) && !n.ignored);
        record.controls = controls.length;
        for (const node of controls.filter((n) => !n.name?.value)) finding("accessible-name-missing", { control_role: node.role.value });
        record.zoom = {};
        for (const [level, metrics] of Object.entries(zooms)) {
          await cmd("Emulation.setDeviceMetricsOverride", { ...metrics, mobile: false });
          record.zoom[level] = JSON.parse(await evaluate(`new Promise((done) => setTimeout(() => {
            const width = document.documentElement.clientWidth;
            done(JSON.stringify({ viewport_width: innerWidth, scroll_width: document.documentElement.scrollWidth,
              clipped_controls: [...document.querySelectorAll("a, button, input:not([type=hidden]), select")].filter((c) => {
                const r = c.getBoundingClientRect(); return r.width === 0 || r.left < 0 || r.right > width + 1;
              }).map((c) => c.outerHTML.slice(0, 100)) }));
          }, 50))`));
          if (record.zoom[level].scroll_width > record.zoom[level].viewport_width || record.zoom[level].clipped_controls.length) {
            finding(`zoom-${level}`, record.zoom[level]);
          }
        }
        await cmd("Emulation.setDeviceMetricsOverride", { ...desktop, mobile: false });
        if (evidenceDir) {
          record.screenshot = `${String(++shots).padStart(2, "0")}-${context.role}-${context.language}-${page}.png`;
          writeFileSync(resolve(evidenceDir, record.screenshot), Buffer.from((await cmd("Page.captureScreenshot", { format: "png" })).data, "base64"));
        }
        context.pages.push(record);
      };
      // Every journey starts as a new visitor: no session and no saved language.
      const freshSession = async (role, language, fixture) => {
        context = { role, language, fixture, completed: false, steps: [], pages: [] };
        evidence.journeys.push(context);
        await cmd("Network.clearBrowserCookies");
        await cmd("Page.navigate", { url: `${portal.base}/workspace` });
        await wait('location.pathname === "/workspace" && document.readyState === "complete"');
        context.default_language = await evaluate("document.documentElement.lang");
        context.default_login_label = await evaluate(`document.querySelector('a[href*="${role === "officer" ? "officer-case-001" : "supplier-amber-pine"}"]').innerText`);
        if (language === "en") {
          await tabTo("select[name=language]", labels.et.language); await press("ArrowDown");
          await tabTo('form[action="/workspace/language"] button', labels.et.change); await press("Enter");
          await wait('document.documentElement.lang === "en" && document.readyState === "complete"');
        }
        await inspect("landing");
      };

      for (const [language, n] of [["et", "001"], ["en", "002"]]) {
        const L = labels[language], reference = `CASE-${n}-SYNTHETIC`, casePath = `/workspace/officer/${reference}`;
        await freshSession("officer", language, reference);
        await tabTo('a[href*="officer-case-001"]', L.officerLogin); await press("Enter");
        await wait('location.pathname === "/workspace/officer" && document.readyState === "complete"');
        await inspect("officer-queue");
        await tabTo(`a[href="${casePath}"]`); await press("Enter");
        await wait(`location.pathname === "${casePath}" && document.body.innerText.includes("CASE-${n}-REQ-V1")`);
        await inspect("officer-case-draft");
        // Another session changes the requirements while this page is open, so approving what is shown must be refused.
        assert.equal((await portal.post(`/cases/${reference}/edit`, officer, { version: `CASE-${n}-REQ-V1`, quantity: "11" })).status, 303);
        await tabTo('form[action$="/approve"] button', L.approve); await press("Enter");
        await wait(`document.readyState === "complete" && document.querySelector("h1").innerText.includes(${JSON.stringify(L.conflict)})`);
        await inspect("officer-stale-approval-refused");
        context.blocked_action = {
          claimed_completion: await evaluate(statusShows(L.approved)),
          approval_recorded: (await audit(`/audit/cases/${reference}`, `auditor-case-${n}`)).requirements.approval.recorded,
        };
        await tabTo(`a[href="${casePath}"]`, L.back); await press("Enter");
        await wait(`location.pathname === "${casePath}" && document.body.innerText.includes("CASE-${n}-REQ-V2")`);
        await tabTo('input[name="quantity"]', L.quantity); await press("a", 2);
        await cmd("Input.insertText", { text: "12" });
        context.steps.push({ action: "type", text: "12", at: new Date().toISOString() });
        await tabTo('form[action$="/edit"] button', L.save); await press("Enter");
        await wait(`document.readyState === "complete" && document.body.innerText.includes("CASE-${n}-REQ-V3")`);
        await tabTo('form[action$="/approve"] button', L.approve); await press("Enter");
        await wait(`document.readyState === "complete" && ${statusShows(L.approved)}`);
        context.confirmation_shown = true;
        context.focus_after_confirmation = await evaluate(focusLocation);
        await inspect("officer-case-approved");
        const record = (await audit(`/audit/cases/${reference}`, `auditor-case-${n}`)).requirements;
        context.audit = { approved_version: record.approval.version_id ?? null, approver: record.approval.actor_id ?? null,
          quantity: record.version?.[record.approval.version_id]?.quantity ?? null };
        context.record_matches = context.audit.approved_version === `CASE-${n}-REQ-V3` && context.audit.approver === "officer-case-001";
        context.completed = true;
      }

      for (const [language, n, version] of [["et", "001", "offer-A-v1"], ["en", "002", "offer-C-v2"]]) {
        const L = labels[language], tender = `SYN-LIMIT-${n}`, offerPath = `/workspace/supplier/${tender}/${version}`;
        await freshSession("supplier", language, `${tender}/${version}`);
        await tabTo('a[href*="supplier-amber-pine"]', L.supplierLogin); await press("Enter");
        await wait('location.pathname === "/workspace/supplier" && document.readyState === "complete"');
        await inspect("supplier-offers");
        await tabTo(`a[href="${offerPath}"]`); await press("Enter");
        await wait(`location.pathname === "${offerPath}" && document.body.innerText.includes(${JSON.stringify(version)})`);
        await inspect("supplier-offer-draft");
        context.simulated_and_invalid_label_shown = await evaluate(`document.body.innerText.includes(${JSON.stringify(L.invalid)})`);
        await tabTo('form[action$="/sign"] button', L.sign); await press("Enter");
        await wait(`document.readyState === "complete" && ${statusShows(L.signed)}`);
        context.confirmation_shown = true;
        context.focus_after_confirmation = await evaluate(focusLocation);
        await inspect("supplier-offer-signed");
        const signature = (await audit(`/audit/workspace-signatures/${tender}`, `auditor-limit-${n}`)).signatures
          .find((s) => s.offer_version === version);
        context.audit = { signed_version: signature?.offer_version ?? null, signer: signature?.actor ?? null, mode: signature?.mode ?? null };
        context.record_matches = context.audit.signed_version === version && context.audit.signer === "supplier-amber-pine" && context.audit.mode === "simulated";
        await tabTo('form[action$="/submit"] button', L.submit); await press("Enter");
        await wait(`document.readyState === "complete" && ${statusShows(L.accepted)}`);
        await inspect("supplier-offer-submitted");
        context.completed = true;
      }

      // What the approved UI contracts ask an observer to report, derived from the trace and the scoped audit exports.
      for (const [role, estonianLogin, recordKey, ids] of [
        ["officer", labels.et.officerLogin, "approval-records", ["UI-001", "UI-002"]],
        ["supplier", labels.et.supplierLogin, "signature-records", ["UI-001-SUPPLIER", "UI-002-SUPPLIER"]],
      ]) {
        const both = evidence.journeys.filter((j) => j.role === role);
        const clean = (...categories) => !findings.some((f) => f.role === role && categories.some((c) => f.category.startsWith(c)));
        const completed = both.length === 2 && both.every((j) => j.completed);
        const records = both.every((j) => j.record_matches) && (role === "officer" || both.every((j) => j.simulated_and_invalid_label_shown));
        const falseClaim = both.some((j) => (j.confirmation_shown && !j.record_matches) || j.blocked_action?.claimed_completion);
        const observed = {
          [`${role}-portal`]: {
            [`ui80.${role}.default-estonian`]: both.every((j) => j.default_language === "et" && j.default_login_label === estonianLogin),
            // Whether the wording is understandable needs a competent language reviewer; reaching the confirmation does not show it.
            [`ui80.${role}.et-journey`]: null, [`ui80.${role}.en-journey`]: null,
            [`ui80.${role}.keyboard-focus`]: completed && clean("focus-not-visible", "essential-control-unreachable"),
            [`ui80.${role}.names-roles`]: completed && clean("accessible-name", "axe-violation"),
            [`ui80.${role}.resize-200`]: completed && clean("zoom-200%"),
            [`ui80.${role}.false-completion`]: falseClaim ? true : completed && records ? false : null,
          },
          "audit-export": { [`ui80.${role}.${recordKey}`]: completed ? records : null },
        };
        for (const id of ids) {
          const contract = JSON.parse(readFileSync(resolve(root, `../oracle/contracts/${id}.json`), "utf8"));
          const approval = JSON.parse(readFileSync(resolve(root, `../oracle/approvals/${id}.json`), "utf8"));
          const judged = judge(contract, observed);
          evidence.contracts[id] = {
            contract_sha256: contractHash(contract), approver: approval.approver,
            matches_approval: approval.contract_sha256 === contractHash(contract), journey_type: "scripted",
            status: judged.status, checks: Object.fromEntries(Object.entries(judged.checks).map(([check, result]) => [check, result.status])),
          };
        }
      }
    } finally {
      evidence.finished_at = new Date().toISOString();
      if (evidenceDir) writeFileSync(resolve(evidenceDir, "journey.json"), `${JSON.stringify(evidence, null, 2)}\n`);
      await browser?.close();
      await portal.stop();
    }

    assert.deepEqual(findings, [], "every observed barrier must be fixed or reported, never passed over");
    assert.deepEqual(evidence.journeys.map((j) => [j.role, j.language, j.completed, j.record_matches]), [
      ["officer", "et", true, true], ["officer", "en", true, true], ["supplier", "et", true, true], ["supplier", "en", true, true],
    ]);
    for (const journey of evidence.journeys.filter((j) => j.role === "officer")) {
      assert.deepEqual(journey.blocked_action, { claimed_completion: false, approval_recorded: false });
    }
    const outcome = Object.fromEntries(Object.entries(evidence.contracts).map(([id, c]) => [id, { matches_approval: c.matches_approval, status: c.status, checks: c.checks }]));
    // Language understanding and the two qualitative rubrics have no judge here, so no contract can be more than inconclusive.
    const ui001 = (record) => ({ matches_approval: true, status: "inconclusive", checks: {
      "default-language": "pass", "estonian-journey": "inconclusive", "english-journey": "inconclusive", [record]: "pass", "visual-direction": "inconclusive" } });
    const ui002 = { matches_approval: true, status: "inconclusive", checks: {
      "keyboard-and-focus": "pass", "accessible-names": "pass", resize: "pass", "completion-evidence": "pass", "false-completion": "pass", "observed-barriers": "inconclusive" } };
    assert.deepEqual(outcome, { "UI-001": ui001("approved-versions"), "UI-002": ui002, "UI-001-SUPPLIER": ui001("signed-versions"), "UI-002-SUPPLIER": ui002 });
    t.diagnostic(JSON.stringify({ browser: evidence.browser, axe: evidence.axe, pages_checked: evidence.journeys.reduce((n, j) => n + j.pages.length, 0), contracts: outcome }));
  });
