import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";

// Each role has two fictional holders, so that one can act while the other only looks on.
const administrators = new Set(["ops-admin-001", "ops001-pause-administrator"]);
const reviewers = new Set(["ops-reviewer-001", "ops001-procurement-reviewer"]);
const operators = new Set([...administrators, ...reviewers]);
const auditScopes: Record<string, string> = {
  "ops-auditor-001": "OPS-001",
  "ops-auditor-002": "OPS-002",
};
const traceScopes: Record<string, string> = {
  "ops-trace-reader-001": "OPS-001",
  "ops-trace-reader-002": "OPS-002",
};
const kpiScopes: Record<string, string> = {
  "ops-kpi-reader-001": "OPS-001",
  "ops-kpi-reader-002": "OPS-002",
};
const supplierAssignments: Record<string, string> = {
  "ops-supplier-ops001-work-resume": "ops001-work-resume",
  "ops-supplier-ops001-work-cancel": "ops001-work-cancel",
  "ops-supplier-ops002-paused-work": "ops002-paused-work",
};

function escape(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]!);
}

function send(res: ServerResponse, status: number, body: string, type = "text/html; charset=utf-8"): boolean {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(body);
  return true;
}

function json(res: ServerResponse, status: number, data: unknown): boolean {
  return send(res, status, JSON.stringify(data), "application/json; charset=utf-8");
}

function page(title: string, content: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(title)}</title></head>
  <body><header>Synthetic procurement workspace — local demonstration only</header>
  <main><h1>${escape(title)}</h1>${content}</main></body></html>`;
}

async function form(req: IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10_000) throw new Error("Request too large");
  }
  return new URLSearchParams(body);
}

function recordTrace(db: DatabaseSync, incident: string, operation: string, result: string): void {
  db.prepare("INSERT INTO incident_traces (incident_id, operation, result, occurred_at) VALUES (?, ?, ?, ?)")
    .run(incident, operation, result, new Date().toISOString());
}

function recordAudit(
  db: DatabaseSync, incident: string, work: string | null, actor: string, role: string,
  action: string, result: string, reason: string | null, outcome: string | null,
): void {
  db.prepare(`INSERT INTO incident_audit
    (incident_id, work_id, actor, actor_role, action, result, reason, outcome, authority, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(incident, work, actor, role, action, result, reason, outcome,
      result === "authorised" ? "authorised" : result === "denied" ? "denied" : "not-applicable",
      new Date().toISOString());
}

function gatewayDeliver(db: DatabaseSync, work: string, state: string, failed: boolean): void {
  const assignment = db.prepare("SELECT incident_id, supplier_identity FROM incident_work WHERE id = ?").get(work) as {
    incident_id: string; supplier_identity: string;
  } | undefined;
  if (!assignment) throw new Error("Unknown synthetic work item");
  const result = failed ? "failed" : "delivered";
  db.prepare(`INSERT INTO incident_notifications (incident_id, work_id, recipient, state, delivery_status, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run(assignment.incident_id, work, assignment.supplier_identity, state, result, new Date().toISOString());
  recordTrace(db, assignment.incident_id, "supplier-notification", result);
  if (failed) recordAudit(db, assignment.incident_id, work, "ops-gateway-001", "project-gateway",
    "supplier-notification", "failed", null, state);
}

function statusRedirect(res: ServerResponse, location: string): boolean {
  res.writeHead(303, { location, "cache-control": "no-store" });
  res.end();
  return true;
}

function denial(db: DatabaseSync, res: ServerResponse, incident: string, work: string | null, user: string, action: string): boolean {
  const role = administrators.has(user) ? "platform-administrator" : "unauthorised-operator";
  recordAudit(db, incident, work, user, role, action, "denied", null, null);
  recordTrace(db, incident, action, "denied");
  return send(res, 403, page("Denied", "This mock identity is not authorised for that action."));
}

export function initOperations(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS incident_work (
      id TEXT PRIMARY KEY, incident_id TEXT NOT NULL, supplier_identity TEXT NOT NULL,
      state TEXT NOT NULL, original_deadline TEXT NOT NULL, current_deadline TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS incident_escalations (
      incident_id TEXT PRIMARY KEY, status TEXT NOT NULL, reason TEXT NOT NULL,
      responsible_role TEXT NOT NULL, blocking_scope TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS incident_audit (
      id INTEGER PRIMARY KEY, incident_id TEXT NOT NULL, work_id TEXT, actor TEXT NOT NULL,
      actor_role TEXT NOT NULL, action TEXT NOT NULL, result TEXT NOT NULL, reason TEXT,
      outcome TEXT, authority TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS incident_traces (
      id INTEGER PRIMARY KEY, incident_id TEXT NOT NULL, operation TEXT NOT NULL,
      result TEXT NOT NULL, occurred_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS incident_notifications (
      id INTEGER PRIMARY KEY, incident_id TEXT NOT NULL, work_id TEXT NOT NULL,
      recipient TEXT NOT NULL, state TEXT NOT NULL, delivery_status TEXT NOT NULL, created_at TEXT NOT NULL
    );
  `);
  const insert = db.prepare(`INSERT OR IGNORE INTO incident_work
    (id, incident_id, supplier_identity, state, original_deadline, current_deadline) VALUES (?, ?, ?, ?, ?, ?)`);
  const deadline = "2031-04-15T12:00:00Z";
  insert.run("ops001-work-resume", "OPS-001", "ops-supplier-ops001-work-resume", "in_progress", deadline, deadline);
  insert.run("ops001-work-cancel", "OPS-001", "ops-supplier-ops001-work-cancel", "in_progress", deadline, deadline);
  insert.run("ops001-work-unrelated", "OPS-001", "ops-supplier-ops001-work-resume", "in_progress", deadline, deadline);
  insert.run("ops002-paused-work", "OPS-002", "ops-supplier-ops002-paused-work", "paused", deadline, deadline);
  const seeded = db.prepare("SELECT 1 FROM incident_audit WHERE incident_id = 'OPS-002'").get();
  if (!seeded) {
    recordAudit(db, "OPS-002", "ops002-paused-work", "ops-admin-002", "platform-administrator",
      "pause", "authorised", "Synthetic work paused before the unauthorised-resolution exercise.", null);
  }
}

export async function handleOperations(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string,
): Promise<boolean> {
  const incidentPage = /^\/operations\/incidents\/(OPS-00[12])$/.exec(url.pathname);
  const escalationRecord = /^\/operations\/incidents\/(OPS-00[12])\/escalation$/.exec(url.pathname);
  const pause = /^\/operations\/incidents\/(OPS-00[12])\/pause$/.exec(url.pathname);
  const resolve = /^\/operations\/work\/([a-z0-9-]+)\/resolve$/.exec(url.pathname);
  const retry = /^\/operations\/work\/([a-z0-9-]+)\/notifications\/retry$/.exec(url.pathname);
  const supplier = /^\/supplier\/operations\/([a-z0-9-]+)$/.exec(url.pathname);
  const gateway = /^\/gateway\/operations\/([a-z0-9-]+)$/.exec(url.pathname);
  const audit = /^\/operations\/audit\/(OPS-00[12])$/.exec(url.pathname);
  const traces = /^\/operations\/traces\/(OPS-00[12])$/.exec(url.pathname);
  const kpis = /^\/operations\/kpis\/(OPS-00[12])$/.exec(url.pathname);

  if (req.method === "GET" && incidentPage) {
    if (!operators.has(user)) return send(res, 403, page("Denied", "Restricted operator control."));
    const incident = incidentPage[1];
    const work = db.prepare("SELECT id, state, current_deadline FROM incident_work WHERE incident_id = ? ORDER BY id").all(incident) as {
      id: string; state: string; current_deadline: string;
    }[];
    const escalation = db.prepare("SELECT status, reason, responsible_role, blocking_scope FROM incident_escalations WHERE incident_id = ?").get(incident) as {
      status: string; reason: string; responsible_role: string; blocking_scope: string;
    } | undefined;
    const failures = db.prepare(`SELECT notification.work_id FROM incident_notifications notification
      WHERE notification.incident_id = ? AND notification.delivery_status = 'failed'
      AND NOT EXISTS (SELECT 1 FROM incident_notifications newer
        WHERE newer.work_id = notification.work_id AND newer.id > notification.id)
      ORDER BY notification.id`).all(incident) as { work_id: string }[];
    const adminControls = administrators.has(user) && incident === "OPS-001"
      ? `<form method="post" action="/operations/incidents/${incident}/pause">
        <label>Recorded operational reason <input name="reason" required maxlength="500"></label><button>Pause affected work and escalate</button></form>` : "";
    const reviewerControls = reviewers.has(user) && escalation
      ? work.filter((item) => item.state === "paused").map((item) => `<form method="post" action="/operations/work/${item.id}/resolve">
        <label>Resolution reason <input name="reason" required maxlength="500"></label>
        <button name="outcome" value="proceed">Authorise resume</button>
        <button name="outcome" value="stop">Authorise cancellation</button></form>`).join("") : "";
    const failed = failures.map(({ work_id }) => `<li>${escape(work_id)}: notification failed
      <form method="post" action="/operations/work/${escape(work_id)}/notifications/retry"><button>Retry supplier notification</button></form></li>`).join("");
    const workList = work.map((item) => `<li>${escape(item.id)} — ${escape(item.state)} — deadline ${escape(item.current_deadline)}</li>`).join("");
    const esc = escalation ? `<p>Escalation: ${escape(escalation.status)}; responsible role: ${escape(escalation.responsible_role)}; reason: ${escape(escalation.reason)}</p>` : "";
    return send(res, 200, page(`Incident ${incident}`, `${esc}<ul>${workList}</ul>
      ${failed ? `<h2>Response / recovery failures</h2><ul>${failed}</ul>` : ""}
      ${adminControls}${reviewerControls}`));
  }

  if (req.method === "GET" && escalationRecord) {
    if (!operators.has(user)) return json(res, 403, { status: "denied" });
    const incident = escalationRecord[1];
    const escalation = db.prepare("SELECT status, reason, responsible_role, blocking_scope FROM incident_escalations WHERE incident_id = ?").get(incident) as {
      status: string; reason: string; responsible_role: string; blocking_scope: string;
    } | undefined;
    const routed = escalation && { reason: escalation.reason, responsible_role: escalation.responsible_role, blocking_scope: JSON.parse(escalation.blocking_scope) };
    // The record as it stood after each recorded change: opened by the pause, resolved by the last authorised outcome.
    const changes = db.prepare(`SELECT action, created_at FROM incident_audit WHERE incident_id = ? AND work_id IS NULL
      AND result = 'authorised' AND action IN ('pause', 'escalation-resolved') ORDER BY id`).all(incident) as { action: string; created_at: string }[];
    return json(res, 200, {
      synthetic_only: true, incident, escalation: routed ? { status: escalation.status, ...routed } : null,
      history: routed ? changes.map((change) => ({ status: change.action === "pause" ? "Open" : "Resolved", recorded_at: change.created_at, ...routed })) : [],
    });
  }

  if (req.method === "POST" && pause) {
    const incident = pause[1];
    if (!administrators.has(user)) return denial(db, res, incident, null, user, "pause");
    const values = await form(req);
    const reason = values.get("reason")?.trim() ?? "";
    if (incident !== "OPS-001" || reason.length < 10 || reason.length > 500) {
      return send(res, 400, page("Invalid input", "A recorded reason and an available synthetic incident are required."));
    }
    if (db.prepare("SELECT 1 FROM incident_escalations WHERE incident_id = ?").get(incident)) {
      return send(res, 409, page("Conflict", "This incident already has an escalation."));
    }
    const scope = ["ops001-work-resume", "ops001-work-cancel"];
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(`INSERT INTO incident_escalations VALUES (?, 'Open', ?, 'procurement-reviewer', ?, ?)`)
        .run(incident, reason, JSON.stringify(scope), new Date().toISOString());
      recordAudit(db, incident, null, user, "platform-administrator", "pause", "authorised", reason, null);
      for (const work of scope) {
        db.prepare("UPDATE incident_work SET state = 'paused' WHERE id = ? AND state = 'in_progress'").run(work);
        recordAudit(db, incident, work, user, "platform-administrator", "work-state", "authorised", reason, "paused");
        gatewayDeliver(db, work, "paused", false);
      }
      recordTrace(db, incident, "pause", "succeeded");
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return statusRedirect(res, `/operations/incidents/${incident}`);
  }

  if (req.method === "POST" && resolve) {
    const workId = resolve[1];
    const work = db.prepare("SELECT incident_id, state FROM incident_work WHERE id = ?").get(workId) as {
      incident_id: string; state: string;
    } | undefined;
    if (!work) return send(res, 404, page("Not found", "Synthetic work item not found."));
    const values = await form(req);
    const outcome = values.get("outcome");
    // A refused attempt is recorded as what it tried to do: resume the work or cancel it.
    if (!reviewers.has(user)) {
      return denial(db, res, work.incident_id, workId, user, outcome === "proceed" ? "resume" : outcome === "stop" ? "cancel" : "resolve");
    }
    const reason = values.get("reason")?.trim() ?? "";
    if (!["proceed", "stop"].includes(String(outcome)) || reason.length < 10 || reason.length > 500) {
      return send(res, 400, page("Invalid input", "Choose an authorised outcome and provide a recorded reason."));
    }
    const escalation = db.prepare("SELECT status FROM incident_escalations WHERE incident_id = ?").get(work.incident_id) as { status: string } | undefined;
    if (work.state !== "paused" || !escalation || escalation.status !== "Open") {
      return send(res, 409, page("Conflict", "Only paused work under an open escalation can be resolved."));
    }
    const next = outcome === "proceed" ? "resumed" : "cancelled";
    db.exec("BEGIN IMMEDIATE");
    try {
      recordAudit(db, work.incident_id, workId, user, "procurement-reviewer", `decision-${outcome}`, "authorised", reason,
        outcome === "proceed" ? "authorised-proceed" : "stop");
      db.prepare("UPDATE incident_work SET state = ? WHERE id = ?").run(next, workId);
      recordAudit(db, work.incident_id, workId, user, "procurement-reviewer", "work-state", "authorised", reason, next);
      const blockingScope = db.prepare("SELECT blocking_scope FROM incident_escalations WHERE incident_id = ?")
        .get(work.incident_id) as { blocking_scope: string };
      const scopedItems = JSON.parse(blockingScope.blocking_scope) as string[];
      const remaining = scopedItems.some((id) => {
        const state = db.prepare("SELECT state FROM incident_work WHERE id = ?").get(id) as { state: string } | undefined;
        return state?.state === "paused";
      });
      if (!remaining) {
        db.prepare("UPDATE incident_escalations SET status = 'Resolved' WHERE incident_id = ?").run(work.incident_id);
        recordAudit(db, work.incident_id, null, user, "procurement-reviewer", "escalation-resolved", "authorised", reason, null);
        recordTrace(db, work.incident_id, "escalation-resolution", "succeeded");
      }
      const injectedFailure = req.headers["x-synthetic-gateway-failure"] === "1";
      gatewayDeliver(db, workId, next, injectedFailure);
      recordTrace(db, work.incident_id, "resolve", injectedFailure ? "response-failed" : "succeeded");
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return statusRedirect(res, `/operations/incidents/${work.incident_id}`);
  }

  if (req.method === "POST" && retry) {
    const workId = retry[1];
    const work = db.prepare("SELECT incident_id FROM incident_work WHERE id = ?").get(workId) as { incident_id: string } | undefined;
    if (!work) return send(res, 404, page("Not found", "Synthetic work item not found."));
    if (!reviewers.has(user)) return denial(db, res, work.incident_id, workId, user, "notification-retry");
    const latest = db.prepare("SELECT delivery_status FROM incident_notifications WHERE work_id = ? ORDER BY id DESC LIMIT 1").get(workId) as {
      delivery_status: string;
    } | undefined;
    if (latest?.delivery_status !== "failed") return send(res, 409, page("Conflict", "There is no failed supplier notification to recover."));
    const state = db.prepare("SELECT state FROM incident_work WHERE id = ?").get(workId) as { state: string };
    db.exec("BEGIN IMMEDIATE");
    try {
      gatewayDeliver(db, workId, state.state, false);
      recordAudit(db, work.incident_id, workId, user, "procurement-reviewer", "notification-retry", "recovered", null, state.state);
      recordTrace(db, work.incident_id, "notification-retry", "succeeded");
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return statusRedirect(res, `/operations/incidents/${work.incident_id}`);
  }

  if (req.method === "GET" && supplier) {
    const item = db.prepare("SELECT id, state FROM incident_work WHERE id = ? AND supplier_identity = ?")
      .get(supplier[1], user) as { id: string; state: string } | undefined;
    if (!supplierAssignments[user] || supplierAssignments[user] !== supplier[1] || !item) {
      return send(res, 403, page("Denied", "No supplier assignment for this synthetic work item."));
    }
    const messages = db.prepare("SELECT state, delivery_status FROM incident_notifications WHERE work_id = ? AND recipient = ? ORDER BY id")
      .all(item.id, user) as { state: string; delivery_status: string }[];
    return send(res, 200, page("Supplier work status", `<p>${escape(item.id)}: ${escape(item.state)}</p>
      <h2>Notices</h2><ul>${messages.map((message) => `<li>${escape(message.state)} (${escape(message.delivery_status)})</li>`).join("")}</ul>`));
  }

  if (req.method === "GET" && gateway) {
    if (user !== "ops-gateway-001") return send(res, 403, page("Denied", "Project gateway service identity required."));
    const messages = db.prepare("SELECT state, delivery_status, recipient FROM incident_notifications WHERE work_id = ? ORDER BY id")
      .all(gateway[1]) as { state: string; delivery_status: string; recipient: string }[];
    if (!messages.length) return send(res, 404, page("Not found", "No synthetic gateway notification exists."));
    return json(res, 200, { work_id: gateway[1], notifications: messages });
  }

  if (req.method === "GET" && audit) {
    if (auditScopes[user] !== audit[1]) return send(res, 403, page("Denied", "No independent audit-export assignment."));
    const work = db.prepare("SELECT id, state, original_deadline, current_deadline FROM incident_work WHERE incident_id = ? ORDER BY id").all(audit[1]);
    const escalation = db.prepare("SELECT status, reason, responsible_role, blocking_scope FROM incident_escalations WHERE incident_id = ?").get(audit[1]) as {
      status: string; reason: string; responsible_role: string; blocking_scope: string;
    } | undefined;
    const events = db.prepare(`SELECT actor, actor_role, action, result, reason, outcome, authority, work_id, created_at
      FROM incident_audit WHERE incident_id = ? ORDER BY id`).all(audit[1]);
    return json(res, 200, {
      work,
      escalation: escalation ? { ...escalation, blocking_scope: JSON.parse(escalation.blocking_scope) } : null,
      events,
    });
  }

  if (req.method === "GET" && traces) {
    if (traceScopes[user] !== traces[1]) return send(res, 403, page("Denied", "No operational-trace assignment."));
    const events = db.prepare("SELECT operation, result, occurred_at FROM incident_traces WHERE incident_id = ? ORDER BY id")
      .all(traces[1]);
    return json(res, 200, { incident: traces[1], events });
  }

  if (req.method === "GET" && kpis) {
    if (kpiScopes[user] !== kpis[1]) return send(res, 403, page("Denied", "No KPI-export assignment."));
    const metrics = db.prepare(`SELECT
      SUM(CASE WHEN state = 'paused' THEN 1 ELSE 0 END) AS paused,
      SUM(CASE WHEN state = 'resumed' THEN 1 ELSE 0 END) AS resumed,
      SUM(CASE WHEN state = 'cancelled' THEN 1 ELSE 0 END) AS cancelled
      FROM incident_work WHERE incident_id = ?`).get(kpis[1]) as { paused: number; resumed: number; cancelled: number };
    const failures = db.prepare(`SELECT COUNT(*) AS count FROM incident_notifications failed
      WHERE failed.incident_id = ? AND failed.delivery_status = 'failed'
      AND NOT EXISTS (SELECT 1 FROM incident_notifications newer
        WHERE newer.work_id = failed.work_id AND newer.id > failed.id)`)
      .get(kpis[1]) as { count: number };
    return json(res, 200, { ...metrics, failed_supplier_responses: failures.count });
  }

  if (incidentPage || escalationRecord || pause || resolve || retry || supplier || gateway || audit || traces || kpis) {
    return send(res, 405, page("Method not allowed", "This synthetic surface is read-only or requires a different request."));
  }
  return false;
}
