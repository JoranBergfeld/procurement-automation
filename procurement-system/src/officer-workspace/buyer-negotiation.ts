import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { InferenceClient } from "../agent-runtime/inference.ts";
import { decideProposal, qualificationAttemptFromRun, type ProposedAction } from "../agent-runtime/runtime.ts";
import {
  applyBuyerNegotiation, buyerNegotiationAgent, draftBuyerNegotiation, type NegotiationProposalPayload,
} from "../agents/buyer-negotiation.ts";
import { messageHash, negotiationCasePattern, negotiationOfficerAllowed } from "./negotiation.ts";

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

const messageOf = (proposals: ProposedAction[]) => (proposals[0]?.payload as NegotiationProposalPayload | undefined)?.message;

// Officer review surface for the Buyer agent's negotiation drafts. The officer approves the exact model output and
// the exact supplier-facing message; nothing is sent until an approved run is applied.
export async function handleBuyerNegotiation(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string | undefined, inference: InferenceClient,
): Promise<boolean> {
  const match = new RegExp(`^/cases/${negotiationCasePattern}/negotiation-agent$`).exec(url.pathname);
  if (!match) return false;
  if (!user || !negotiationOfficerAllowed(db, user, match[1])) {
    json(res, 403, { status: "denied" });
    return true;
  }
  const caseReference = match[1];
  if (req.method === "GET") {
    const rows = db.prepare(`SELECT run_id, status, reason, output_hash, output_json, proposals_json FROM agent_runs
      WHERE case_reference = ? AND agent_id = ? ORDER BY started_at, run_id`)
      .all(caseReference, buyerNegotiationAgent.agentId) as {
        run_id: string; status: string; reason: string | null; output_hash: string | null; output_json: string | null; proposals_json: string;
      }[];
    json(res, 200, { runs: rows.map((row) => {
      const message = messageOf(JSON.parse(row.proposals_json) as ProposedAction[]);
      return { runId: row.run_id, status: row.status, reason: row.reason, outputHash: row.output_hash,
        output: row.output_json === null ? null : JSON.parse(row.output_json),
        message: message ?? null, messageHash: message ? messageHash(message) : null };
    }) });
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
    const result = await draftBuyerNegotiation({ db, caseReference, term: values.get("term") ?? "",
      objective: (values.get("objective") ?? "").slice(0, 1000), requestedBy: user, inference });
    const message = result.status === "proposed" ? messageOf(result.proposals) : undefined;
    json(res, result.status === "proposed" ? 201 : result.status === "failed" && result.reason === "model-unavailable" ? 503 : 409,
      message ? { ...result, message, messageHash: messageHash(message) } : result);
    return true;
  }
  if (!["approve", "reject", "apply", "qualification"].includes(operation ?? "")) {
    json(res, 400, { status: "invalid-operation" });
    return true;
  }
  const runId = values.get("run_id") ?? "";
  const run = db.prepare("SELECT proposals_json FROM agent_runs WHERE run_id = ? AND case_reference = ? AND agent_id = ?")
    .get(runId, caseReference, buyerNegotiationAgent.agentId) as { proposals_json: string } | undefined;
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
    json(res, 200, qualificationAttemptFromRun(db, runId, { caseId, path: path as "scripted" | "synthetic", contractHash }));
  } else if (operation === "apply") {
    const result = await applyBuyerNegotiation(db, { caseReference, runId, appliedBy: user });
    json(res, result.status === "applied" ? 200 : 409, result);
  } else {
    const message = messageOf(JSON.parse(run.proposals_json) as ProposedAction[]);
    if (operation === "approve" && (!message || values.get("message_hash") !== messageHash(message))) {
      json(res, 409, { status: "rejected", reason: "stale-message-hash" });
      return true;
    }
    const result = decideProposal(db, { runId, decidedBy: user, authorised: true,
      decision: operation === "approve" ? "approved" : "rejected", outputHash: values.get("output_hash"),
      note: values.get("note") ?? undefined });
    json(res, result.status === "recorded" ? 200 : 409, result);
  }
  return true;
}
