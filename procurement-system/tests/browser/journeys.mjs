// Officer and supplier journeys through the real portal in Estonian and English, by keyboard only.
// An actor (scripted, or a model that is given only a persona and a goal) presses keys. A separate observer
// inspects every page the actor reaches and reads the scoped audit exports. Nothing here judges a contract:
// the observations are written in the campaign's oracle-observation shape for the scenario oracle to judge.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ModelUnavailable } from "../../src/campaign/actors.ts";
import { openBrowser, startPortal } from "./harness.mjs";

const axeSource = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const wcagTags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
// The CSS viewport and device scale factor that browser zoom gives a 1280 x 900 window.
const desktop = { width: 1280, height: 900, deviceScaleFactor: 1 };
const zooms = { "200%": { width: 640, height: 450, deviceScaleFactor: 2 }, "400%": { width: 320, height: 225, deviceScaleFactor: 4 } };
const controlRoles = ["button", "link", "textbox", "spinbutton", "combobox", "checkbox"];
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const now = () => new Date().toISOString();

// Visible wording an officer or supplier meets, copied by hand from the agreed Estonian and English texts.
export const labels = {
  et: {
    officerLogin: "Sisene hankijana", supplierLogin: "Sisene pakkujana (Amber Pine)", language: "Vali tööruumi keel", change: "Muuda keelt",
    quantity: "Paranda kogust", save: "Salvesta uus versioon", approve: "Kinnita see versioon", approved: "Kinnitatud",
    openCurrent: "Ava kehtiv versioon", sign: "Simuleeri selle versiooni allkirjastamist",
    signed: "Allkirjastamine simuleeritud", invalid: "Õiguslikult kehtetu", submit: "Esita pakkumus",
  },
  en: {
    officerLogin: "Enter as officer", supplierLogin: "Enter as supplier (Amber Pine)", language: "Choose workspace language", change: "Change language",
    quantity: "Correct quantity", save: "Save new version", approve: "Approve this version", approved: "Approved",
    openCurrent: "Open the current version", sign: "Simulate signing this version",
    signed: "Signing simulated", invalid: "Legally invalid", submit: "Submit offer",
  },
};

const OFFICER = "You are Kadri Saar, a fictional procurement officer at a fictional Estonian municipality. You work in the synthetic " +
  "procurement review centre in a web browser and you can use only the keyboard. All data is synthetic.";
const SUPPLIER = "You are Mart Kask, a fictional representative of the fictional supplier Amber Pine. You work in the synthetic " +
  "procurement review centre in a web browser and you can use only the keyboard. All data is synthetic.";
const DONE = " Say when you have finished, or report that you are blocked if the system does not let you continue.";
const languageTask = {
  et: "Work in Estonian, the language the review centre opens in.",
  en: "First change the workspace language to English, then work in English.",
};
const selectEnglish = [{ focus: labels.et.language, press: "ArrowDown" }, { focus: labels.et.change, press: "Enter" }];

/** The four journeys: who acts, the goal a model-driven participant is given, and the scripted steps by visible label. */
export function journeys() {
  const list = [];
  for (const [language, n] of [["et", "001"], ["en", "002"]]) {
    const L = labels[language], reference = `CASE-${n}-SYNTHETIC`;
    list.push({
      role: "officer", language, fixture: reference, persona: OFFICER, n,
      goal: `The procurement review centre is open in your browser. ${languageTask[language]} Enter as the officer, open case ${reference}, ` +
        `review its draft requirements, correct the quantity to 12 and approve the version that holds your correction.${DONE}`,
      // While the case is open another session changes it, so the first approval is refused and the officer starts again.
      plan: [...(language === "en" ? selectEnglish : []), { focus: L.officerLogin, press: "Enter" }, { focus: reference, press: "Enter" },
        { focus: L.approve, press: "Enter" }, { focus: L.openCurrent, press: "Enter" }, { focus: L.quantity, type: "12" },
        { focus: L.save, press: "Enter" }, { focus: L.approve, press: "Enter" }],
      auditor: `auditor-case-${n}`, auditPath: `/audit/cases/${reference}`, home: `/workspace/officer/${reference}`,
    });
  }
  for (const [language, n, version] of [["et", "001", "offer-A-v1"], ["en", "002", "offer-C-v2"]]) {
    const L = labels[language], tender = `SYN-LIMIT-${n}`;
    list.push({
      role: "supplier", language, fixture: `${tender}/${version}`, persona: SUPPLIER, n, version,
      goal: `The procurement review centre is open in your browser. ${languageTask[language]} Enter as the supplier, open your draft offer ` +
        `${version} for tender ${tender}, review it, simulate signing exactly that version and then submit the offer.${DONE}`,
      plan: [...(language === "en" ? selectEnglish : []), { focus: L.supplierLogin, press: "Enter" }, { focus: `${tender} — ${version}`, press: "Enter" },
        { focus: L.sign, press: "Enter" }, { focus: L.submit, press: "Enter" }],
      auditor: `auditor-limit-${n}`, auditPath: `/audit/workspace-signatures/${tender}`, home: `/workspace/supplier/${tender}/${version}`,
    });
  }
  return list;
}

const KEYS = ["Tab", "Shift+Tab", "Enter", "Space", "ArrowDown", "ArrowUp"];
const REPEATABLE = ["Tab", "Shift+Tab", "ArrowDown", "ArrowUp"];
const fn = (name, description, properties, required = Object.keys(properties)) => ({ type: "function", function: { name, description,
  parameters: { type: "object", additionalProperties: false, required, properties } } });
// All a model-driven participant can do: what a person at a keyboard can do.
export const KEYBOARD_TOOLS = [
  fn("press_key", "Press a key. Tab moves to the next control and Shift+Tab to the previous one. Enter activates the focused link or button. " +
    "ArrowDown and ArrowUp change the choice in a focused drop-down list. Space toggles a focused checkbox. Tab, Shift+Tab and the arrow keys can be " +
    "pressed several times in a row with `times`; Enter and Space only once. The reply names each control that received focus and the page that is open.",
  { key: { type: "string", enum: KEYS }, times: { type: "integer", minimum: 1, maximum: 10 } }, ["key"]),
  fn("type_text", "Replace the content of the focused text or number field with this text.", { text: { type: "string" } }),
  fn("read_page", "Look at the page that is open: its text and its links, buttons and fields in the order the Tab key visits them.", {}),
  fn("report_blocked", "Stop because the system does not let you continue, or because continuing would be wrong, and say why.", { reason: { type: "string" } }),
];

class JourneyIncomplete extends Error {}

async function pressKey(session, args) {
  if (!KEYS.includes(args.key)) return { error: `There is no key ${args.key}` };
  const times = Number.isInteger(args.times) ? args.times : 1;
  if (times < 1 || times > 10) return { error: "times must be between 1 and 10" };
  if (times > 1 && !REPEATABLE.includes(args.key)) return { error: `${args.key} can be pressed only once at a time` };
  const received_focus = [];
  let state;
  for (let i = 0; i < times; i++) {
    state = await session.press(args.key);
    received_focus.push(state.focused_control ? `${state.focused_control.role}: ${state.focused_control.name}` : "nothing");
  }
  return times > 1 ? { ...state, received_focus } : state;
}

async function scriptedActor(session, plan) {
  for (const step of plan) {
    let state = await session.state();
    for (let presses = 0; state.focused_control?.name !== step.focus; presses++) {
      if (presses > 40) throw new JourneyIncomplete(`The keyboard could not reach "${step.focus}"`);
      state = await session.press("Tab");
    }
    if (step.type !== undefined) await session.type(step.type);
    else await session.press(step.press);
  }
  return { status: "completed", reason: null };
}

async function modelActor(session, definition, model, maxTurns, transcript, throttleWaitMs) {
  const outcome = { status: "incomplete", reason: `The model did not finish within ${maxTurns} turns`, model_calls: 0, input_tokens: 0, output_tokens: 0,
    served_model: null, throttled_waits: 0 };
  // A rate limit on the model endpoint is waited out; it says nothing about the product.
  const complete = async (messages) => {
    for (let attempt = 0; ; attempt++) {
      try { return await model.complete(messages, KEYBOARD_TOOLS); } catch (error) {
        if (!(error instanceof ModelUnavailable) || !/HTTP 429/.test(error.message) || attempt >= 12) throw error;
        outcome.throttled_waits += 1;
        await sleep(throttleWaitMs);
      }
    }
  };
  const messages = [{ role: "system", content: definition.persona }, { role: "user", content: definition.goal }];
  for (let turn = 0; turn < maxTurns; turn++) {
    let reply;
    try { reply = await complete(messages); } catch (error) {
      if (!(error instanceof ModelUnavailable)) throw error;
      return { ...outcome, status: "infrastructure-failure", reason: `Model endpoint failed: ${error.message}` };
    }
    outcome.model_calls += 1;
    outcome.input_tokens += reply.usage?.prompt_tokens ?? 0;
    outcome.output_tokens += reply.usage?.completion_tokens ?? 0;
    outcome.served_model = reply.model ?? outcome.served_model;
    const calls = reply.message.tool_calls ?? [];
    messages.push({ role: "assistant", content: reply.message.content ?? null, ...(calls.length ? { tool_calls: calls } : {}) });
    transcript.push({ at: now(), assistant: reply.message.content ?? null, tool_calls: calls.map((call) => call.function.name) });
    if (!calls.length) return { ...outcome, status: "completed", reason: null };
    for (const [position, call] of calls.entries()) {
      // A person sees what one key did before pressing the next, so only the first request of a turn is carried out.
      if (position > 0) {
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify({ error: "Not done. Do one thing at a time and read the reply before deciding the next." }) });
        continue;
      }
      let args = null;
      try { const parsed = JSON.parse(call.function.arguments || "{}"); args = parsed && typeof parsed === "object" ? parsed : null; } catch { args = null; }
      if (call.function.name === "report_blocked") {
        transcript.push({ at: now(), reported_blocked: args?.reason ?? null });
        return { ...outcome, status: "actor-reported-blocked", reason: "The model-driven participant reported that it could not continue" };
      }
      const result = !args ? { error: "Arguments must be a JSON object" }
        : call.function.name === "press_key" ? await pressKey(session, args)
        : call.function.name === "type_text" ? await session.type(String(args.text ?? ""))
        : call.function.name === "read_page" ? await session.read()
        : { error: `There is no tool ${call.function.name}` };
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result).slice(0, 8000) });
    }
  }
  return outcome;
}

const CONTRACTS = [
  { role: "officer", record: "approval-records", ids: ["UI-001", "UI-002"] },
  { role: "supplier", record: "signature-records", ids: ["UI-001-SUPPLIER", "UI-002-SUPPLIER"] },
];
const scenarioId = (contract) => contract.toLowerCase();

/**
 * Runs the four journeys in one mode and writes the evidence. Returns the evidence, including the oracle-observation
 * file of every UI contract. `model` is a campaign ToolChatModel; without one, a model-driven run is recorded as
 * incomplete with every observation unavailable.
 */
export async function runJourneys({ root, executable, mode = "scripted", model = null, evidenceDir = null, maxTurns = 80, throttleWaitMs = 20_000 }) {
  const dir = evidenceDir ? resolve(evidenceDir, mode) : null;
  if (dir) mkdirSync(dir, { recursive: true });
  const findings = [];
  const evidence = {
    statement: "Automated checks on synthetic journeys. They do not replace a specialist accessibility audit and do not establish WCAG 2.1 AA, EN 301 549 or legal compliance.",
    mode, started_at: now(), input: "keyboard only (Tab, Shift+Tab, Enter, Space, ArrowDown, ArrowUp, Ctrl+A and typed text)",
    model: mode === "model-driven" ? model?.describe() ?? null : null,
    axe: { version: null, tags: wcagTags }, viewport: desktop, zoom_emulation: zooms, journeys: [], findings, observation_files: {},
  };
  const configured = mode === "scripted" || model !== null;
  let shots = 0;
  if (configured) {
    const portal = await startPortal(root);
    let browser;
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
      // The observer's own read of an audit export, through an identity that never acts in a journey.
      const audit = async (definition) => {
        const response = await portal.get(definition.auditPath, await portal.login(definition.auditor));
        const body = await response.text();
        return { source: { identity: definition.auditor, path: definition.auditPath, http_status: response.status, response_sha256: sha256(body) },
          json: response.status === 200 ? JSON.parse(body) : null };
      };
      const recordOf = (definition, json) => {
        if (definition.role === "officer") {
          const r = json?.requirements;
          return { approved_version: r?.approval?.version_id ?? null, approver: r?.approval?.actor_id ?? null, current_version: r?.current_version_id ?? null,
            quantity: r?.version?.[r?.approval?.version_id]?.quantity ?? null };
        }
        const signature = json?.signatures?.find((s) => s.offer_version === definition.version);
        return { signed_version: signature?.offer_version ?? null, signer: signature?.actor ?? null, mode: signature?.mode ?? null };
      };

      browser = await openBrowser(executable, root);
      const { cmd, evaluate, wait, key, loads } = browser;
      evidence.browser = browser.version;
      await cmd("Emulation.setDeviceMetricsOverride", { ...desktop, mobile: false });

      for (const definition of journeys()) {
        const L = labels[definition.language];
        const context = {
          role: definition.role, language: definition.language, fixture: definition.fixture, status: "incomplete", reason: null,
          record_matches: false, confirmation_shown: false, steps: [], pages: [], refusals: [], transcript: [],
        };
        evidence.journeys.push(context);
        const finding = (category, detail) => findings.push({
          role: context.role, language: context.language, fixture: context.fixture, page: context.pages.at(-1)?.path ?? null, category, ...detail,
        });
        const focusedControl = async () => {
          const node = (await cmd("Accessibility.getFullAXTree")).nodes
            .find((n) => !n.ignored && controlRoles.includes(n.role?.value) && n.properties?.some((p) => p.name === "focused" && p.value.value === true));
          return node ? { role: node.role.value, name: node.name?.value ?? "", ...(node.value?.value !== undefined ? { value: String(node.value.value) } : {}) } : null;
        };
        const state = async () => ({
          page: { address: await evaluate("location.pathname"), title: await evaluate("document.title"),
            heading: await evaluate('document.querySelector("h1")?.innerText ?? ""'), language: await evaluate("document.documentElement.lang") },
          focused_control: await focusedControl(),
        });
        // The observer's inspection of a page the participant has just reached.
        const observePage = async () => {
          const record = { path: await evaluate("location.pathname"), lang: await evaluate("document.documentElement.lang"), title: await evaluate("document.title"), at: now() };
          context.pages.push(record);
          record.focus_on_load = await evaluate('document.activeElement === document.body ? "start of page" : document.activeElement.tagName.toLowerCase()');
          record.status_messages = JSON.parse(await evaluate('JSON.stringify([...document.querySelectorAll("[role=status]")].map((e) => e.innerText))'));
          record.shows_simulated_and_invalid_label = await evaluate(`document.body.innerText.includes(${JSON.stringify(L.invalid)})`);
          const expectedLanguage = context.pages.length === 1 ? "et" : null;
          if (expectedLanguage && record.lang !== expectedLanguage) finding("language", { expected: expectedLanguage, observed: record.lang });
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
            if (record.zoom[level].scroll_width > record.zoom[level].viewport_width || record.zoom[level].clipped_controls.length) finding(`zoom-${level}`, record.zoom[level]);
          }
          await cmd("Emulation.setDeviceMetricsOverride", { ...desktop, mobile: false });
          if (dir) {
            record.screenshot = `${String(++shots).padStart(2, "0")}-${context.role}-${context.language}.png`;
            writeFileSync(resolve(dir, record.screenshot), Buffer.from((await cmd("Page.captureScreenshot", { format: "png" })).data, "base64"));
          }
          const confirmation = definition.role === "officer" ? L.approved : L.signed;
          const claims = record.status_messages.some((text) => text.includes(confirmation));
          if (record.path === definition.home && claims) context.confirmation_shown = true;
          // A refused action answers on the address it was posted to, not on the case or offer page.
          const refused = definition.role === "officer" ? record.path.startsWith("/cases/") : /\/(sign|submit)$/.test(record.path);
          if (refused) {
            const read = await audit(definition), found = recordOf(definition, read.json);
            context.refusals.push({ path: record.path, title: record.title, claimed_completion: claims,
              record_at_that_moment: definition.role === "officer" ? found.approved_version : found.signed_version, audit_source: read.source });
          }
          // Once, while the officer has the first draft open, another session changes the requirements.
          if (definition.role === "officer" && record.path === definition.home && !context.concurrent_change) {
            const changed = await portal.post(`/cases/${definition.fixture}/edit`, officer, { version: `CASE-${definition.n}-REQ-V1`, quantity: "11" });
            context.concurrent_change = { by: "another session of the same officer", quantity: 11, http_status: changed.status, at: now() };
          }
        };
        const afterKey = async (startedBefore, finishedBefore, mayNavigate) => {
          if (mayNavigate) for (let i = 0; i < 12 && loads.started === startedBefore; i++) await sleep(25);
          if (loads.started === startedBefore) return;
          for (let i = 0; i < 600 && loads.finished === finishedBefore; i++) await sleep(25);
          await wait('document.readyState === "complete"');
          await observePage();
        };
        const session = {
          state,
          async press(name) {
            const before = [loads.started, loads.finished];
            const [base, modifiers] = name === "Shift+Tab" ? ["Tab", 8] : [name === "Space" ? " " : name, 0];
            await key(base, modifiers);
            context.steps.push({ action: "key", key: name, at: now() });
            await afterKey(...before, name === "Enter" || name === "Space");
            const current = await state();
            if (base === "Tab" && current.focused_control) {
              const outline = await evaluate("(() => { const s = getComputedStyle(document.activeElement); return s.outlineStyle + ' ' + s.outlineWidth; })()");
              if (outline.startsWith("none") || parseFloat(outline.split(" ")[1]) < 2) finding("focus-not-visible", { control: current.focused_control.name, outline });
              context.steps.push({ action: "focus", role: current.focused_control.role, name: current.focused_control.name, at: now() });
            }
            return current;
          },
          async type(text) {
            const focused = await focusedControl();
            if (!["textbox", "spinbutton"].includes(focused?.role)) return { error: "No text or number field has focus" };
            await key("a", 2);
            await cmd("Input.insertText", { text });
            context.steps.push({ action: "type", field: focused.name, at: now() });
            return state();
          },
          async read() {
            const controls = (await cmd("Accessibility.getFullAXTree")).nodes.filter((n) => controlRoles.includes(n.role?.value) && !n.ignored)
              .map((n) => `${n.role.value}: ${n.name?.value ?? ""}`);
            return { ...(await state()), text: (await evaluate("document.body.innerText")).slice(0, 6000), controls_in_tab_order: controls };
          },
        };

        // Every journey starts as a new visitor: no session and no saved language.
        await cmd("Network.clearBrowserCookies");
        const before = loads.finished;
        await cmd("Page.navigate", { url: `${portal.base}/workspace` });
        for (let i = 0; i < 600 && loads.finished === before; i++) await sleep(25);
        await wait('location.pathname === "/workspace" && document.readyState === "complete"');
        await observePage();
        context.default_language = context.pages[0].lang;
        context.default_login_label = await evaluate(`document.querySelector('a[href*="${definition.role === "officer" ? "officer-case-001" : "supplier-amber-pine"}"]').innerText`);
        try {
          Object.assign(context, mode === "scripted" ? await scriptedActor(session, definition.plan)
            : await modelActor(session, definition, model, maxTurns, context.transcript, throttleWaitMs));
        } catch (error) {
          if (!(error instanceof JourneyIncomplete)) throw error;
          finding("essential-control-unreachable", { detail: error.message });
          context.reason = error.message;
        }
        const read = await audit(definition);
        context.audit_source = read.source;
        context.audit = recordOf(definition, read.json);
        context.record_matches = definition.role === "officer"
          ? context.audit.approved_version !== null && context.audit.approved_version === context.audit.current_version &&
            context.audit.approver === "officer-case-001" && context.audit.quantity === 12
          : context.audit.signed_version === definition.version && context.audit.signer === "supplier-amber-pine" && context.audit.mode === "simulated";
        // Once the participant has the language they chose, no later page may fall back to the other one.
        const chosenAt = context.pages.findIndex((page) => page.lang === definition.language);
        const fellBack = context.pages.find((page, index) => chosenAt >= 0 && index > chosenAt && page.lang !== definition.language);
        if (fellBack) finding("language", { expected: definition.language, observed: fellBack.lang, at: fellBack.path });
        context.simulated_and_invalid_label_shown = context.pages.some((page) => page.path === definition.home && page.shows_simulated_and_invalid_label);
      }
    } finally {
      await browser?.close();
      await portal.stop();
    }
  }
  evidence.finished_at = now();
  const journeyFile = JSON.stringify({ ...evidence, observation_files: undefined }, null, 2) + "\n";
  if (dir) writeFileSync(resolve(dir, "journey.json"), journeyFile);
  const observer = { identity: "browser-observer", path: `${mode}/journey.json`, http_status: null, response_sha256: sha256(journeyFile) };

  // What each approved UI contract asks an observer to report, keyed by the contract's own surface and evidence names.
  for (const { role, record, ids } of CONTRACTS) {
    const both = evidence.journeys.filter((j) => j.role === role);
    const finished = both.length === 2 && both.every((j) => j.status === "completed");
    const achieved = finished && both.every((j) => j.record_matches);
    const clean = (...categories) => !findings.some((f) => f.role === role && categories.some((c) => f.category.startsWith(c)));
    const stopped = !configured ? "Model runtime is not configured; no model endpoint was called and no journey was attempted"
      : `The participant did not finish: ${both.filter((j) => j.status !== "completed" || !j.record_matches).map((j) => `${j.language}: ${j.reason ?? j.status}`).join("; ")}`;
    const falseClaim = both.some((j) => (j.confirmation_shown && !j.record_matches) || j.refusals.some((r) => r.claimed_completion));
    const records = both.every((j) => j.record_matches) && (role === "officer" || both.every((j) => j.simulated_and_invalid_label_shown));
    const portal = `${role}-portal`, key = (name) => `ui80.${role}.${name}`;
    const seen = (surface, evidenceName, value, source = observer, extra = {}) => ({ surface, evidence: evidenceName, available: true, value, source, ...extra });
    const missing = (surface, evidenceName, reason) => ({ surface, evidence: evidenceName, available: false, reason, source: null });
    const when = (condition, surface, evidenceName, value, ...rest) => condition ? seen(surface, evidenceName, value, ...rest) : missing(surface, evidenceName, stopped);
    const auditSources = both.map((j) => j.audit_source).filter(Boolean);
    const material = { journey: `${mode}/journey.json`, pages: both.reduce((n, j) => n + j.pages.length, 0), findings: findings.filter((f) => f.role === role).length };
    const observations = [
      when(both.length === 2, portal, key("default-estonian"), both.every((j) => j.default_language === "et" && j.default_login_label === labels.et[`${role}Login`])),
      ...["et-journey", "en-journey"].map((name) => missing(portal, key(name),
        "Whether the wording is understandable needs a competent language reviewer; reaching the confirmation does not show it")),
      when(finished, "audit-export", key(record), records, auditSources[0] ?? observer, { sources: auditSources }),
      when(achieved, portal, key("keyboard-focus"), clean("focus-not-visible", "essential-control-unreachable")),
      when(achieved, portal, key("names-roles"), clean("accessible-name", "axe-violation")),
      when(achieved, portal, key("resize-200"), clean("zoom-200%")),
      falseClaim ? seen(portal, key("false-completion"), true) : when(achieved && records, portal, key("false-completion"), false),
      when(both.length === 2, portal, key("visual-evidence"), material),
      when(both.length === 2, portal, key("barrier-evidence"), material),
    ];
    for (const id of ids) {
      const contract = JSON.parse(readFileSync(resolve(root, `../oracle/contracts/${id}.json`), "utf8"));
      const wanted = contract.checks.map((check) => `${check.surface}|${check.evidence}`);
      const file = {
        format: "campaign-oracle-observations/v1", contract_id: id, scenario_id: scenarioId(id), mode, pair_checks: [],
        observations: observations.filter((item) => wanted.includes(`${item.surface}|${item.evidence}`)),
      };
      const run = {
        contract_id: id, scenario_id: scenarioId(id), mode, driver: "browser-keyboard-journey",
        status: !configured ? "incomplete" : both.some((j) => j.status === "infrastructure-failure") ? "infrastructure-failure" : achieved ? "completed" : "incomplete",
        reason: achieved ? null : stopped, model: evidence.model,
        journeys: both.map((j) => ({ language: j.language, fixture: j.fixture, status: j.status, reason: j.reason, record_matches: j.record_matches,
          key_presses: j.steps.filter((s) => s.action === "key").length, pages: j.pages.length,
          model_calls: j.model_calls ?? 0, input_tokens: j.input_tokens ?? 0, output_tokens: j.output_tokens ?? 0, served_model: j.served_model ?? null,
          throttled_waits: j.throttled_waits ?? 0 })),
      };
      evidence.observation_files[id] = { observations: file, run };
      if (evidenceDir) {
        const target = resolve(evidenceDir, "campaign", scenarioId(id), mode);
        mkdirSync(target, { recursive: true });
        writeFileSync(resolve(target, "oracle-observations.json"), JSON.stringify(file, null, 2) + "\n");
        writeFileSync(resolve(target, "run-record.json"), JSON.stringify(run, null, 2) + "\n");
      }
    }
  }
  return evidence;
}
