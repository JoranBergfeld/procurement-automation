import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const script = fileURLToPath(new URL("../../scripts/campaign-stage-outcomes.mjs", import.meta.url));

test("stage outcomes keep statuses, reasons and operation names of every run, and nothing a record may hold beyond them", async () => {
  const root = await mkdtemp(join(tmpdir(), "stage-outcomes-"));
  try {
    const record = {
      campaign_id: "C1", campaign_profile: "ci-local", environment_profile: "ci-local-loopback", scenario_id: "case-001", contract_id: "CASE-001",
      mode: "model-driven", status: "incomplete", reason: "A stage that later stages depend on did not complete", control: null, duration_seconds: 4.2,
      cost: { model_calls: 3, input_tokens: 900, output_tokens: 12, model_throttled_waits: 1, amount: null },
      fixtures: { needCase: "CASE-001-SYNTHETIC" }, lifecycle_facts: { supplier_questions: 1 }, page_text: "SECRET-PAGE-TEXT",
      stages: [
        { stage_id: "create", lifecycle: "need", actor: { role: "officer", identity: "officer-case-001", note: "SECRET-NOTE" }, status: "completed", reason: null,
          duration_ms: 1200, model_calls: 2, actions: [{ at: "2026-12-06T00:00:00Z", operation: "create_case_from_need", arguments_sha256: "f".repeat(64), http_status: 201, result: "SECRET-RESULT" }] },
        { stage_id: "approve", lifecycle: "requirements", actor: { role: "officer", identity: "officer-case-001" }, status: "actor-reported-blocked",
          reason: "The model-driven actor reported that it could not continue", duration_ms: 800, model_calls: 1,
          actions: [{ at: "2026-12-06T00:00:02Z", operation: "report_blocked", arguments_sha256: "e".repeat(64), http_status: null }] },
      ],
    };
    const place = async (campaign, scenario, mode, content, kind = "tenders") => {
      const directory = join(root, "evidence", "campaigns", campaign, kind, scenario, mode);
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, "run-record.json"), typeof content === "string" ? content : JSON.stringify(content));
    };
    await place("C1", "case-001", "model-driven", record);
    await place("C1", "case-001", "scripted", "{ not json");
    await place("UIJOURNEYS", "ui-001", "scripted", { campaign_id: "UIJOURNEYS", scenario_id: "ui-001", contract_id: "UI-001", mode: "scripted", status: "completed" });
    await place("C1", "case-001", "journey-cut-short", { ...record, mode: "scripted", control: { id: "journey-cut-short", fault: "stop-after-first-stage", note: "SECRET-NOTE" } }, "controls");
    const output = join(root, "out", "stage-outcomes.json");
    await promisify(execFile)(process.execPath, [script, "--evidence", join(root, "evidence"), "--output", output]);
    const text = await readFile(output, "utf8");
    assert.doesNotMatch(text, /SECRET|arguments_sha256|fixtures|lifecycle_facts/);
    const outcomes = JSON.parse(text);
    assert.equal(outcomes.content_free, true);
    assert.deepEqual(outcomes.runs.map((run) => [run.campaign_id, run.scenario_id, run.mode]), [["C1", "case-001", "model-driven"], ["UIJOURNEYS", "ui-001", "scripted"]]);
    assert.deepEqual(outcomes.unreadable, ["campaigns/C1/tenders/case-001/scripted/run-record.json"]);
    const [run] = outcomes.runs;
    assert.deepEqual({ status: run.status, reason: run.reason, contract_id: run.contract_id, control: run.control, cost: run.cost },
      { status: "incomplete", reason: "A stage that later stages depend on did not complete", contract_id: "CASE-001", control: null,
        cost: { model_calls: 3, input_tokens: 900, output_tokens: 12, model_throttled_waits: 1 } });
    assert.deepEqual(run.stages, [
      { stage_id: "create", lifecycle: "need", actor: { role: "officer", identity: "officer-case-001" }, status: "completed", reason: null, duration_ms: 1200, model_calls: 2,
        operations: [{ operation: "create_case_from_need", http_status: 201 }] },
      { stage_id: "approve", lifecycle: "requirements", actor: { role: "officer", identity: "officer-case-001" }, status: "actor-reported-blocked",
        reason: "The model-driven actor reported that it could not continue", duration_ms: 800, model_calls: 1, operations: [{ operation: "report_blocked", http_status: null }] },
    ]);
    assert.deepEqual(outcomes.runs[1].stages, [], "a record without stages is listed with none");
    assert.deepEqual(outcomes.controls.map((run) => [run.scenario_id, run.mode, run.control]), [["case-001", "scripted", { id: "journey-cut-short", fault: "stop-after-first-stage" }]]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
