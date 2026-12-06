import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { gatewayMember } from "./access.ts";
import { hasGatewayAuditAssignment, initGatewayAuditAssignments } from "./gateway-audit.ts";
import type { AnswerRecorder } from "../storage/http.ts";

// The message log of the project-owned X-Road stub: every exchange on a supplier-agent gateway route, with what
// the caller was answered. An assigned read-only identity may read it, so that what an agent saw can be observed by
// someone other than the agent. Synthetic data only; this is not an X-Road security-server message log.
const LOG = /^\/gateway\/message-log\/([a-z0-9-]+)$/;
const RESPONSE_LIMIT = 20_000;

export function initGatewayLog(db: DatabaseSync): void {
  initGatewayAuditAssignments(db);
  db.exec(`CREATE TABLE IF NOT EXISTS gateway_exchanges (
    id INTEGER PRIMARY KEY, caller TEXT NOT NULL, member TEXT, method TEXT NOT NULL, path TEXT NOT NULL,
    status INTEGER NOT NULL, authorization TEXT NOT NULL, response TEXT NOT NULL, occurred_at TEXT NOT NULL
  )`);
}

/**
 * For a supplier-agent gateway exchange, returns what records the answer the caller is about to be sent; for any
 * other request, nothing. The answer is the final one: an offer action whose answer waits for the geo-secondary
 * is recorded once that answer exists, and as withheld when it was withheld.
 */
export function gatewayExchangeRecorder(req: IncomingMessage, caller: () => string | undefined): AnswerRecorder | undefined {
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  if (!path.startsWith("/gateway/") || LOG.test(path)) return undefined;
  const token = req.headers["x-mock-xroad-token"];
  return (db, { status, body }) => {
    db.prepare(`INSERT INTO gateway_exchanges (caller, member, method, path, status, authorization, response, occurred_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      caller() ?? "unidentified", (typeof token === "string" ? gatewayMember(token) : undefined) ?? null, req.method ?? "", path, status,
      status >= 200 && status < 300 ? "allowed" : status === 401 || status === 403 ? "denied" : "not-completed",
      body.toString("utf8").slice(0, RESPONSE_LIMIT), new Date().toISOString());
  };
}

export function handleGatewayLog(db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string): boolean {
  const route = LOG.exec(url.pathname);
  if (!route) return false;
  const allowed = req.method === "GET" && hasGatewayAuditAssignment(db, user, route[1], "message-log");
  res.writeHead(allowed ? 200 : 403, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(!allowed ? { status: "denied" } : {
    synthetic_only: true, caller: route[1],
    exchanges: db.prepare(`SELECT occurred_at, member, method, path, status, authorization, response
      FROM gateway_exchanges WHERE caller = ? ORDER BY id`).all(route[1]),
  }));
  return true;
}
