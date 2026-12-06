import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { InferenceClient } from "../agent-runtime/inference.ts";
import { decideProposal, type AgentPartitionScope } from "../agent-runtime/runtime.ts";
import { auditTransparencyAgent, publishAuditTransparency, readAuditPublications, runAuditTransparency } from "../agents/audit-transparency.ts";

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function form(req: IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10000) throw new Error("Request too large");
  }
  return new URLSearchParams(body);
}

export async function handleAuditAgent(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string,
  authority: (user: string, caseReference: string) => { read: boolean; approve: boolean },
  inference: InferenceClient,
  casePartition?: AgentPartitionScope,
): Promise<boolean> {
  const route = /^\/cases\/([A-Za-z0-9-]+)\/audit-agent(?:\/([A-Za-z0-9-]+)\/(decision|publish))?$/.exec(url.pathname);
  if (!route) return false;
  const [, caseReference, runId, action] = route;
  const access = authority(user, caseReference);
  if (!access.read || (req.method === "POST" && !access.approve)) {
    json(res, 403, { status: "denied" });
    return true;
  }
  if (!db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(caseReference)) {
    json(res, 404, { status: "case-not-found" });
    return true;
  }
  if (req.method === "GET" && !runId) {
    const runs = db.prepare(`SELECT run_id, status, reason, output_hash, output_json FROM agent_runs
      WHERE case_reference = ? AND agent_id = ? ORDER BY started_at, run_id`).all(caseReference, auditTransparencyAgent.agentId);
    json(res, 200, {
      scope: caseReference, audience: "authorised-internal-staff",
      publications: readAuditPublications(db, caseReference),
      runs: runs.map((row) => ({
        runId: row.run_id, status: row.status, reason: row.reason, outputHash: row.output_hash,
        output: ["proposed", "approved", "applied", "rejected"].includes(String(row.status))
          ? JSON.parse(String(row.output_json)) : null,
      })),
    });
    return true;
  }
  if (req.method !== "POST") {
    json(res, 405, { status: "method-not-allowed" });
    return true;
  }
  if (!runId) {
    const result = await runAuditTransparency({
      db, caseReference, requestedBy: user, requesterAuthorised: access.approve, inference, casePartition,
    });
    json(res, result.status === "proposed" ? 201 : 409, result);
    return true;
  }
  if (!db.prepare("SELECT 1 FROM agent_runs WHERE run_id = ? AND case_reference = ? AND agent_id = ?")
    .get(runId, caseReference, auditTransparencyAgent.agentId)) {
    json(res, 404, { status: "run-not-found" });
    return true;
  }
  if (action === "decision") {
    const values = await form(req);
    const decision = values.get("decision");
    if (decision !== "approved" && decision !== "rejected") {
      json(res, 400, { status: "invalid-decision" });
      return true;
    }
    const result = decideProposal(db, {
      runId, decidedBy: user, authorised: access.approve, decision,
      outputHash: values.get("output_hash"), note: values.get("note") ?? undefined,
    });
    json(res, result.status === "recorded" ? 200 : 409, result);
  } else {
    const result = await publishAuditTransparency(db, {
      runId, caseReference, publishedBy: user, authorised: access.approve, casePartition,
    });
    json(res, result.status === "applied" ? 201 : 409, result);
  }
  return true;
}
