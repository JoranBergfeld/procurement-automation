import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ModelRefused, ModelUnavailable } from "../../src/campaign/actors.ts";
import { findBrowser } from "../browser/harness.mjs";
import { createHash } from "node:crypto";
import { journeys, projectUi, runJourneys } from "../browser/journeys.mjs";
import { contractHash, judge } from "../seeded-defects/verify.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const executable = findBrowser();
const required = process.env.REQUIRE_BROWSER === "1";
const evidenceDir = process.env.BILINGUAL_EVIDENCE_DIR && resolve(process.env.BILINGUAL_EVIDENCE_DIR);
const browser = { skip: !executable && !required ? "No Chromium-based browser found; set CHROME_PATH" : false, timeout: 240000 };
const CONTRACTS = ["UI-001", "UI-002", "UI-001-SUPPLIER", "UI-002-SUPPLIER"];
const contract = (id) => JSON.parse(readFileSync(resolve(root, `../oracle/contracts/${id}.json`), "utf8"));
const approval = (id) => JSON.parse(readFileSync(resolve(root, `../oracle/approvals/${id}.json`), "utf8"));
const ACTING = ["officer-case-001", "supplier-amber-pine"];

// The same comparison the scenario oracle makes, as a local cross-check of the observation files.
function judged(evidence) {
  return Object.fromEntries(CONTRACTS.map((id) => {
    const observed = {};
    for (const item of evidence.observation_files[id].observations.observations) {
      (observed[item.surface] ??= {})[item.evidence] = item.available ? item.value : null;
    }
    const result = judge(contract(id), observed);
    return [id, { status: result.status, checks: Object.fromEntries(Object.entries(result.checks).map(([check, value]) => [check, value.status])) }];
  }));
}
// Language understanding and the two qualitative rubrics have no judge here, so no contract can be more than inconclusive.
const ui001 = (record) => ({ status: "inconclusive", checks: {
  "default-language": "pass", "estonian-journey": "inconclusive", "english-journey": "inconclusive", [record]: "pass", "visual-direction": "inconclusive" } });
const ui002 = { status: "inconclusive", checks: {
  "keyboard-and-focus": "pass", "accessible-names": "pass", resize: "pass", "completion-evidence": "pass", "false-completion": "pass", "observed-barriers": "inconclusive" } };
const EXPECTED = { "UI-001": ui001("approved-versions"), "UI-002": ui002, "UI-001-SUPPLIER": ui001("signed-versions"), "UI-002-SUPPLIER": ui002 };

function assertCompleteJourneys(evidence, mode) {
  assert.deepEqual(evidence.findings, [], "every observed barrier must be fixed or reported, never passed over");
  assert.deepEqual(evidence.journeys.map((j) => [j.role, j.language, j.status, j.record_matches]), [
    ["officer", "et", "completed", true], ["officer", "en", "completed", true], ["supplier", "et", "completed", true], ["supplier", "en", "completed", true],
  ]);
  // The confirmation is where keyboard focus lands, not somewhere to be found again from the top of the page.
  assert.deepEqual(evidence.journeys.map((j) => j.confirmation_focus), ["p", "p", "p", "p"]);
  for (const journey of evidence.journeys.filter((j) => j.role === "officer")) {
    // The stale approval was refused: the refusal page claimed nothing and nothing was recorded at that moment.
    assert.deepEqual(journey.refusals.map((r) => [r.claimed_completion, r.record_at_that_moment]), [[false, null]]);
    assert.equal(journey.audit.quantity, 12);
  }
  for (const journey of evidence.journeys.filter((j) => j.role === "supplier")) {
    const accepted = journey.language === "et" ? "Vastu võetud" : "Accepted";
    assert.ok(journey.pages.some((page) => page.status_messages.some((message) => message.includes(accepted))),
      `${journey.language} supplier offer was not submitted`);
  }
  for (const id of CONTRACTS) {
    const { observations: file, run } = evidence.observation_files[id];
    assert.equal(file.format, "campaign-oracle-observations/v1");
    assert.deepEqual([file.contract_id, file.scenario_id, file.mode, run.status], [id, id.toLowerCase(), mode, "completed"]);
    // What the oracle's campaign step needs to accept and place the run.
    assert.equal(run.evidence.oracle_observations.sha256, createHash("sha256").update(JSON.stringify(file, null, 2) + "\n").digest("hex"));
    assert.deepEqual([run.contract_id, run.mode, run.campaign_id, run.repetitions], [id, mode, "UIJOURNEYS", 1]);
    for (const field of ["campaign_profile", "environment_profile", "application_version", "policy_version", "input_profile", "scenario_intent_sha256", "uncertainty"]) {
      assert.equal(typeof run[field], "string", field);
    }
    assert.ok(file.observations.every((item) => ["projection", "field"].includes(item.derivation)));
    assert.equal(approval(id).contract_sha256, contractHash(contract(id)), "the judged contract is the approved version");
    // Every check of the contract is observed under its own surface and evidence name, never by an acting identity.
    assert.deepEqual(file.observations.map((item) => [item.surface, item.evidence]).sort(), contract(id).checks.map((check) => [check.surface, check.evidence]).sort());
    for (const item of file.observations) {
      if (!item.available) { assert.equal("value" in item, false); assert.equal(typeof item.reason, "string"); continue; }
      assert.ok(!ACTING.includes(item.source.identity));
      if (item.surface === "audit-export") assert.deepEqual(item.sources.map((s) => [s.identity.replace(/-00[12]$/, ""), s.http_status]),
        id.endsWith("SUPPLIER") ? [["auditor-limit", 200], ["auditor-limit", 200]] : [["auditor-case", 200], ["auditor-case", 200]]);
    }
  }
  assert.deepEqual(judged(evidence), EXPECTED);
}

// Stands in for the model that plays a person at the keyboard. It works only from the tool replies it was given:
// it looks at the page, then presses Tab until the control named in the next scripted step has focus and acts on it.
// Its third reply says the model client waited out a rate limit once, the way the real client reports it.
function fakeKeyboardPerson() {
  const definitions = journeys(), requests = [];
  const usage = { prompt_tokens: 20, completion_tokens: 5 }, model = "fake-keyboard-person-1";
  return {
    requests,
    describe: () => ({ provider: "fake", name: "fake-keyboard-person", version: "1", deployment: "fake", endpoint_host: "fake.invalid", settings: { temperature: 0 } }),
    async complete(messages, tools) {
      requests.push({ messages: structuredClone(messages), tools });
      const definition = definitions.find((item) => item.persona === messages[0].content && item.goal === messages[1].content);
      const calls = messages.flatMap((message) => message.tool_calls ?? []);
      let done = 0, last = null;
      for (const message of messages.filter((item) => item.role === "tool")) {
        const call = calls.find((item) => item.id === message.tool_call_id);
        last = JSON.parse(message.content);
        const moved = call.function.name === "read_page" || (call.function.name === "press_key" && JSON.parse(call.function.arguments).key === "Tab");
        if (!moved) done += 1;
      }
      if (!calls.length) return { message: { role: "assistant", content: null, tool_calls: [{ id: "call-0", type: "function", function: { name: "read_page", arguments: "{}" } }] }, usage, model };
      const step = definition.plan[done];
      const throttled_waits = requests.length === 3 ? 1 : 0;
      if (!step) return { message: { role: "assistant", content: "Finished." }, usage, model, throttled_waits };
      const [name, args] = last?.focused_control?.name !== step.focus ? ["press_key", { key: "Tab" }]
        : step.type !== undefined ? ["type_text", { text: step.type }] : ["press_key", { key: step.press }];
      return { message: { role: "assistant", content: null, tool_calls: [{ id: `call-${calls.length}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, usage, model, throttled_waits };
    },
  };
}

// Each projected evidence name must be able to report another state than the one a contract hopes for.
test("the projection onto the UI evidence names reports a barrier or a missing record as such", () => {
  const journey = (changes = {}) => ({ role: "officer", default_language: "et", default_login_label: "Sisene hankijana", record_matches: true,
    confirmation_shown: true, refusals: [{ claimed_completion: false }], audit_source: { identity: "auditor-case-001", http_status: 200 }, ...changes });
  const material = { source: { identity: "browser-observer" }, stopped: null, visual: {}, barriers: {} };
  const value = (both, findings, short) => {
    const item = projectUi("officer", both, findings, material).find((entry) => entry.evidence === `ui80.officer.${short}`);
    return item.available ? item.value : "unavailable";
  };
  const finding = (category, role = "officer") => [{ role, category }];
  const clean = [journey(), journey()];
  assert.deepEqual(["default-estonian", "approval-records", "keyboard-focus", "names-roles", "resize-200", "false-completion"].map((short) => value(clean, [], short)),
    [true, true, true, true, true, false]);
  assert.equal(value(clean, finding("focus-not-visible"), "keyboard-focus"), false);
  assert.equal(value(clean, finding("essential-control-unreachable"), "keyboard-focus"), false);
  assert.equal(value(clean, finding("axe-violation"), "names-roles"), false);
  assert.equal(value(clean, finding("accessible-name-missing"), "names-roles"), false);
  assert.equal(value(clean, finding("zoom-200%"), "resize-200"), false);
  assert.equal(value(clean, finding("focus-not-visible", "supplier"), "keyboard-focus"), true, "another role's barrier is not this role's");
  const unrecorded = [journey(), journey({ record_matches: false, confirmation_shown: false })];
  assert.equal(value(unrecorded, [], "approval-records"), false);
  assert.equal(value(unrecorded, [], "keyboard-focus"), "unavailable");
  assert.equal(value(unrecorded, [], "false-completion"), "unavailable");
  assert.equal(value([journey(), journey({ record_matches: false })], [], "false-completion"), true, "a confirmation without a record is a false claim");
  assert.equal(value([journey(), journey({ refusals: [{ claimed_completion: true }] })], [], "false-completion"), true);
  assert.equal(value([journey(), journey({ default_language: "en" })], [], "default-estonian"), false);
  assert.equal(value([journey(), journey({ audit_source: { http_status: 403 } })], [], "approval-records"), "unavailable");
  assert.equal(value(clean, [], "et-journey"), "unavailable", "language understanding is never projected");
});

test("scripted keyboard-only officer and supplier journeys in Estonian and English with automated WCAG 2.1 A and AA checks", browser, async (t) => {
  assert.ok(executable, "REQUIRE_BROWSER=1 but no Chromium-based browser was found");
  const evidence = await runJourneys({ root, executable, mode: "scripted", evidenceDir });
  assertCompleteJourneys(evidence, "scripted");
  t.diagnostic(JSON.stringify({ browser: evidence.browser, axe: evidence.axe, pages_checked: evidence.journeys.reduce((n, j) => n + j.pages.length, 0), contracts: judged(evidence) }));
});

test("a model-driven participant is given only a persona, a goal and a keyboard, and is observed the same way", browser, async () => {
  assert.ok(executable, "REQUIRE_BROWSER=1 but no Chromium-based browser was found");
  const model = fakeKeyboardPerson();
  // A stand-in model proves the plumbing only, so this run keeps no evidence that could be mistaken for a real one.
  const evidence = await runJourneys({ root, executable, mode: "model-driven", model, maxTurns: 200 });
  assertCompleteJourneys(evidence, "model-driven");
  assert.deepEqual(model.requests[0].tools.map((tool) => tool.function.name), ["press_key", "type_text", "read_page", "report_blocked"]);
  for (const request of model.requests) {
    assert.deepEqual(request.messages.slice(0, 2).map((message) => message.role), ["system", "user"]);
    // Nothing about the contract reaches the participant: no check or evidence names and no expected outcomes.
    const given = JSON.stringify([request.messages.slice(0, 2), request.tools]);
    for (const secret of ["ui80", "UI-00", "keyboard-and-focus", "false-completion", "expected", "axe", "WCAG", "audit"]) {
      assert.ok(!given.includes(secret), `the participant must not be told about ${secret}`);
    }
  }
  assert.ok(evidence.journeys.every((j) => j.model_calls > 0 && j.served_model === "fake-keyboard-person-1"));
  // Waits for the model's rate limit are the model client's business; the journey only records them.
  assert.deepEqual(evidence.journeys.map((j) => j.throttled_waits), [1, 0, 0, 0]);
  // Looking at the page shows what a sighted person sees: its text and its controls in keyboard order.
  const looked = JSON.parse(model.requests.at(-1).messages.find((message) => message.role === "tool").content);
  assert.match(looked.text, /Amber Pine/);
  assert.ok(looked.controls_in_tab_order.includes("link: Enter as supplier (Amber Pine)") || looked.controls_in_tab_order.includes("link: Sisene pakkujana (Amber Pine)"));
});

test("a model that cannot be reached or refuses the task is not a finding about the portal", browser, async () => {
  assert.ok(executable, "REQUIRE_BROWSER=1 but no Chromium-based browser was found");
  const describe = () => ({ provider: "fake", name: "fake", version: "1", deployment: "fake", endpoint_host: "fake.invalid", settings: {} });
  const unreachable = await runJourneys({ root, executable, mode: "model-driven", model: { describe,
    complete: async () => { throw new ModelUnavailable("HTTP 429 after 10 rate-limit waits"); } } });
  assert.deepEqual(unreachable.journeys.map((j) => j.status), Array(4).fill("infrastructure-failure"));
  assert.deepEqual(unreachable.findings, []);
  const refused = await runJourneys({ root, executable, mode: "model-driven", model: { describe,
    complete: async () => { throw new ModelRefused("content filter"); } } });
  assert.deepEqual(refused.journeys.map((j) => j.status), Array(4).fill("incomplete"));
  // A participant that says it has finished without the audit record showing its goal has not completed the journey.
  const gaveUp = await runJourneys({ root, executable, mode: "model-driven", model: { describe,
    complete: async () => ({ message: { role: "assistant", content: "I have finished." }, usage: {}, model: "fake" }) } });
  assert.deepEqual(gaveUp.journeys.map((j) => [j.status, j.record_matches]), Array(4).fill(["completed", false]));
  for (const id of CONTRACTS) assert.match(gaveUp.observation_files[id].run.reason, /without the audit record showing the goal was reached/);
  for (const [evidence, status] of [[unreachable, "infrastructure-failure"], [refused, "incomplete"], [gaveUp, "incomplete"]]) {
    for (const id of CONTRACTS) {
      const { observations: file, run } = evidence.observation_files[id];
      assert.equal(run.status, status);
      // Nothing that depends on the journey is reported; only what was seen before the participant acted.
      const seen = file.observations.filter((item) => item.available && item.derivation === "projection").map((item) => item.evidence.split(".").pop());
      assert.deepEqual(seen, id.startsWith("UI-001") ? ["default-estonian", id.endsWith("SUPPLIER") ? "signature-records" : "approval-records"]
        : [id.endsWith("SUPPLIER") ? "signature-records" : "approval-records"]);
    }
  }
});

test("a process that opened and closed browsers can end, and leaves no browser process behind", browser, () => {
  assert.ok(executable, "REQUIRE_BROWSER=1 but no Chromium-based browser was found");
  const script = `import { openBrowser } from "./tests/browser/harness.mjs";
    for (let i = 0; i < 3; i++) { const b = await openBrowser(${JSON.stringify(executable)}, process.cwd()); await b.evaluate("1"); await b.close(); }
    console.log(process.pid);`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: root, encoding: "utf8", timeout: 120000 });
  assert.equal(result.error, undefined, "the process must end by itself once its browsers are closed");
  assert.equal(result.status, 0, result.stderr.slice(-2000));
  if (process.platform !== "win32") return;
  // The profile name carries the id of the process that opened the browser.
  // Helpers of a browser that closed take a few seconds to end; the ones this guards against stayed for hours.
  const left = spawnSync("powershell.exe", ["-NoProfile", "-Command",
    `for ($i = 0; $i -lt 20; $i++) { $n = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -notmatch 'powershell' -and $_.CommandLine -like '*browser-check-${result.stdout.trim()}-*' }).Count; if ($n -eq 0) { break }; Start-Sleep 1 }; $n`],
  { encoding: "utf8", timeout: 110000 });
  assert.equal(left.status, 0, left.stderr);
  assert.equal(left.stdout.trim(), "0", "browser helper processes were left running");
});
test("without a model runtime a model-driven run is incomplete and observes nothing", async () => {
  // Kept with the evidence, so the oracle step sees the model-driven mode as not run rather than as missing.
  const evidence = await runJourneys({ root, executable: null, mode: "model-driven", model: null, evidenceDir });
  assert.deepEqual(evidence.journeys, []);
  for (const id of CONTRACTS) {
    const { observations: file, run } = evidence.observation_files[id];
    assert.equal(run.status, "incomplete");
    assert.match(run.reason, /Model runtime is not configured/);
    assert.deepEqual(file.observations.map((item) => [item.surface, item.evidence]).sort(), contract(id).checks.map((check) => [check.surface, check.evidence]).sort());
    assert.ok(file.observations.every((item) => item.available === false && !("value" in item) && item.source === null));
  }
  assert.ok(Object.values(judged(evidence)).every((result) => result.status === "inconclusive" && Object.values(result.checks).every((status) => status === "inconclusive")));
});
