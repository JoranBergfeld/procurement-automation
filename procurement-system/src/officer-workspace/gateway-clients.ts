import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { gatewayMember } from "./access.ts";
import { hasGatewayAuditAssignment, initGatewayAuditAssignments } from "./gateway-audit.ts";

// What each supplier-agent gateway request said about the client that made it, so a read-only view can show the
// route a request took: which client library declared itself, whether it came through the X-Road stub (a valid
// member token), and which interface version it addressed. The client name and version are self-declared headers;
// the gateway records them and cannot verify which library actually made the request.
const VIEW = /^\/gateway\/client-routes\/([a-z0-9-]{1,80})$/;
const CLIENT = /^([a-z0-9][a-z0-9-]{0,79})\/(\d{1,4}\.\d{1,4}\.\d{1,4})$/;
const INTERFACE = /^v\d{1,3}$/;

export function initGatewayClients(db: DatabaseSync): void {
  initGatewayAuditAssignments(db);
  db.exec(`CREATE TABLE IF NOT EXISTS gateway_client_calls (
    id INTEGER PRIMARY KEY, recorded_at TEXT NOT NULL, caller TEXT NOT NULL, member_org TEXT, method TEXT NOT NULL,
    path TEXT NOT NULL, tender TEXT, interface_version TEXT NOT NULL, declared_interface TEXT,
    client_name TEXT, client_version TEXT
  )`);
}

const header = (req: IncomingMessage, name: string) => typeof req.headers[name] === "string" ? String(req.headers[name]) : "";

/** Records one gateway request before it is decided. The decision itself is recorded by the gateway handlers. */
export function recordGatewayCall(db: DatabaseSync, req: IncomingMessage, url: URL, user: string): void {
  if (!url.pathname.startsWith("/gateway/") || VIEW.test(url.pathname)) return;
  const route = /^\/gateway\/(?:(v\d{1,3})\/)?(?:cases\/([A-Za-z0-9-]{1,80}))?/.exec(url.pathname);
  const client = CLIENT.exec(header(req, "x-supplier-sdk"));
  const declared = header(req, "x-supplier-interface");
  db.prepare(`INSERT INTO gateway_client_calls
    (recorded_at, caller, member_org, method, path, tender, interface_version, declared_interface, client_name, client_version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    new Date().toISOString(), user, gatewayMember(header(req, "x-mock-xroad-token")) ?? null, req.method ?? "", url.pathname.slice(0, 200),
    route?.[2] ?? null, route?.[1] ?? "unversioned", INTERFACE.test(declared) ? declared : null, client?.[1] ?? null, client?.[2] ?? null);
}

export function handleGatewayClients(db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string | undefined): boolean {
  const view = VIEW.exec(url.pathname);
  if (!view) return false;
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  if (!hasGatewayAuditAssignment(db, user, view[1], "client-routes")) { json(403, { status: "denied" }); return true; }
  if (req.method !== "GET") { json(405, { status: "method-not-allowed" }); return true; }
  const rows = db.prepare("SELECT * FROM gateway_client_calls WHERE caller = ? ORDER BY id").all(view[1]) as Record<string, any>[];
  json(200, {
    caller: view[1], scope: "synthetic-local-only",
    client_identity: "self-declared by the client in a request header; the gateway cannot verify which library made a request",
    calls: rows.map((row) => ({
      recorded_at: row.recorded_at, method: row.method, path: row.path, tender: row.tender,
      interface_version: row.interface_version, declared_interface: row.declared_interface,
      client: row.client_name ? { name: row.client_name, version: row.client_version } : null,
      via_xroad_stub: row.member_org !== null, member_organisation: row.member_org,
    })),
  });
  return true;
}
