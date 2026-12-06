import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { completeOfferAction, offerAudit, offerConfirmationPolicy, recordOfferAction, type OfferActionResult } from "./offers.ts";
import { evidenceConsistency } from "./evidence-consistency.ts";

const path = "/recovery/exercise/offers";

type RecoveryProbe = { tender_id: string; organisation: string; marker_prefix: string };

export function initRecoveryProbe(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS recovery_probe_configuration (
    id TEXT PRIMARY KEY, tender_id TEXT NOT NULL, organisation TEXT NOT NULL, marker_prefix TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS recovery_probe_assignments (
    identity TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL,
    PRIMARY KEY (identity, role)
  )`);
}

export function recoveryProbe(db: DatabaseSync): RecoveryProbe | undefined {
  return db.prepare("SELECT tender_id, organisation, marker_prefix FROM recovery_probe_configuration WHERE id = 'default'")
    .get() as RecoveryProbe | undefined;
}

export function hasRecoveryRole(db: DatabaseSync, user: string, ...roles: string[]): boolean {
  const assignment = db.prepare("SELECT 1 FROM recovery_probe_assignments WHERE identity = ? AND role = ? AND status = 'active'");
  return roles.some((role) => !!assignment.get(user, role));
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

export async function handleRecoveryProbe(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string,
): Promise<boolean> {
  if (url.pathname === "/recovery/exercise/evidence-consistency") {
    if (req.method !== "GET" || !hasRecoveryRole(db, user, "operator", "observer")) json(res, 403, { status: "denied" });
    else json(res, 200, evidenceConsistency(db));
    return true;
  }
  if (url.pathname !== path) return false;
  if (req.method === "GET") {
    const config = recoveryProbe(db);
    if (!hasRecoveryRole(db, user, "operator", "observer")) json(res, 403, { status: "denied" });
    else if (!config) json(res, 503, { status: "recovery-probe-not-configured" });
    else json(res, 200, { confirmation_mode: offerConfirmationPolicy().kind, ...offerAudit(db, config.tender_id) });
    return true;
  }
  if (req.method !== "POST") { json(res, 405, { status: "method-not-allowed" }); return true; }
  if (!hasRecoveryRole(db, user, "operator")) { json(res, 403, { status: "denied" }); return true; }
  if (!recoveryProbe(db)) { json(res, 503, { status: "recovery-probe-not-configured" }); return true; }
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1000) throw new Error("Request too large");
  }
  const actionId = new URLSearchParams(body).get("action_id")?.trim() ?? "";
  if (!/^RECOVERY-[A-Za-z0-9-]{1,80}$/.test(actionId)) { json(res, 400, { status: "invalid-submission" }); return true; }
  completeOfferAction(db, res, recordRecoveryMarker(db, actionId, user, ""), (response, result) => json(response, result.status, result.body));
  return true;
}

/**
 * Registers a marker offer version with its supporting evidence on the recovery tender and submits it through the
 * ordinary offer lifecycle. The caller sends the result through `completeOfferAction` where a real fence applies.
 */
export function recordRecoveryMarker(db: DatabaseSync, actionId: string, user: string, simulatedConfirmation: string): OfferActionResult {
  const config = recoveryProbe(db);
  if (!config) throw new Error("Recovery probe is not configured");
  const version = `marker-${actionId}`;
  const content = `${config.marker_prefix}${actionId}`;
  db.prepare(`INSERT OR IGNORE INTO offer_versions (tender_id, supplier_org, offer_version, content, amount_eur, status, current)
    VALUES (?, ?, ?, ?, 1, 'draft', 0)`).run(config.tender_id, config.organisation, version, content);
  db.prepare("INSERT OR IGNORE INTO offer_evidence VALUES (?, ?, ?, ?, ?, 1)")
    .run(`evidence-${actionId}`, config.tender_id, config.organisation, version, `Recovery supporting evidence for ${actionId}`);
  return recordOfferAction(db, config.tender_id, config.organisation, user, new URLSearchParams({
    action_id: actionId, offer_version: version, signed_version: version, amount_eur: "1",
    evidence_ids: `evidence-${actionId}`, confidential_content: content,
  }), simulatedConfirmation);
}
