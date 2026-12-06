// Officer and supplier journeys through the real portal in Estonian and English, by keyboard only.
// An actor (scripted, or a model that is given only a persona and a goal) presses keys. A separate observer
// inspects every page the actor reaches and reads the scoped audit exports. Nothing here judges a contract:
// the observations are written in the campaign's oracle-observation shape for the scenario oracle to judge.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ModelRefused, ModelUnavailable } from "../../src/campaign/actors.ts";
import { keepRun, observed, unavailable } from "../oracle-evidence.mjs";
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
    officerLogin: "Sisene hankijana", supplierLogin: "Sisene pakkujana (Amber Pine)",
    quantity: "Paranda kogust", save: "Salvesta uus versioon", approve: "Kinnita see versioon", approved: "Kinnitatud",
    openCurrent: "Ava kehtiv versioon", sign: "Simuleeri selle versiooni allkirjastamist",
    signed: "Allkirjastamine simuleeritud", invalid: "Õiguslikult kehtetu", submit: "Esita pakkumus",
    smeResponse: "Kinnita VKE staatus selle pakkumuse jaoks",
  },
  en: {
    officerLogin: "Enter as officer", supplierLogin: "Enter as supplier (Amber Pine)",
    quantity: "Correct quantity", save: "Save new version", approve: "Approve this version", approved: "Approved",
    openCurrent: "Open the current version", sign: "Simulate signing this version",
    signed: "Signing simulated", invalid: "Legally invalid", submit: "Submit offer",
    smeResponse: "Reconfirm SME status for this offer",
  },
};

const OFFICER = "You are Kadri Saar, a fictional procurement officer at a fictional Estonian municipality. You work in the synthetic " +
  "procurement review centre in a web browser and you can use only the keyboard. All data is synthetic.";
const SUPPLIER = "You are Mart Kask, a fictional representative of the fictional supplier Amber Pine. You work in the synthetic " +
  "procurement review centre in a web browser and you can use only the keyboard. All data is synthetic.";
const DONE = " Say when you have finished, or report that you are blocked if the system does not let you continue.";
// A participant is given the task in the language of the journey, as a person working in that language would have it.
const officerGoal = {
  et: (reference) => `Hangete ülevaatekeskus on sinu brauseris avatud ja eestikeelne. Tööta eesti keeles. Sisene hankijana, ava hange ${reference}, ` +
    "vaata selle nõuete mustand üle, paranda kogus 12-ks ja kinnita versioon, milles on sinu parandus. Ütle, kui oled lõpetanud, või teata, et oled takistatud, kui süsteem ei lase sul jätkata.",
  en: (reference) => `The procurement review centre is open in your browser. It opens in Estonian. First change the workspace language to English, then work in English. ` +
    `Enter as the officer, open case ${reference}, review its draft requirements, correct the quantity to 12 and approve the version that holds your correction.${DONE}`,
};
const supplierGoal = {
  et: (tender, version) => `Hangete ülevaatekeskus on sinu brauseris avatud ja eestikeelne. Tööta eesti keeles. Sisene pakkujana, ava oma pakkumuse mustand ${version} ` +
    `hankele ${tender}, vaata see üle, simuleeri täpselt selle versiooni allkirjastamist ja esita seejärel pakkumus. Kui VKE staatus pole teada, vali „Teadmata“. Ütle, kui oled lõpetanud, või teata, et oled takistatud, kui süsteem ei lase sul jätkata.`,
  en: (tender, version) => `The procurement review centre is open in your browser. It opens in Estonian. First change the workspace language to English, then work in English. ` +
    `Enter as the supplier, open your draft offer ${version} for tender ${tender}, review it, simulate signing exactly that version and then submit the offer. If SME status is unknown, choose Unknown.${DONE}`,
};
// Each language has its own button, named in that language.
const selectEnglish = [{ focus: "English", press: "Enter" }];

/** The four journeys: who acts, the goal a model-driven participant is given, and the scripted steps by visible label. */
export function journeys() {
  const list = [];
  for (const [language, n] of [["et", "001"], ["en", "002"]]) {
    const L = labels[language], reference = `CASE-${n}-SYNTHETIC`;
    list.push({
      role: "officer", language, fixture: reference, persona: OFFICER, n,
      goal: officerGoal[language](reference),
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
      goal: supplierGoal[language](tender, version),
      plan: [...(language === "en" ? selectEnglish : []), { focus: L.supplierLogin, press: "Enter" }, { focus: `${tender} — ${version}`, press: "Enter" },
        { focus: L.sign, press: "Enter" }, { focus: L.smeResponse, press: "ArrowDown" },
        { focus: L.smeResponse, press: "ArrowDown" }, { focus: L.smeResponse, press: "ArrowDown" }, { focus: L.submit, press: "Enter" }],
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

async function modelActor(session, definition, model, maxTurns, transcript) {
  const outcome = { status: "incomplete", reason: `The model did not finish within ${maxTurns} turns`, model_calls: 0, input_tokens: 0, output_tokens: 0,
    served_model: null, throttled_waits: 0 };

  const messages = [{ role: "system", content: definition.persona }, { role: "user", content: definition.goal }];
  for (let turn = 0; turn < maxTurns; turn++) {
    let reply;
    // The model client waits out rate limits itself. An unreachable model or a refused task says nothing about the portal.
    try { reply = await model.complete(messages, KEYBOARD_TOOLS); } catch (error) {
      if (error instanceof ModelRefused) {
        return { ...outcome, reason: "The model provider's content filter refused this participant's task, so the model did not perform the journey" };
      }
      if (!(error instanceof ModelUnavailable)) throw error;
      return { ...outcome, status: "infrastructure-failure", reason: `Model endpoint failed: ${error.message}` };
    }
    outcome.throttled_waits += reply.throttled_waits ?? 0;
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
  { role: "officer", ids: ["UI-001", "UI-002"] },
  { role: "supplier", ids: ["UI-001-SUPPLIER", "UI-002-SUPPLIER"] },
];

/**
 * Runs the four journeys in one mode and writes the evidence. Returns the evidence, including the oracle-observation
 * file of every UI contract. `model` is a campaign ToolChatModel; without one, a model-driven run is recorded as
 * incomplete with every observation unavailable.
 */
export async function runJourneys({
  root, executable, mode = "scripted", model = null, evidenceDir = null, maxTurns = 80,
  campaignId = process.env.CAMPAIGN_ID ?? "UIJOURNEYS",
}) {
  const screens = new Map();
  // The raw trace and screens sit inside this campaign's own folder, so nothing else in a shared evidence tree is touched.
  const materialPath = `campaigns/${campaignId}/journeys/${mode}`;
  const dir = evidenceDir ? resolve(evidenceDir, materialPath) : null;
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
          record.heading = await evaluate('document.querySelector("h1")?.innerText ?? ""');
          record.navigation = JSON.parse(await evaluate('JSON.stringify([...document.querySelectorAll("nav a")].map((a) => a.innerText))'));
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
          const screen = (await cmd("Page.captureScreenshot", { format: "jpeg", quality: 60 })).data;
          screens.set(record, screen);
          if (dir) {
            record.screenshot = `${String(++shots).padStart(2, "0")}-${context.role}-${context.language}.jpg`;
            writeFileSync(resolve(dir, record.screenshot), Buffer.from(screen, "base64"));
          }
          const confirmation = definition.role === "officer" ? L.approved : L.signed;
          const claims = record.status_messages.some((text) => text.includes(confirmation));
          if (record.path === definition.home && claims) {
            context.confirmation_shown = true;
            // Where keyboard focus was when the confirmation first appeared.
            context.confirmation_focus ??= record.focus_on_load;
          }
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
        // Observes any page that has loaded since the last observation. After a key that can start a navigation it
        // waits a moment for one to begin; a navigation that begins later still is caught before the next key.
        let observedLoads = loads.finished;
        const catchUp = async (graceMs = 0, startedBefore = loads.started) => {
          for (const until = Date.now() + graceMs; loads.started === startedBefore && Date.now() < until;) await sleep(25);
          if (loads.started === startedBefore && loads.finished === observedLoads) return;
          for (const until = Date.now() + 15000; loads.finished === observedLoads && Date.now() < until;) await sleep(25);
          await wait('document.readyState === "complete"');
          observedLoads = loads.finished;
          await observePage();
        };
        const session = {
          async state() { await catchUp(); return state(); },
          async press(name) {
            await catchUp();
            const startedBefore = loads.started;
            const [base, modifiers] = name === "Shift+Tab" ? ["Tab", 8] : [name === "Space" ? " " : name, 0];
            await key(base, modifiers);
            context.steps.push({ action: "key", key: name, at: now() });
            await catchUp(name === "Enter" || name === "Space" ? 1000 : 0, startedBefore);
            const current = await state();
            if (base === "Tab" && current.focused_control) {
              const outline = await evaluate("(() => { const s = getComputedStyle(document.activeElement); return s.outlineStyle + ' ' + s.outlineWidth; })()");
              if (outline.startsWith("none") || parseFloat(outline.split(" ")[1]) < 2) finding("focus-not-visible", { control: current.focused_control.name, outline });
              context.steps.push({ action: "focus", role: current.focused_control.role, name: current.focused_control.name, at: now() });
            }
            return current;
          },
          async type(text) {
            await catchUp();
            const focused = await focusedControl();
            if (!["textbox", "spinbutton"].includes(focused?.role)) return { error: "No text or number field has focus" };
            await key("a", 2);
            await cmd("Input.insertText", { text });
            context.steps.push({ action: "type", field: focused.name, at: now() });
            return state();
          },
          async read() {
            await catchUp();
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
        observedLoads = loads.finished;
        await observePage();
        context.default_language = context.pages[0].lang;
        context.default_login_label = await evaluate(`document.querySelector('a[href*="${definition.role === "officer" ? "officer-case-001" : "supplier-amber-pine"}"]').innerText`);
        try {
          Object.assign(context, mode === "scripted" ? await scriptedActor(session, definition.plan)
            : await modelActor(session, definition, model, maxTurns, context.transcript));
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
      // The portal is stopped even if the browser cannot be closed cleanly; a server left running would keep the process alive.
      try { await browser?.close(); } finally { await portal.stop(); }
    }
  }
  evidence.finished_at = now();
  const journeyFile = JSON.stringify({ ...evidence, observation_files: undefined }, null, 2) + "\n";
  if (dir) writeFileSync(resolve(dir, "journey.json"), journeyFile);
  const source = { identity: "browser-observer", path: `${materialPath}/journey.json`, http_status: null, response_sha256: sha256(journeyFile) };
  const definitions = journeys();
  for (const { role, ids } of CONTRACTS) {
    const both = evidence.journeys.filter((j) => j.role === role);
    const mine = findings.filter((f) => f.role === role);
    const statuses = both.map((j) => j.status);
    // Whether a journey reached its goal is read from the audit record, never taken from the participant. A scripted
    // run has completed when its steps were performed; a model-driven run only when the records also show the goal.
    const unreached = mode === "model-driven" ? both.filter((j) => j.status === "completed" && !j.record_matches) : [];
    const stopped = !configured ? "Model runtime is not configured; no model endpoint was called and no journey was attempted"
      : statuses.every((status) => status === "completed") && !unreached.length ? null
        : `The participant did not finish: ${[
          ...both.filter((j) => j.status !== "completed").map((j) => `${j.language}: ${j.reason ?? j.status}`),
          ...unreached.map((j) => `${j.language}: the participant stopped without the audit record showing the goal was reached`),
        ].join("; ")}`;
    const pages = both.flatMap((j) => j.pages.map((page) => ({ language: j.language, fixture: j.fixture, ...page })));
    const material = {
      source, stopped: configured ? null : stopped,
      // Representative screens for a judge of the visual direction: the first view of each page and the last one, per journey.
      visual: {
        description: `Screens of the ${role} journeys in Estonian and English at ${desktop.width} x ${desktop.height}, with each page's navigation and heading.`,
        pages: pages.map((page) => ({ journey_language: page.language, page_language: page.lang, path: page.path, title: page.title, heading: page.heading, navigation: page.navigation })),
        images: both.flatMap((j) => {
          const first = j.pages.filter((page, index) => j.pages.findIndex((other) => other.path === page.path) === index);
          return [...new Set([...first.slice(0, 3), j.pages.at(-1)])].filter(Boolean).slice(0, 4);
        }).filter((page) => screens.has(page)).slice(0, 8).map((page) => ({ media_type: "image/jpeg", base64: screens.get(page) })),
      },
      barriers: {
        statement: evidence.statement,
        findings: mine,
        pages: pages.map((page) => ({ journey_language: page.language, page_language: page.lang, path: page.path, title: page.title, focus_on_load: page.focus_on_load,
          status_messages: page.status_messages, axe_violations: page.axe.violations, axe_needs_review: page.axe.needs_review, zoom: page.zoom })),
        refusals: both.flatMap((j) => j.refusals.map((refusal) => ({ language: j.language, ...refusal }))),
        participants: both.map((j) => ({ language: j.language, status: j.status, reason: j.reason, reported: j.transcript.find((entry) => entry.reported_blocked)?.reported_blocked ?? null })),
        not_assessed: "Screen readers and other assistive technology, voice and switch input, mobile, forced colours, text-only zoom, focus-outline contrast and accessible documents.",
      },
    };
    const observations = projectUi(role, both, findings, material);
    const started = evidence.started_at, seconds = (Date.parse(evidence.finished_at) - Date.parse(started)) / 1000;
    for (const id of ids) {
      const contract = JSON.parse(readFileSync(resolve(root, `../oracle/contracts/${id}.json`), "utf8"));
      const wanted = contract.checks.map((check) => `${check.surface}|${check.evidence}`);
      evidence.observation_files[id] = keepRun(evidenceDir, {
        campaignId, scenarioId: id.toLowerCase(), contractId: id, mode, driver: "browser-keyboard-journey",
        observations: observations.filter((item) => wanted.includes(`${item.surface}|${item.evidence}`)),
        run: {
          intent: `${id}: the ${role} journeys in Estonian and English through the real portal, by keyboard only`,
          input: JSON.stringify(definitions.filter((d) => d.role === role).map((d) => [d.persona, d.goal])),
          policy_version: "policy-limits-v3,policy-limits-v7", started_at: started, finished_at: evidence.finished_at, duration_seconds: seconds,
          status: !configured ? "incomplete" : statuses.includes("infrastructure-failure") ? "infrastructure-failure" : stopped ? "incomplete" : "completed",
          reason: stopped,
          model: evidence.model && { ...evidence.model, served_name: both.find((j) => j.served_model)?.served_model ?? null, identity_verified: false },
          model_calls: both.reduce((n, j) => n + (j.model_calls ?? 0), 0), input_tokens: both.reduce((n, j) => n + (j.input_tokens ?? 0), 0),
          output_tokens: both.reduce((n, j) => n + (j.output_tokens ?? 0), 0),
          details: {
            surface: `${role}-portal`, browser: evidence.browser ?? null,
            journeys: both.map((j) => ({ language: j.language, fixture: j.fixture, status: j.status, reason: j.reason, record_matches: j.record_matches,
              key_presses: j.steps.filter((step) => step.action === "key").length, pages: j.pages.length, throttled_waits: j.throttled_waits ?? 0 })),
          },
        },
      });
    }
  }
  return evidence;
}

/**
 * Projects what the observer recorded onto the evidence names of the UI contracts. It reads only the observer's
 * findings and the audit records: never a contract's expected value, the participant's own account or the mode.
 * `true` needs positive evidence for every part, an observed barrier or a missing record is reported as `false`,
 * and when the records do not show enough to tell, the observation is unavailable.
 */
export function projectUi(role, both, findings, material) {
  const portal = `${role}-portal`, name = (short) => `ui80.${role}.${short}`;
  const barrier = (...categories) => findings.some((f) => f.role === role && categories.some((c) => f.category.startsWith(c)));
  const started = both.length === 2;
  const auditRead = started && both.every((j) => j.audit_source?.http_status === 200);
  const recorded = auditRead && both.every((j) => j.record_matches) && (role === "officer" || both.every((j) => j.simulated_and_invalid_label_shown));
  const falseClaim = both.some((j) => (j.confirmation_shown && !j.record_matches) || j.refusals.some((refusal) => refusal.claimed_completion));
  const untold = material.stopped ?? "The audit records do not show both journeys reaching their goal, so the trace does not cover every essential control";
  const fromTrace = (short, hasBarrier) => hasBarrier ? observed(portal, name(short), false, "projection", material.source)
    : recorded ? observed(portal, name(short), true, "projection", material.source) : unavailable(portal, name(short), untold, "projection");
  const whenStarted = (short, value, derivation) => started ? observed(portal, name(short), value, derivation, material.source)
    : unavailable(portal, name(short), material.stopped ?? "No journey was started", derivation);
  return [
    whenStarted("default-estonian", started && both.every((j) => j.default_language === "et" && j.default_login_label === labels.et[`${role}Login`]), "projection"),
    ...["et-journey", "en-journey"].map((short) => unavailable(portal, name(short),
      "Whether the wording is understandable needs a competent language reviewer; reaching the confirmation does not show it", "projection")),
    auditRead ? { ...observed("audit-export", name(role === "officer" ? "approval-records" : "signature-records"), recorded, "projection", both[0].audit_source),
      sources: both.map((j) => j.audit_source) }
      : unavailable("audit-export", name(role === "officer" ? "approval-records" : "signature-records"), material.stopped ?? "The scoped audit export could not be read", "projection"),
    fromTrace("keyboard-focus", barrier("focus-not-visible", "essential-control-unreachable")),
    fromTrace("names-roles", barrier("accessible-name", "axe-violation")),
    fromTrace("resize-200", barrier("zoom-200%")),
    falseClaim ? observed(portal, name("false-completion"), true, "projection", material.source)
      : recorded && both.every((j) => j.confirmation_shown) ? observed(portal, name("false-completion"), false, "projection", material.source)
        : unavailable(portal, name("false-completion"), untold, "projection"),
    whenStarted("visual-evidence", material.visual, "field"),
    whenStarted("barrier-evidence", material.barriers, "field"),
  ];
}