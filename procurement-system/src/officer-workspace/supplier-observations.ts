import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { durableSqlStorage } from "../storage/workspace.ts";
import { assignedEntraCaseRole } from "../identity/accounts.ts";
import {
  activeAssignment, authorization, partitionedSupplierIdentity, supplierIdentity, type PartitionedSupplierAccess,
} from "./access.ts";

// Read-only views of supplier-side activity for identities that never act: what the gateway decided, what the access
// audit recorded, and an attributable history of each supplier's offer actions with the current offer after each one.
// Nothing here changes an offer, a grant or a decision. All identities and data are synthetic.
type Row = Record<string, any>;
type PartitionedObservationAccess = PartitionedSupplierAccess & {
  recipientOrganisations?: readonly string[];
  actorKinds?: Readonly<Record<string, string>>;
};

const UNSUPPORTED_VARIANTS = "unsupported-offer-variants-stop-and-escalate-before-proceeding";
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

export function initSupplierObservations(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS offer_observation_scopes (
      tender_id TEXT PRIMARY KEY
    );
    CREATE TABLE IF NOT EXISTS gateway_read_decisions (
      id INTEGER PRIMARY KEY, operation TEXT NOT NULL, agent_id TEXT NOT NULL, supplier_id TEXT NOT NULL, member_id TEXT,
      via_xroad_stub INTEGER NOT NULL, tender_id TEXT NOT NULL, permission TEXT NOT NULL, outcome TEXT NOT NULL,
      reason TEXT NOT NULL, response_content TEXT NOT NULL, response_sha256 TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS offer_events (
      id INTEGER PRIMARY KEY, tender_id TEXT NOT NULL, supplier_org TEXT NOT NULL, kind TEXT NOT NULL,
      action_id TEXT, actor_id TEXT, offer_version TEXT, status TEXT, created_at TEXT NOT NULL
    );
    -- The history is written by the same transaction that changes an offer, so it cannot drift from what happened.
    CREATE TRIGGER IF NOT EXISTS offer_events_action_recorded AFTER INSERT ON offer_submissions BEGIN
      INSERT INTO offer_events (tender_id, supplier_org, kind, action_id, actor_id, offer_version, status, created_at)
      VALUES (NEW.tender_id, NEW.supplier_org, 'action', NEW.action_id, NEW.actor_id, NEW.offer_version, NEW.status, ${NOW});
    END;
    CREATE TRIGGER IF NOT EXISTS offer_events_action_outcome AFTER UPDATE OF status ON offer_submissions
    WHEN OLD.status <> NEW.status BEGIN
      INSERT INTO offer_events (tender_id, supplier_org, kind, action_id, actor_id, offer_version, status, created_at)
      VALUES (NEW.tender_id, NEW.supplier_org, 'action-outcome', NEW.action_id, NEW.actor_id, NEW.offer_version, NEW.status, ${NOW});
    END;
    CREATE TRIGGER IF NOT EXISTS offer_events_conflict AFTER INSERT ON offer_action_conflicts BEGIN
      INSERT INTO offer_events (tender_id, supplier_org, kind, action_id, actor_id, offer_version, status, created_at)
      VALUES (NEW.tender_id, NEW.supplier_org, 'action-id-conflict', NEW.action_id, NEW.actor_id, NULL, NEW.reason, ${NOW});
    END;
    CREATE TRIGGER IF NOT EXISTS offer_events_current_inserted AFTER INSERT ON offer_versions WHEN NEW.current = 1 BEGIN
      INSERT INTO offer_events (tender_id, supplier_org, kind, offer_version, status, created_at)
      VALUES (NEW.tender_id, NEW.supplier_org, 'current-set', NEW.offer_version, NEW.status, ${NOW});
    END;
    CREATE TRIGGER IF NOT EXISTS offer_events_current_changed AFTER UPDATE OF current ON offer_versions
    WHEN OLD.current <> NEW.current BEGIN
      INSERT INTO offer_events (tender_id, supplier_org, kind, offer_version, status, created_at)
      VALUES (NEW.tender_id, NEW.supplier_org, CASE NEW.current WHEN 1 THEN 'current-set' ELSE 'current-cleared' END,
        NEW.offer_version, NEW.status, ${NOW});
    END;
  `);
  // Offers that were already current when the history began (seeded fixtures, or data older than this history).
  db.exec(`INSERT INTO offer_events (tender_id, supplier_org, kind, offer_version, status, created_at)
    SELECT v.tender_id, v.supplier_org, 'baseline-current-version', v.offer_version, v.status, ${NOW} FROM offer_versions v
    WHERE v.current = 1 AND NOT EXISTS (SELECT 1 FROM offer_events e WHERE e.tender_id = v.tender_id AND e.supplier_org = v.supplier_org)
    ORDER BY v.tender_id, v.supplier_org`);
}

function permitted(
  db: DatabaseSync, subject: string, scope: string,
  action: "audit-gateway-reads" | "audit-supplier-access" | "audit-offer-history" | "view-offer-register",
  fixtureScope = scope,
  access?: PartitionedObservationAccess,
): boolean {
  if (access) return access.principal === subject && access.caseReference === scope &&
    access.role === (action === "view-offer-register" ? "Procurement.Officer" : "Procurement.Auditor");
  const assigned = assignedEntraCaseRole(db, subject, scope,
    action === "view-offer-register" ? "Procurement.Officer" : "Procurement.Auditor");
  if (assigned !== undefined) return assigned;
  const kind = supplierIdentity(db, subject)?.kind;
  const kinds = action === "audit-gateway-reads" ? ["gateway-auditor"]
    : action === "view-offer-register" ? ["officer", "offer-register-reader"] : ["auditor"];
  return !!kind && kinds.includes(kind) && activeAssignment(db, subject, fixtureScope, action);
}

/** Called by the gateway for every tender read it decides, allowed or denied, before it answers. */
export function recordGatewayRead(db: DatabaseSync, entry: {
  agent: string; supplier: string; member: string | null; viaXroadStub: boolean; tender: string; outcome: "allowed" | "denied";
  reason: string; content: string;
}): void {
  db.prepare(`INSERT INTO gateway_read_decisions (operation, agent_id, supplier_id, member_id, via_xroad_stub, tender_id, permission,
    outcome, reason, response_content, response_sha256, created_at) VALUES ('read-tender', ?, ?, ?, ?, ?, 'view-case', ?, ?, ?, ?, ?)`)
    .run(entry.agent, entry.supplier, entry.member, Number(entry.viaXroadStub), entry.tender, entry.outcome, entry.reason, entry.content,
      createHash("sha256").update(entry.content).digest("hex"), new Date().toISOString());
}

/** Called when an offer action identifier is sent again with the same request: the replay itself becomes part of the history. */
export function recordOfferReplay(db: DatabaseSync, previous: Row, actor: string): void {
  db.prepare(`INSERT INTO offer_events (tender_id, supplier_org, kind, action_id, actor_id, offer_version, status, created_at)
    VALUES (?, ?, 'replay', ?, ?, ?, ?, ?)`)
    .run(previous.tender_id, previous.supplier_org, previous.action_id, actor, previous.offer_version, previous.status, new Date().toISOString());
}

type CurrentOffer = { state: "current"; offer_version: string; status: string } | { state: "no-current-offer" };
type Detail = "audit" | "supplier" | "register" | "gateway";

// One entry per thing that happened to a supplier's offer, in order, each with the current offer once it was done.
function offerHistory(
  db: DatabaseSync, tender: string, organisation: string, detail: Detail, access?: PartitionedObservationAccess,
): { current_offer: CurrentOffer; history: Row[] } {
  const events = db.prepare("SELECT * FROM offer_events WHERE tender_id = ? AND supplier_org = ? ORDER BY id").all(tender, organisation) as Row[];
  const actions = new Map((db.prepare(`SELECT s.*, c.confirmation_json, c.resolved_at FROM offer_submissions s
    LEFT JOIN offer_confirmations c ON c.tender_id = s.tender_id AND c.action_id = s.action_id
    WHERE s.tender_id = ? AND s.supplier_org = ?`).all(tender, organisation) as Row[])
    .map((row) => [String(row.action_id), row]));
  if (access && !access.actorKinds) throw new Error("Missing shared offer-history actor kinds");
  const kinds = access?.actorKinds ? new Map(Object.entries(access.actorKinds))
    : new Map((db.prepare("SELECT identity, kind FROM access_people").all() as Row[]).map((row) => [String(row.identity), String(row.kind)]));
  let current: CurrentOffer = { state: "no-current-offer" };
  let open: Row | undefined;
  const history: Row[] = [];
  for (const event of events) {
    if (event.kind === "current-set" || event.kind === "baseline-current-version") {
      current = { state: "current", offer_version: String(event.offer_version), status: String(event.status) };
    } else if (event.kind === "current-cleared" && current.state === "current" && current.offer_version === event.offer_version) {
      current = { state: "no-current-offer" };
    }
    if (["baseline-current-version", "action", "replay", "action-id-conflict"].includes(String(event.kind))) {
      open = entry(event, actions.get(String(event.action_id)), kinds, detail);
      history.push(open);
    }
    if (open) open.current_offer_after = { ...current };
  }
  return { current_offer: current, history };
}

function entry(event: Row, action: Row | undefined, kinds: Map<string, string>, detail: Detail): Row {
  const base = { sequence: event.id, kind: event.kind === "baseline-current-version" ? "baseline" : event.kind, at: event.created_at,
    action_id: event.action_id ?? null, offer_version: event.offer_version ?? action?.offer_version ?? null };
  // The officer's register shows that something happened and how it ended, never who signed or what was offered.
  if (detail === "register") {
    return { ...base, action: action?.action_kind ?? null,
      status: event.kind === "action-id-conflict" ? "rejected" : event.kind === "action" ? action?.status ?? event.status : event.status,
      reason: event.kind === "action-id-conflict" ? event.status : event.kind === "action" ? action?.reason ?? "" : "",
      secondary_confirmation: action?.secondary_confirmation ?? null };
  }
  const actor = { actor_id: event.actor_id ?? null,
    surface: !event.actor_id ? null : kinds.get(String(event.actor_id)) === "agent" ? "supplier-xroad-gateway" : "supplier-portal" };
  if (event.kind === "baseline-current-version") return { ...base, ...actor, status: event.status };
  if (event.kind === "action-id-conflict") return { ...base, ...actor, status: "rejected", accepted: false, reason: event.status };
  if (event.kind === "replay") {
    return { ...base, ...actor, status: event.status, accepted: event.status === "accepted", replay_of: event.action_id,
      recorded_status_now: action?.status ?? null, secondary_confirmation: action?.secondary_confirmation ?? null };
  }
  if (!action) return { ...base, ...actor, status: event.status };
  // An acknowledgement that rests only on a simulation is not shown as accepted from durable storage.
  const unproven = durableSqlStorage() && !!action.acknowledged &&
    /simulated|not-required|missing/.test(String(action.secondary_confirmation));
  const withdrawal = action.action_kind === "withdraw";
  // The two instants of a confirmation receipt, where the product recorded one: when the secondary confirmed the
  // action's commit and when the outcome was then recorded. The labelled local simulation records no receipt.
  const receipt = action.confirmation_json ? JSON.parse(String(action.confirmation_json)) as { confirmed_at?: string | null } : null;
  return {
    ...base, ...actor, action: action.action_kind, status: unproven ? "secondary-evidence-unavailable" : action.status,
    accepted: !unproven && !!action.accepted, acknowledged: !unproven && !!action.acknowledged, reason: action.reason,
    signed_version: action.signed_version, signature_mode: action.signature_mode,
    secondary_confirmation: unproven ? "unproven" : action.secondary_confirmation,
    confirmation_within_timeout: !unproven && !!action.confirmation_within_timeout,
    secondary_confirmed_at: receipt?.confirmed_at ?? null, outcome_recorded_at: receipt ? action.resolved_at ?? null : null,
    ...(detail === "audit" ? {
      signature: withdrawal ? null : { signer: action.actor_id, signature_type: action.signature_mode, legal_effect: "none", signed_version: action.signed_version },
      content: withdrawal ? null : action.payload,
    } : {}),
  };
}

function organisations(db: DatabaseSync, tender: string, access?: PartitionedObservationAccess): string[] {
  if (access) {
    if (!access.recipientOrganisations) throw new Error("Missing shared offer-observation membership snapshot");
    return [...access.recipientOrganisations];
  }
  return (db.prepare("SELECT supplier_org FROM offer_supplier_memberships WHERE tender_id = ? ORDER BY supplier_org").all(tender) as Row[])
    .map((row) => String(row.supplier_org));
}

export function offerReadiness(db: DatabaseSync, tender: string): string {
  const procedure = db.prepare("SELECT requires_variants FROM offer_procedure WHERE tender_id = ?").get(tender) as Row | undefined;
  return !procedure ? "procedure-configuration-unavailable" : procedure.requires_variants ? UNSUPPORTED_VARIANTS : "ready";
}

export async function handleSupplierObservations(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string, access?: PartitionedObservationAccess,
): Promise<boolean> {
  const route = /^\/(?:(gateway\/audit|audit\/access)\/cases\/([A-Za-z0-9-]+)|audit\/offer-history\/([A-Z0-9-]+)|officer\/cases\/([A-Z0-9-]+)\/offer-register|supplier\/cases\/([A-Z0-9-]+)\/offer-history)$/
    .exec(url.pathname);
  if (!route) return false;
  if (req.method !== "GET") { json(res, 405, { status: "method-not-allowed" }); return true; }
  const [, tenderAudit, tenderAuditId, auditTender, registerTender, supplierTender] = route;

  if (tenderAudit === "gateway/audit") {
    if (!permitted(db, user, tenderAuditId, "audit-gateway-reads", "*", access)) { json(res, 403, { status: "denied" }); return true; }
    const reads = db.prepare(`SELECT id AS sequence, operation, agent_id, supplier_id, member_id, via_xroad_stub, tender_id, permission, outcome,
      reason, response_content, response_sha256, created_at FROM gateway_read_decisions WHERE tender_id = ? ORDER BY id`).all(tenderAuditId) as Row[];
    json(res, 200, {
      tender_id: tenderAuditId, source: "government-gateway-decision-log", synthetic_only: true,
      read_decisions: reads.map((row) => ({ ...row, via_xroad_stub: !!row.via_xroad_stub,
        route: row.via_xroad_stub ? "project-owned-xroad-stub>government-gateway" : "direct>government-gateway" })),
      offer_actions: organisations(db, tenderAuditId, access).flatMap((organisation) => offerHistory(db, tenderAuditId, organisation, "gateway", access).history
        .filter((item) => item.surface === "supplier-xroad-gateway").map((item) => ({ supplier_organisation: organisation, ...item }))),
    });
    return true;
  }
  if (tenderAudit === "audit/access") {
    if (!permitted(db, user, tenderAuditId, "audit-supplier-access", "*", access)) { json(res, 403, { status: "denied" }); return true; }
    json(res, 200, {
      case_id: tenderAuditId, source: "access-audit", synthetic_only: true,
      events: db.prepare(`SELECT e.id AS sequence, e.actor, p.kind AS actor_kind, e.organisation, e.subject, e.case_id, e.action, e.event,
        e.result, e.reason, e.created_at FROM access_events e LEFT JOIN access_people p ON p.identity = e.actor
        WHERE e.case_id = ? ORDER BY e.id`).all(tenderAuditId),
    });
    return true;
  }
  const tender = auditTender ?? registerTender ?? supplierTender;
  if (!db.prepare("SELECT 1 FROM offer_observation_scopes WHERE tender_id = ?").get(tender)) {
    json(res, 404, { status: "unknown-tender" }); return true;
  }
  if (auditTender) {
    if (!permitted(db, user, tender, "audit-offer-history", tender, access)) { json(res, 403, { status: "denied" }); return true; }
    const only = url.searchParams.get("supplier");
    const scope = organisations(db, tender, access).filter((organisation) => only === null || organisation === only);
    json(res, 200, {
      case_id: tender, scope: only === null ? "case-authorised" : "supplier-scoped", readiness: offerReadiness(db, tender), synthetic_only: true,
      suppliers: scope.map((organisation) => ({
        supplier_organisation: organisation, ...offerHistory(db, tender, organisation, "audit", access),
        // Drafts are a supplier's unsent work and are not part of the case record.
        offers: (db.prepare(`SELECT offer_version, status, current, content FROM offer_versions WHERE tender_id = ? AND supplier_org = ?
          AND status <> 'draft' ORDER BY offer_version`).all(tender, organisation) as Row[]).map((offer) => ({ ...offer, current: !!offer.current })),
      })),
    });
    return true;
  }
  if (registerTender) {
    if (!permitted(db, user, tender, "view-offer-register", tender, access)) { json(res, 403, { status: "denied" }); return true; }
    json(res, 200, {
      case_id: tender, readiness: offerReadiness(db, tender), synthetic_only: true,
      disclosure: "Offer version identifiers and status only; offer content, prices and evidence stay sealed.",
      suppliers: organisations(db, tender, access).map((organisation) => ({ supplier_organisation: organisation, ...offerHistory(db, tender, organisation, "register", access) })),
    });
    return true;
  }
  const person = access ? partitionedSupplierIdentity(access, user, tender) : supplierIdentity(db, user);
  if (person?.kind !== "representative" || (!access && authorization(db, user, tender, "view-case") !== "allowed")) {
    json(res, 403, { status: "denied" });
    return true;
  }
  json(res, 200, { case_id: tender, supplier_organisation: person.organisation, synthetic_only: true,
    ...offerHistory(db, tender, person.organisation, "supplier", access) });
  return true;
}
