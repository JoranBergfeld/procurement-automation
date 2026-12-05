import type { DatabaseSync } from "node:sqlite";
import { applyProposal, isAgentActor, runAgent, type AgentDefinition, type AgentRunContext, type ApplyResult } from "../agent-runtime/runtime.ts";
import { validateAgainstSchema } from "../agent-runtime/schema.ts";

type AuditEntry = { entryId: string; fields: Record<string, string> };
type AuditInput = { caseReference: string; asOf: string; entries: AuditEntry[] };
export type AuditCitation = { entryId: string; field: string; value: string };
export type AuditTransparencyOutput = {
  caseReference: string;
  asOf: string;
  integrity: "unknown";
  completeness: "unknown";
  summary: AuditCitation[];
  anomalies: { kind: "blocked-action" | "failed-agent-run" | "unverified-model"; citation: AuditCitation }[];
};

function scalarFields(row: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.entries(row)
    .filter(([, value]) => value !== null && ["string", "number", "boolean"].includes(typeof value))
    .map(([key, value]) => [key, String(value)]));
}

export function readAuditEvidence(db: DatabaseSync, caseReference: string, asOf = new Date().toISOString()): AuditInput {
  const events = db.prepare(`SELECT event_id, event_type, event_type_version, actor_id, actor_role,
    source, occurrence_time, recording_time, payload FROM case_events
    WHERE case_reference = ? AND recording_time <= ? ORDER BY id`).all(caseReference, asOf);
  const runs = db.prepare(`SELECT run_id, agent_id, agent_version, status, reason, input_hash,
    output_hash, served_model, started_at, completed_at FROM agent_runs
    WHERE case_reference = ? AND completed_at <= ? ORDER BY started_at, run_id`).all(caseReference, asOf);
  return {
    caseReference, asOf,
    entries: [
      ...events.map(({ event_id, payload, ...event }) => ({
        entryId: `case-event:${event_id}`,
        fields: { ...scalarFields(event), ...Object.fromEntries(
          Object.entries(scalarFields(JSON.parse(String(payload)))).map(([key, value]) => [`payload.${key}`, value]),
        ) },
      })),
      ...runs.map(({ run_id, ...run }) => ({
        entryId: `agent-run:${run_id}`, fields: { ...scalarFields(run), served_model_verified: "false" },
      })),
    ],
  };
}

const citationSchema = {
  type: "object", additionalProperties: false, required: ["entryId", "field", "value"],
  properties: {
    entryId: { type: "string", minLength: 1 }, field: { type: "string", minLength: 1 },
    value: { type: "string", minLength: 1 },
  },
};

function validateCitations(output: AuditTransparencyOutput, input: AuditInput): string[] {
  const problems: string[] = [];
  if (output.caseReference !== input.caseReference || output.asOf !== input.asOf) problems.push("case or as-of scope does not match evidence");
  const entries = new Map(input.entries.map((entry) => [entry.entryId, entry.fields]));
  for (const citation of [...output.summary, ...output.anomalies.map((anomaly) => anomaly.citation)]) {
    const fields = entries.get(citation.entryId);
    if (!fields || !Object.hasOwn(fields, citation.field) || fields[citation.field] !== citation.value) {
      problems.push(`citation does not match stored evidence: ${citation.entryId}/${citation.field}`);
    }
  }
  for (const { kind, citation } of output.anomalies) {
    const supported = kind === "blocked-action"
      ? citation.entryId.startsWith("case-event:") && citation.field === "event_type" && citation.value === "policy-action-blocked"
      : kind === "failed-agent-run"
        ? citation.entryId.startsWith("agent-run:") && citation.field === "status" && citation.value === "failed"
        : citation.entryId.startsWith("agent-run:") && citation.field === "served_model_verified" && citation.value === "false";
    if (!supported) problems.push(`anomaly is not supported by its citation: ${kind}`);
  }
  return problems;
}

export const auditTransparencyAgent: AgentDefinition<AuditInput, AuditTransparencyOutput> = {
  agentId: "audit-transparency",
  agentVersion: "audit-transparency@1.0.0",
  instructions: "Select important recorded facts for a transparency summary and flag supported potential anomalies. " +
    "Return JSON only. Every claim is an extractive citation: copy entryId, field and value exactly from the input. " +
    "Do not invent prose, entries, facts, legal conclusions, approval or qualification. A blocked-action cites " +
    "case-event event_type=policy-action-blocked; a failed-agent-run cites agent-run status=failed; " +
    "an unverified-model cites agent-run served_model_verified=false. These are review signals, not findings of wrongdoing. " +
    "Copy caseReference and asOf. Integrity and completeness are unknown; absence of an anomaly proves nothing. " +
    "Never alter source records. Only propose publication to authorised internal staff; a human must approve it.",
  permittedActions: ["publish-audit-transparency"],
  outputSchema: {
    type: "object", additionalProperties: false,
    required: ["caseReference", "asOf", "integrity", "completeness", "summary", "anomalies"],
    properties: {
      caseReference: { type: "string", minLength: 1 }, asOf: { type: "string", minLength: 1 },
      integrity: { const: "unknown" }, completeness: { const: "unknown" },
      summary: { type: "array", minItems: 1, maxItems: 100, items: citationSchema },
      anomalies: { type: "array", maxItems: 100, items: {
        type: "object", additionalProperties: false, required: ["kind", "citation"],
        properties: {
          kind: { enum: ["blocked-action", "failed-agent-run", "unverified-model"] }, citation: citationSchema,
        },
      } },
    },
  },
  renderInput: (input) => JSON.stringify(input),
  validateOutput: validateCitations,
  proposeActions: (output) => [{
    action: "publish-audit-transparency", summary: "Publish a cited, human-reviewed internal transparency summary",
    payload: output,
  }],
};

export function runAuditTransparency(context: AgentRunContext) {
  const input = context.requesterAuthorised
    ? readAuditEvidence(context.db, context.caseReference)
    : { caseReference: context.caseReference, asOf: new Date().toISOString(), entries: [] };
  return runAgent(auditTransparencyAgent, input, context);
}

export async function publishAuditTransparency(db: DatabaseSync, request: {
  runId: string; caseReference: string; publishedBy: string; authorised: boolean;
}): Promise<ApplyResult> {
  if (!request.authorised || isAgentActor(request.publishedBy)) return { status: "blocked", reason: "publisher-not-authorised" };
  const row = db.prepare("SELECT case_reference, agent_id, output_json FROM agent_runs WHERE run_id = ?").get(request.runId);
  if (!row) return { status: "blocked", reason: "unknown-run" };
  if (row.case_reference !== request.caseReference || row.agent_id !== auditTransparencyAgent.agentId) {
    return { status: "blocked", reason: "run-scope-mismatch" };
  }
  const output: unknown = row.output_json === null ? null : JSON.parse(String(row.output_json));
  if (validateAgainstSchema(output, auditTransparencyAgent.outputSchema).length) return { status: "blocked", reason: "invalid-output" };
  const report = output as AuditTransparencyOutput;
  if (validateCitations(report, readAuditEvidence(db, request.caseReference, report.asOf)).length) {
    return { status: "blocked", reason: "invalid-citations" };
  }
  return applyProposal(db, {
    runId: request.runId, appliedBy: request.publishedBy,
    apply: (_proposals, output) => {
      db.prepare("INSERT INTO audit_transparency_publications VALUES (?, ?, ?, ?, ?)").run(
        request.runId, request.caseReference, request.publishedBy, new Date().toISOString(), JSON.stringify(output),
      );
    },
  });
}

export function readAuditPublications(db: DatabaseSync, caseReference: string) {
  return db.prepare(`SELECT run_id, published_by, published_at, output_json FROM audit_transparency_publications
    WHERE case_reference = ? ORDER BY published_at, run_id`).all(caseReference).map((row) => ({
    runId: String(row.run_id), publishedBy: String(row.published_by), publishedAt: String(row.published_at),
    output: JSON.parse(String(row.output_json)) as AuditTransparencyOutput,
  }));
}
