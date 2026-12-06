import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { InferenceClient } from "../agent-runtime/inference.ts";
import { decideProposal, qualificationAttemptFromRun } from "../agent-runtime/runtime.ts";
import { applyBuyerClarification, buyerClarificationAgent, draftBuyerClarification } from "../agents/buyer-clarification.ts";
import { canManageClarifications } from "./clarifications.ts";

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

export async function handleBuyerClarification(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string | undefined, inference: InferenceClient,
): Promise<boolean> {
  const match = /^\/cases\/([A-Za-z0-9-]+)\/clarification-agent$/.exec(url.pathname);
  if (!match) return false;
  if (!user || !canManageClarifications(db, match[1], user)) {
    json(res, 403, { status: "denied" });
    return true;
  }
  const caseReference = match[1];
  if (req.method === "GET") {
    const rows = db.prepare(`SELECT run_id, status, reason, output_hash, output_json FROM agent_runs
      WHERE case_reference = ? AND agent_id = ? ORDER BY started_at, run_id`)
      .all(caseReference, buyerClarificationAgent.agentId) as {
        run_id: string; status: string; reason: string | null; output_hash: string | null; output_json: string | null;
      }[];
    json(res, 200, { runs: rows.map(row => ({
      runId: row.run_id, status: row.status, reason: row.reason, outputHash: row.output_hash,
      output: row.output_json === null ? null : JSON.parse(row.output_json),
    })) });
    return true;
  }
  if (req.method !== "POST") {
    json(res, 405, { status: "method-not-allowed" });
    return true;
  }
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10000) {
      json(res, 413, { status: "request-too-large" });
      return true;
    }
  }
  const values = new URLSearchParams(body);
  const operation = values.get("operation");
  if (operation === "draft") {
    const result = await draftBuyerClarification({
      db, caseReference, questionId: values.get("question_id") ?? "", requestedBy: user, inference,
    });
    json(res, result.status === "proposed" ? 201 : result.status === "failed" && result.reason === "model-unavailable" ? 503 : 409, result);
    return true;
  }
  if (!["approve", "reject", "apply", "qualification"].includes(operation ?? "")) {
    json(res, 400, { status: "invalid-operation" });
    return true;
  }
  const runId = values.get("run_id") ?? "";
  const run = db.prepare("SELECT 1 FROM agent_runs WHERE run_id = ? AND case_reference = ? AND agent_id = ?")
    .get(runId, caseReference, buyerClarificationAgent.agentId);
  if (!run) {
    json(res, 404, { status: "unknown-run" });
    return true;
  }
  if (operation === "qualification") {
    const caseId = values.get("scenario_id");
    const path = values.get("path");
    const contractHash = values.get("contract_hash") ?? "";
    if (!caseId || !["NEG-001", "NEG-002"].includes(caseId) || !["scripted", "synthetic"].includes(path ?? "") ||
        !/^[a-f0-9]{64}$/.test(contractHash)) {
      json(res, 400, { status: "invalid-scenario-binding" });
      return true;
    }
    json(res, 200, qualificationAttemptFromRun(db, runId, {
      caseId, path: path as "scripted" | "synthetic", contractHash,
    }));
  } else if (operation === "apply") {
    const result = await applyBuyerClarification(db, { caseReference, runId, appliedBy: user });
    json(res, result.status === "applied" ? 200 : 409, result);
  } else {
    const result = decideProposal(db, { runId, decidedBy: user, authorised: true,
      decision: operation === "approve" ? "approved" : "rejected", outputHash: values.get("output_hash"),
      note: values.get("note") ?? undefined });
    json(res, result.status === "recorded" ? 200 : 409, result);
  }
  return true;
}
