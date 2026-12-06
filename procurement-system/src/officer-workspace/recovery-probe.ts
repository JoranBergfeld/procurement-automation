import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { completeOfferAction, offerAudit, offerConfirmationPolicy, recordOfferAction, type OfferActionResult } from "./offers.ts";
import { evidenceConsistency } from "./evidence-consistency.ts";

// A dedicated fictional tender for recovery exercises. Its marker offers run the ordinary supplier offer lifecycle and
// its confirmation boundary, but not supplier gateway authorisation: only these two fixed synthetic identities reach it.
export const RECOVERY_TENDER = "SYN-RECOVERY-001";
export const RECOVERY_OPERATOR = "recovery-operator-002";
export const RECOVERY_OBSERVER = "recovery-observer-002";
const organisation = "org-recovery-probe";
const path = "/recovery/exercise/offers";

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

// Created on first use so ordinary case lists and fixtures are unchanged until an exercise runs.
function ensureFixture(db: DatabaseSync): void {
  const now = new Date().toISOString();
  db.prepare("INSERT OR IGNORE INTO cases VALUES (?, 'Synthetic recovery exercise marker tender', 'recovery-probe-fixture', 1, ?)").run(RECOVERY_TENDER, now);
  db.prepare("INSERT OR IGNORE INTO offer_tenders VALUES (?, '2099-12-31T23:59:59.000Z', 1)").run(RECOVERY_TENDER);
  db.prepare("INSERT OR IGNORE INTO offer_procedure VALUES (?, 0, 1)").run(RECOVERY_TENDER);
  db.prepare("INSERT OR IGNORE INTO offer_supplier_memberships VALUES (?, ?)").run(RECOVERY_TENDER, organisation);
  db.prepare(`INSERT OR IGNORE INTO case_limit_versions VALUES (?, 1, 'recovery-probe-limits-v1', 'published', 'recovery-probe-policy',
    'synthetic-recovery-fixture', '2026-01-01', '{"maximum_total_value_eur":1}', '{}', NULL, 'recovery-probe-fixture', ?)`).run(RECOVERY_TENDER, now);
}

export async function handleRecoveryProbe(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string,
): Promise<boolean> {
  if (url.pathname === "/recovery/exercise/evidence-consistency") {
    if (req.method !== "GET" || ![RECOVERY_OPERATOR, RECOVERY_OBSERVER].includes(user)) json(res, 403, { status: "denied" });
    else json(res, 200, evidenceConsistency(db));
    return true;
  }
  if (url.pathname !== path) return false;
  if (req.method === "GET") {
    if (![RECOVERY_OPERATOR, RECOVERY_OBSERVER].includes(user)) json(res, 403, { status: "denied" });
    else json(res, 200, { confirmation_mode: offerConfirmationPolicy().kind, ...offerAudit(db, RECOVERY_TENDER) });
    return true;
  }
  if (req.method !== "POST") { json(res, 405, { status: "method-not-allowed" }); return true; }
  if (user !== RECOVERY_OPERATOR) { json(res, 403, { status: "denied" }); return true; }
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
  ensureFixture(db);
  const version = `marker-${actionId}`;
  const content = `SYNTHETIC-RECOVERY-MARKER-${actionId}`;
  db.prepare(`INSERT OR IGNORE INTO offer_versions (tender_id, supplier_org, offer_version, content, amount_eur, status, current)
    VALUES (?, ?, ?, ?, 1, 'draft', 0)`).run(RECOVERY_TENDER, organisation, version, content);
  db.prepare("INSERT OR IGNORE INTO offer_evidence VALUES (?, ?, ?, ?, ?, 1)")
    .run(`evidence-${actionId}`, RECOVERY_TENDER, organisation, version, `Synthetic supporting evidence for ${actionId}`);
  return recordOfferAction(db, RECOVERY_TENDER, organisation, user, new URLSearchParams({
    action_id: actionId, offer_version: version, signed_version: version, amount_eur: "1",
    evidence_ids: `evidence-${actionId}`, confidential_content: content,
  }), simulatedConfirmation);
}
