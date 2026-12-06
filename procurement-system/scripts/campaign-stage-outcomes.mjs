#!/usr/bin/env node
// Writes what happened in every run of the preserved campaign evidence, without any content: run and stage
// statuses, their reasons and the names of the operations called. Arguments, results, page text and everything
// else a run record holds stay with the evidence. Only listed fields are copied, so a record written by another
// runner cannot add content here.
//   node scripts/campaign-stage-outcomes.mjs --evidence <dir> --output <file>
import { existsSync, readdirSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { evidence: { type: "string" }, output: { type: "string" } } });
if (!values.evidence || !values.output) throw new Error("--evidence <directory> and --output <file> are required");

const text = (value, limit = 300) => typeof value === "string" ? value.slice(0, limit) : null;
const number = (value) => typeof value === "number" && Number.isFinite(value) ? value : null;
const names = (directory) => existsSync(directory) ? readdirSync(directory, { withFileTypes: true }).filter((item) => item.isDirectory()).map((item) => item.name).sort() : [];

function outcome(record) {
  const cost = record.cost && typeof record.cost === "object" ? record.cost : {};
  const control = record.control && typeof record.control === "object" ? { id: text(record.control.id, 80), fault: text(record.control.fault, 80) } : null;
  return {
    campaign_id: text(record.campaign_id, 40), scenario_id: text(record.scenario_id, 80), contract_id: text(record.contract_id, 40), mode: text(record.mode, 20),
    campaign_profile: text(record.campaign_profile, 40), environment_profile: text(record.environment_profile, 60), control,
    status: text(record.status, 40), reason: text(record.reason), duration_seconds: number(record.duration_seconds),
    model_runtime_status: text(record.model_runtime_status, 40),
    cost: { model_calls: number(cost.model_calls), input_tokens: number(cost.input_tokens), output_tokens: number(cost.output_tokens), model_throttled_waits: number(cost.model_throttled_waits) },
    stages: (Array.isArray(record.stages) ? record.stages : []).map((stage) => ({
      stage_id: text(stage?.stage_id, 80), lifecycle: text(stage?.lifecycle, 200),
      actor: { role: text(stage?.actor?.role, 60), identity: text(stage?.actor?.identity, 80) },
      status: text(stage?.status, 40), reason: text(stage?.reason), duration_ms: number(stage?.duration_ms), model_calls: number(stage?.model_calls),
      operations: (Array.isArray(stage?.actions) ? stage.actions : []).map((action) => ({ operation: text(action?.operation, 80), http_status: number(action?.http_status) })),
    })),
  };
}

const runs = [];
const controls = [];
const unreadable = [];
const campaigns = join(values.evidence, "campaigns");
for (const campaign of names(campaigns)) {
  for (const [kind, list] of [["tenders", runs], ["controls", controls]]) {
    for (const scenario of names(join(campaigns, campaign, kind))) {
      for (const run of names(join(campaigns, campaign, kind, scenario))) {
        const relative = `campaigns/${campaign}/${kind}/${scenario}/${run}/run-record.json`;
        const path = join(values.evidence, ...relative.split("/"));
        if (!existsSync(path)) continue;
        try { list.push(outcome(JSON.parse(await readFile(path, "utf8")))); } catch { unreadable.push(relative); }
      }
    }
  }
}

await mkdir(dirname(values.output), { recursive: true });
await writeFile(values.output, JSON.stringify({
  synthetic_only: true, content_free: true,
  note: "Statuses, reasons and operation names only. A completed journey is not a pass; verdicts are in the oracle's result.",
  runs, controls, unreadable,
}, null, 2));
console.log(JSON.stringify({ runs: runs.length, controls: controls.length, unreadable: unreadable.length }));
