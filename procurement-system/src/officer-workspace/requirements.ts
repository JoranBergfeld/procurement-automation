import { BASE_STYLE } from "./style.ts";
import type { DatabaseSync } from "node:sqlite";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { InferenceClient } from "../agent-runtime/inference.ts";
import { requirementStructuringAgent, type RequirementOutput } from "../agents/requirements.ts";
import { applyProposal, decideProposal, isAgentActor, runAgent, type AgentPartitionScope, type AgentRunContext, type ApplyResult } from "../agent-runtime/runtime.ts";
import { validateAgainstSchema } from "../agent-runtime/schema.ts";
import { noticeContext, noticeContextHash, noticeContexts } from "./notice-validation.ts";
import { initRequirementVersioning, requirementDraftAuthor, requirementVersionId } from "./requirement-versioning.ts";

type Snapshot = { requirementVersion: string | null; noticeVersion: number; published: boolean };

export function initRequirements(db: DatabaseSync): void {
  initRequirementVersioning(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS requirement_proposal_inputs (
      run_id TEXT PRIMARY KEY REFERENCES agent_runs(run_id), case_reference TEXT NOT NULL REFERENCES cases(reference),
      requirement_version TEXT, notice_version INTEGER NOT NULL, validation_context TEXT NOT NULL, validation_context_hash TEXT
    );
    CREATE TABLE IF NOT EXISTS structured_requirements (
      version_id TEXT PRIMARY KEY REFERENCES versions(id), description TEXT NOT NULL,
      uncertainties_json TEXT NOT NULL, run_id TEXT NOT NULL REFERENCES agent_runs(run_id)
    );
    CREATE TABLE IF NOT EXISTS manual_requirement_descriptions (
      version_id TEXT PRIMARY KEY REFERENCES versions(id), description TEXT NOT NULL
    );
  `);
  const columns = db.prepare("PRAGMA table_info(requirement_proposal_inputs)").all();
  if (!columns.some((column) => column.name === "validation_context_hash")) {
    db.exec("ALTER TABLE requirement_proposal_inputs ADD COLUMN validation_context_hash TEXT");
  }
}

function snapshot(db: DatabaseSync, reference: string): Snapshot {
  const version = db.prepare("SELECT id FROM versions WHERE case_reference = ? ORDER BY number DESC LIMIT 1")
    .get(reference) as { id: string } | undefined;
  const notice = db.prepare("SELECT version, published FROM notices WHERE case_reference = ?")
    .get(reference) as { version: number; published: number } | undefined;
  return { requirementVersion: version?.id ?? null, noticeVersion: notice?.version ?? 0, published: Boolean(notice?.published) };
}

export async function proposeRequirements(context: AgentRunContext, validationContext: string) {
  const item = context.db.prepare("SELECT need FROM cases WHERE reference = ?").get(context.caseReference) as { need: string } | undefined;
  if (!item) throw new Error("Case not found");
  const before = snapshot(context.db, context.caseReference);
  if (before.published) throw new Error("Published requirements are locked; a formal amendment is required");
  const validationFacts = noticeContext(context.db, validationContext);
  const run = await runAgent(requirementStructuringAgent, {
    need: item.need, caseReference: context.caseReference, validationContext, validationFacts,
  }, context);
  context.db.prepare(`INSERT INTO requirement_proposal_inputs
    (run_id, case_reference, requirement_version, notice_version, validation_context, validation_context_hash)
    VALUES (?, ?, ?, ?, ?, ?)`)
    .run(run.runId, context.caseReference, before.requirementVersion, before.noticeVersion, validationContext, noticeContextHash(validationFacts));
  return run;
}

function checkedOutput(output: unknown): RequirementOutput {
  const problems = validateAgainstSchema(output, requirementStructuringAgent.outputSchema);
  if (problems.length) throw new Error("Stored requirement proposal is invalid");
  return output as RequirementOutput;
}

export async function applyRequirementProposal(db: DatabaseSync, request: {
  runId: string; caseReference: string; appliedBy: string; authorised: boolean;
  casePartition?: AgentPartitionScope;
}): Promise<ApplyResult> {
  if (!request.authorised || isAgentActor(request.appliedBy)) return { status: "blocked", reason: "applier-not-authorised" };
  const input = db.prepare(`SELECT * FROM requirement_proposal_inputs WHERE run_id = ? AND case_reference = ?`)
    .get(request.runId, request.caseReference) as {
      requirement_version: string | null; notice_version: number; validation_context: string; validation_context_hash: string | null;
    } | undefined;
  if (!input) return { status: "blocked", reason: "unknown-requirement-run" };
  const run = db.prepare("SELECT status FROM agent_runs WHERE run_id = ?").get(request.runId) as { status: string };
  if (run.status === "applied") return { status: "blocked", reason: "already-applied" };
  const before = snapshot(db, request.caseReference);
  if (before.published) return { status: "blocked", reason: "published-requirements-locked" };
  if (before.requirementVersion !== input.requirement_version || before.noticeVersion !== input.notice_version) {
    return { status: "blocked", reason: "stale-draft" };
  }
  if (!input.validation_context_hash ||
      noticeContextHash(noticeContext(db, input.validation_context)) !== input.validation_context_hash) {
    return { status: "blocked", reason: "validation-context-changed" };
  }

  return applyProposal(db, {
    runId: request.runId, appliedBy: request.appliedBy, casePartition: request.casePartition,
    apply: (_proposals, output) => {
      const draft = checkedOutput(output);
      const current = db.prepare("SELECT number FROM versions WHERE id = ?").get(input.requirement_version ?? "") as { number: number } | undefined;
      const number = (current?.number ?? 0) + 1;
      const id = requirementVersionId(db, request.caseReference, number);
      const author = requirementDraftAuthor(db, request.caseReference);
      const now = new Date().toISOString();
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("INSERT INTO versions VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(id, request.caseReference, number, draft.requirement.quantity, author, input.requirement_version, now);
        db.prepare("INSERT INTO structured_requirements VALUES (?, ?, ?, ?)")
          .run(id, draft.requirement.description, JSON.stringify(draft.uncertainties), request.runId);
        db.prepare(`INSERT INTO notices (case_reference, version, title, context, requirements_version) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(case_reference) DO UPDATE SET version=excluded.version, title=excluded.title,
            context=excluded.context, requirements_version=excluded.requirements_version`)
          .run(request.caseReference, input.notice_version + 1, draft.notice.title, input.validation_context, id);
        db.prepare("INSERT INTO notice_events (case_reference, version, type, actor, details, created_at) VALUES (?, ?, ?, ?, ?, ?)")
          .run(request.caseReference, input.notice_version + 1, "agent-draft-applied", request.appliedBy,
            JSON.stringify({ run_id: request.runId, requirements_version: id, author_id: author }), now);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  });
}

function escape(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]!);
}

export async function handleRequirementAgent(db: DatabaseSync, req: IncomingMessage, res: ServerResponse, options: {
  caseReference: string; user: string; canEdit: boolean; canApprove: boolean; inference: InferenceClient;
  casePartition?: AgentPartitionScope;
}, operation: string): Promise<void> {
  const path = `/cases/${options.caseReference}/requirements-agent`;
  const send = (status: number, content: string) => {
    res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8">${BASE_STYLE}<title>Requirement Structuring agent</title></head>
      <body><h1>Requirement Structuring agent (L2)</h1><p>Synthetic local draft only; not official publication or legal assurance. A proposal is offered only when its notice passes
      local validation with the pinned eForms SDK; that is not TED approval or proof of legal compliance.</p>
      <p>Agents propose; humans approve. Accepting a proposal does not approve requirements or publication.</p>
      ${content}<p><a href="/cases/${options.caseReference}">Back to case</a></p></body></html>`);
  };
  const redirect = () => { res.writeHead(303, { location: path }); res.end(); };
  if (!db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(options.caseReference)) return send(404, "Case not found.");
  if (req.method === "GET" && !operation) {
    const runs = db.prepare(`SELECT run_id, status, output_hash, output_json, problems_json FROM agent_runs
      WHERE case_reference = ? AND agent_id = ? ORDER BY started_at DESC, rowid DESC`)
      .all(options.caseReference, requirementStructuringAgent.agentId);
    return send(200, `${options.canEdit ? `<form method="post" action="${path}/propose">
      <label>Validation context <select name="context"><option value="missing">Missing (inconclusive)</option>
      ${Object.entries(noticeContexts(db)).map(([id, context]) => `<option value="${escape(id)}">${escape(context.label)}</option>`).join("")}</select></label>
      <button>Request model-driven proposal</button></form>` : ""}
      ${runs.map((run) => `<article><h2>Run ${escape(run.run_id)}: ${escape(run.status)}</h2>
        ${run.output_json ? `<pre>${escape(run.output_json)}</pre>` : ""}
        <p>Problems: ${escape(run.problems_json)}</p>
        ${options.canApprove && run.status === "proposed" ? `<form method="post" action="${path}/approve">
          <input type="hidden" name="run_id" value="${escape(run.run_id)}">
          <input type="hidden" name="output_hash" value="${escape(run.output_hash)}">
          <button>Accept this proposal for draft preparation</button></form>
          <form method="post" action="${path}/reject"><input type="hidden" name="run_id" value="${escape(run.run_id)}">
          <input type="hidden" name="output_hash" value="${escape(run.output_hash)}"><button>Reject proposal</button></form>` : ""}
        ${options.canApprove && run.status === "approved" ? `<form method="post" action="${path}/apply">
          <input type="hidden" name="run_id" value="${escape(run.run_id)}"><button>Apply accepted proposal as unapproved drafts</button></form>` : ""}
        </article>`).join("")}`);
  }
  if (req.method !== "POST" || !["propose", "approve", "reject", "apply"].includes(operation)) return send(405, "Method not allowed.");
  if (operation === "propose" ? !options.canEdit : !options.canApprove) return send(403, "No current authority for this action.");
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10000) return send(413, "Request too large.");
  }
  const values = new URLSearchParams(body);
  if (operation === "propose") {
    const context = values.get("context") ?? "missing";
    if (context !== "missing" && !noticeContext(db, context)) return send(400, "Invalid validation context.");
    if (snapshot(db, options.caseReference).published) return send(409, "Published requirements are locked.");
    await proposeRequirements({
      db, caseReference: options.caseReference, requestedBy: options.user, requesterAuthorised: options.canEdit,
      inference: options.inference, casePartition: options.casePartition,
    }, context);
    return redirect();
  }
  const runId = values.get("run_id") ?? "";
  if (!db.prepare("SELECT 1 FROM requirement_proposal_inputs WHERE run_id = ? AND case_reference = ?").get(runId, options.caseReference)) {
    return send(404, "No requirement proposal on this case.");
  }
  if (operation === "apply") {
    const applied = await applyRequirementProposal(db, {
      runId, caseReference: options.caseReference, appliedBy: options.user, authorised: options.canApprove,
      casePartition: options.casePartition,
    });
    if (applied.status !== "applied") return send(409, escape(applied.reason));
  } else {
    const decision = decideProposal(db, {
      runId, decidedBy: options.user, authorised: options.canApprove,
      decision: operation === "approve" ? "approved" : "rejected", outputHash: values.get("output_hash"),
    });
    if (decision.status !== "recorded") return send(409, escape(decision.reason));
  }
  return redirect();
}
