import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { DURABLE_SQL_STORAGE, openLocalWorkspace, type WorkspaceStore } from "../storage/workspace.ts";
import { openCheckpointWorkspace } from "../storage/checkpoint.ts";
import { initializeWorkspace } from "../storage/initialize.ts";
import { serveStoredRequest } from "../storage/http.ts";
import crypto, { randomBytes } from "node:crypto";
import { handleAccess, knownAccessIdentity } from "./access.ts";
import { handleAccessAudit } from "./access-audit.ts";
import {
  escalationAuditEvidence, handleEscalations, renderEscalationPanel,
} from "./escalation.ts";
import { handleLimits } from "./limits.ts";
import { handleLimitsReview } from "./limits-review.ts";
import { handleGatewayLog, gatewayExchangeRecorder } from "./gateway-log.ts";
import { handleOperations } from "./operations.ts";
import { EXERCISE_CONTROLLER, GEO_AUDITOR, handleOffers } from "./offers.ts";
import { handleSupplierObservations } from "./supplier-observations.ts";
import { handleRecoveryProbe, RECOVERY_OBSERVER, RECOVERY_OPERATOR } from "./recovery-probe.ts";
import { handleRecoverySimulation, RECOVERY_EXERCISE_CONTROLLER } from "./recovery-simulation.ts";
import { handleClarifications } from "./clarifications.ts";
import { handleBuyerClarification } from "./buyer-clarification.ts";
import { handleNegotiation, negotiationCaseReferences } from "./negotiation.ts";
import { handleBuyerNegotiation } from "./buyer-negotiation.ts";
import { handleReviews } from "./reviews.ts";
import { handleAward } from "./award.ts";
import { reviewTenderGroup } from "./review-tenders.ts";
import { handleTransparency } from "./transparency.ts";
import { handleAuditAgent } from "./audit-agent.ts";
import { evidenceDeliveryIdentities, handleEvidenceDelivery } from "./evidence-delivery.ts";
import { handleReviewApplications, workspaceDisputes } from "./review-applications.ts";
import { calculateKpis, isKpiTimestamp, syntheticKpiEvidence } from "./kpis.ts";
import { calculateOutcomes, outcomeSnapshotAsOf, syntheticOutcomes } from "./outcomes.ts";
import { businessCaseSnapshotAsOf, calculateBusinessCase, syntheticBusinessCase } from "./business-case.ts";
import { handleWorkspace, officerError, outcomeCookie } from "./workspace.ts";
import { handleQualification } from "./qualification.ts";
import { guardRequest, resolveRuntimeMode } from "./runtime-guard.ts";
import { guardFrontDoorOrigin, resolveFrontDoorOrigin } from "./front-door-origin.ts";
import { NOTICE_DISCLAIMER, noticeContexts, noticeDescription, noticeKnownGaps, validateNotice, type NoticeValidation } from "./notice-validation.ts";
import { handleRequirementAgent, proposeRequirements } from "./requirements.ts";
import { applyObservedEffortRetention, handleEffort } from "./effort.ts";
import { caseProcedureTypes, caseProductContext, handleProductData, saveCaseProductContext,
  type BusinessRegisterAdapter } from "./product-data.ts";
import { agentAssignment, agentsOff, linkWorkflow, workflowLinks } from "./agent-assignment.ts";
import { contractViewIds, contractViews, type ContractViewId } from "../reporting/contract-views.ts";
import { createInferenceClientFromEnv, type InferenceClient } from "../agent-runtime/inference.ts";
import { inferenceCallPreservation } from "../agent-runtime/runtime.ts";
import { journaledInference, reconcileInferenceCallJournal, sqliteCallJournal } from "../agent-runtime/call-journal.ts";
import {
  TENDER_WORKSPACE_HEADER, UnknownTenderWorkspace, createTenderWorkspace, exportTenderWorkspace,
  listTenderWorkspaces, releaseTenderWorkspace, tenderWorkspaceStore,
} from "../storage/tender-workspaces.ts";
import { createHash } from "node:crypto";
import { handleGatewayClients, recordGatewayCall } from "./gateway-clients.ts";
import { resolveAuthConfig, type AuthConfig } from "../identity/config.ts";
import { EntraOidc, safeReturnTo } from "../identity/oidc.ts";
import {
  completeSignIn, handleAccountAdministration, handleInstitutionAdministration, hasCaseAssignment, PLATFORM_ADMINS,
  principalDirectory, recordCaseOwner, resolveSession, sameOriginWrite, signInPage, signOut, SignInThrottle, type Session,
} from "../identity/accounts.ts";
import { applyPrivacyRetention, beginPrivacyAccess, finishPrivacyAccess, resolvePrivacyAuditPolicy } from "../identity/privacy-audit.ts";
import { initializeTelemetry, observeRequest, startHeartbeat, shutdownTelemetry } from "../monitoring/telemetry.ts";
import { createXRoadAdapterServer, handleA2AXRoadAudit, loadXRoadAdapterConfig } from "./a2a-xroad.ts";

const runtimeMode = resolveRuntimeMode(process.env);
const authConfig = resolveAuthConfig(process.env, runtimeMode.kind === "private-deployment");
if (process.env.NODE_ENV === "production") throw new Error("Refusing production: real-data controls are not implemented");
const privacyAudit = resolvePrivacyAuditPolicy(process.env);
if (privacyAudit && authConfig.kind !== "entra") throw new Error("Privacy access auditing requires AUTH_MODE=entra");
const frontDoorOrigin = resolveFrontDoorOrigin(process.env);

const identities: Record<string, { create: boolean; edit: boolean; approve: boolean; view: boolean; audit: string | null }> = {
  "officer-case-001": { create: true, edit: true, approve: true, view: true, audit: null },
  "staff-case-002": { create: false, edit: false, approve: false, view: true, audit: null },
  "auditor-case-001": { create: false, edit: false, approve: false, view: false, audit: "CASE-001-SYNTHETIC" },
  "auditor-case-002": { create: false, edit: false, approve: false, view: false, audit: "CASE-002-SYNTHETIC" },
  "supplier-case-001": { create: false, edit: false, approve: false, view: false, audit: null },
  "supplier-case-002": { create: false, edit: false, approve: false, view: false, audit: null },
  "auditor-limit-001": { create: false, edit: false, approve: false, view: false, audit: "SYN-LIMIT-001" },
  "auditor-limit-002": { create: false, edit: false, approve: false, view: false, audit: "SYN-LIMIT-002" },
  // Reads the X-Road stub's message log and nothing else.
  "gateway-log-auditor": { create: false, edit: false, approve: false, view: false, audit: null },
  // Read the independent access audit of the organisations in their scope.
  "access-auditor-001": { create: false, edit: false, approve: false, view: false, audit: null },
  "access-auditor-002": { create: false, edit: false, approve: false, view: false, audit: null },
  "auditor-negotiation": { create: false, edit: false, approve: false, view: false, audit: null },
  "auditor-award-001": { create: false, edit: false, approve: false, view: false, audit: "SYN-REVIEW-001" },
  "reviewer-trans-a": { create: false, edit: false, approve: false, view: false, audit: null },
  "reviewer-trans-t": { create: false, edit: false, approve: false, view: false, audit: null },
  "disclosure-officer": { create: false, edit: false, approve: false, view: false, audit: null },
  "reviewer-esc-001": { create: false, edit: false, approve: false, view: true, audit: null },
  "reviewer-esc-002": { create: false, edit: false, approve: false, view: true, audit: null },
  "senior-reviewer-esc-001": { create: false, edit: false, approve: false, view: true, audit: null },
  "auditor-esc-001": { create: false, edit: false, approve: false, view: false, audit: "SYN-ESC-001" },
  "auditor-esc-002": { create: false, edit: false, approve: false, view: false, audit: "SYN-ESC-002" },
  "ops-admin-001": { create: false, edit: false, approve: false, view: false, audit: null },
  "ops-admin-002": { create: false, edit: false, approve: false, view: false, audit: null },
  "ops-reviewer-001": { create: false, edit: false, approve: false, view: false, audit: null },
  "ops-unauthorised-001": { create: false, edit: false, approve: false, view: false, audit: null },
  "ops001-pause-administrator": { create: false, edit: false, approve: false, view: false, audit: null },
  "ops001-procurement-reviewer": { create: false, edit: false, approve: false, view: false, audit: null },
  "ops002-unauthorised-resolver": { create: false, edit: false, approve: false, view: false, audit: null },
  "ops-auditor-001": { create: false, edit: false, approve: false, view: false, audit: null },
  "ops-auditor-002": { create: false, edit: false, approve: false, view: false, audit: null },
  "ops-trace-reader-001": { create: false, edit: false, approve: false, view: false, audit: null },
  "ops-trace-reader-002": { create: false, edit: false, approve: false, view: false, audit: null },
  "ops-kpi-reader-001": { create: false, edit: false, approve: false, view: false, audit: null },
  "ops-kpi-reader-002": { create: false, edit: false, approve: false, view: false, audit: null },
  "programme-owner": { create: false, edit: false, approve: false, view: false, audit: null },
  "assurance-owner": { create: false, edit: false, approve: false, view: false, audit: null },
  "ops-gateway-001": { create: false, edit: false, approve: false, view: false, audit: null },
  "ops-supplier-ops001-work-resume": { create: false, edit: false, approve: false, view: false, audit: null },
  "ops-supplier-ops001-work-cancel": { create: false, edit: false, approve: false, view: false, audit: null },
  "ops-supplier-ops002-paused-work": { create: false, edit: false, approve: false, view: false, audit: null },
  [EXERCISE_CONTROLLER]: { create: false, edit: false, approve: false, view: false, audit: null },
  [GEO_AUDITOR]: { create: false, edit: false, approve: false, view: false, audit: null },
  ...Object.fromEntries(evidenceDeliveryIdentities.map((identity) =>
    [identity, { create: false, edit: false, approve: false, view: false, audit: null }])),
  [RECOVERY_OPERATOR]: { create: false, edit: false, approve: false, view: false, audit: null },
  [RECOVERY_EXERCISE_CONTROLLER]: { create: false, edit: false, approve: false, view: false, audit: null },
  // The fictional business owner whose approval a recovery exercise needs before any failover.
  "business-owner-002": { create: false, edit: false, approve: false, view: false, audit: null },
  [RECOVERY_OBSERVER]: { create: false, edit: false, approve: false, view: false, audit: null },
  // Synthetic campaign identities: the operator provisions isolated tender workspaces; the collector exports them.
  "campaign-operator": { create: false, edit: false, approve: false, view: false, audit: null },
  "campaign-evidence-collector": { create: false, edit: false, approve: false, view: false, audit: null },
  // Reads which client library and interface version each supplier-agent gateway request declared.
  "gateway-route-auditor": { create: false, edit: false, approve: false, view: false, audit: null },
  // Fixture-only platform administrators hold no case, bid or approval permission.
  ...Object.fromEntries(PLATFORM_ADMINS.map((identity) =>
    [identity, { create: false, edit: false, approve: false, view: false, audit: null }])),
};
const mockTokens = new Map<string, string>();

function actor(req: IncomingMessage): string | undefined {
  const token = req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7) : req.headers.cookie?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith("mock_session="))?.slice("mock_session=".length);
  return token ? mockTokens.get(token) ?? (Object.hasOwn(identities, token) ? token : undefined) : undefined;
}

function escape(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]!);
}

function page(title: string, content: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(title)}</title></head>
  <body><header><strong>Synthetic procurement workspace</strong> — local demonstration only; not a real procurement</header>
  <main><h1>${escape(title)}</h1>${content}</main></body></html>`;
}

function send(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(body);
}

async function form(req: IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10000) throw new Error("Request too large");
  }
  return new URLSearchParams(body);
}

function versionId(reference: string, number: number): string {
  return `${reference.replace(/-SYNTHETIC$/, "")}-REQ-V${number}`;
}

function current(db: DatabaseSync, reference: string) {
  return db.prepare("SELECT * FROM versions WHERE case_reference = ? ORDER BY number DESC LIMIT 1").get(reference);
}

function isApproved(db: DatabaseSync, id: unknown): boolean {
  return !!db.prepare("SELECT 1 FROM approvals WHERE version_id = ?").get(String(id));
}

function mockMayView(user: string, reference: string): boolean {
  return !!identities[user]?.view && (user !== "staff-case-002" || reference === "CASE-002-SYNTHETIC");
}

function humanPermissions(session: Session) {
  const officer = session.role === "Procurement.Officer";
  return {
    create: officer, edit: officer, approve: officer,
    view: officer || session.role === "Procurement.Staff" || session.role === "Procurement.Reviewer",
    audit: null,
  };
}

function humanRouteAllowed(db: DatabaseSync, req: IncomingMessage, url: URL, session: Session): boolean {
  const permissions = humanPermissions(session);
  if (req.method === "GET" && ["/cases", "/workspace/officer"].includes(url.pathname)) return permissions.view;
  if (req.method === "GET" && url.pathname === "/audit/cases") return session.role === "Procurement.Auditor";
  if (req.method === "GET" && url.pathname === "/escalations") return session.role === "Procurement.Reviewer";
  if (req.method === "POST" && url.pathname === "/cases") return permissions.create;
  if (req.method === "POST" && url.pathname === "/workspace/language") return true;
  if (req.method === "GET" && url.pathname === "/workspace/supplier") return session.role === "Supplier.Representative";
  if (req.method === "GET" && url.pathname === "/supplier/tenders/offers") return session.role === "Supplier.Representative";
  const supplier = /^\/workspace\/supplier\/([A-Z0-9-]+)\/[A-Za-z0-9-]+(?:\/(sign|submit))?$/.exec(url.pathname);
  if (supplier && ((req.method === "GET" && !supplier[2]) || (req.method === "POST" && !!supplier[2]))) {
    return session.role === "Supplier.Representative" && hasCaseAssignment(db, session, supplier[1]);
  }
  const supplierCaseAction = /^\/supplier\/cases\/([A-Za-z0-9-]+)\/(?:offers|sme)$/.exec(url.pathname);
  if (supplierCaseAction && ["GET", "POST"].includes(req.method ?? "")) {
    return session.role === "Supplier.Representative" && hasCaseAssignment(db, session, supplierCaseAction[1]);
  }
  const supplierOfferHistory = /^\/supplier\/cases\/([A-Za-z0-9-]+)\/offer-history$/.exec(url.pathname);
  if (req.method === "GET" && supplierOfferHistory) {
    return session.role === "Supplier.Representative" && hasCaseAssignment(db, session, supplierOfferHistory[1]);
  }
  const supplierRecord = /^\/supplier\/cases\/([A-Za-z0-9-]+)\/(?:record(?:\/download)?|timeline)$/.exec(url.pathname);
  if (req.method === "GET" && supplierRecord) {
    return session.role === "Supplier.Representative" && hasCaseAssignment(db, session, supplierRecord[1]);
  }
  const supplierLimits = /^\/supplier\/(?:cases|limits)\/([A-Za-z0-9-]+)$/.exec(url.pathname);
  if (req.method === "GET" && supplierLimits) {
    return session.role === "Supplier.Representative" && hasCaseAssignment(db, session, supplierLimits[1]);
  }
  const supplierClarification = /^\/supplier\/cases\/([A-Za-z0-9-]+)\/(questions|clarifications)$/.exec(url.pathname);
  if (supplierClarification && (req.method === "GET" || (req.method === "POST" && supplierClarification[2] === "questions"))) {
    return session.role === "Supplier.Representative" && hasCaseAssignment(db, session, supplierClarification[1]);
  }
  const supplierNegotiation = /^\/supplier\/cases\/([A-Za-z0-9-]+)\/(?:negotiation|correspondence)$/.exec(url.pathname);
  if (req.method === "GET" && supplierNegotiation) {
    return session.role === "Supplier.Representative" && hasCaseAssignment(db, session, supplierNegotiation[1]);
  }
  const limitState = /^\/limits\/([A-Za-z0-9-]+)(?:\/(publish|amendments|actions))?$/.exec(url.pathname);
  if (limitState && ((req.method === "GET" && !limitState[2]) || (req.method === "POST" && !!limitState[2]))) {
    return permissions.edit && hasCaseAssignment(db, session, limitState[1]);
  }
  const limitPage = /^\/cases\/([A-Za-z0-9-]+)\/limits$/.exec(url.pathname);
  if (req.method === "GET" && limitPage) return permissions.edit && hasCaseAssignment(db, session, limitPage[1]);
  const limitsReview = /^\/officer\/cases\/([A-Za-z0-9-]+)\/limits-review$/.exec(url.pathname);
  if (req.method === "GET" && limitsReview) {
    return session.role === "Procurement.Reviewer" && hasCaseAssignment(db, session, limitsReview[1]);
  }
  const measurementContext = /^\/measurement\/cases\/([A-Z0-9-]+)\/context$/.exec(url.pathname);
  if (req.method === "GET" && measurementContext) return permissions.view && hasCaseAssignment(db, session, measurementContext[1]);
  if (req.method === "GET" && url.pathname === "/measurement/effort") {
    return permissions.edit && hasCaseAssignment(db, session, url.searchParams.get("case") ?? "");
  }
  if (req.method === "POST" && ["/measurement/effort", "/measurement/observed-effort"].includes(url.pathname)) {
    return permissions.edit || session.role === "Supplier.Representative";
  }
  const applicationRead = ["/review-applications", "/review-applications/page"].includes(url.pathname);
  if (req.method === "GET" && applicationRead) {
    return permissions.edit && hasCaseAssignment(db, session, url.searchParams.get("case") ?? "");
  }
  const applicationWrite = /^\/review-applications(?:\/(?:coverage|[0-9a-f-]{36}))?$/.test(url.pathname);
  if (req.method === "POST" && applicationWrite) return permissions.edit;
  if (url.pathname === "/evidence-delivery/requests") {
    if (req.method === "POST") return permissions.edit;
    if (req.method === "GET") {
      const eligible = permissions.edit || session.role === "Procurement.Reviewer" || session.role === "Procurement.Auditor";
      const reference = url.searchParams.get("case");
      return eligible && (!reference || hasCaseAssignment(db, session, reference));
    }
  }
  const evidenceRequest = /^\/evidence-delivery\/requests\/([0-9a-f-]{36})(?:\/(packages|delivery|audit))?$/.exec(url.pathname);
  const evidencePackage = /^\/evidence-delivery\/packages\/([0-9a-f-]{36})\/(decision|export)$/.exec(url.pathname);
  if (evidenceRequest || evidencePackage) {
    const row = evidenceRequest
      ? db.prepare("SELECT case_id FROM evidence_delivery_requests WHERE request_id = ?").get(evidenceRequest[1])
      : db.prepare(`SELECT r.case_id FROM evidence_delivery_packages p JOIN evidence_delivery_requests r
          ON r.request_id = p.request_id WHERE p.package_id = ?`).get(evidencePackage![1]);
    if (!row || !hasCaseAssignment(db, session, String(row.case_id))) return false;
    if (evidenceRequest) {
      if (!evidenceRequest[2] && req.method === "GET") {
        return permissions.edit || session.role === "Procurement.Reviewer" || session.role === "Procurement.Auditor";
      }
      if (evidenceRequest[2] === "audit") return req.method === "GET" && session.role === "Procurement.Auditor";
      return req.method === "POST" && permissions.edit;
    }
    return evidencePackage![2] === "decision" ? req.method === "POST" && session.role === "Procurement.Reviewer"
      : req.method === "GET" && (permissions.edit || session.role === "Procurement.Reviewer");
  }
  const escalationRaise = /^\/cases\/([A-Z0-9-]+)\/(?:escalations|steps\/[a-z-]+\/complete)$/.exec(url.pathname);
  if (req.method === "POST" && escalationRaise) return permissions.edit && hasCaseAssignment(db, session, escalationRaise[1]);
  const escalationAction = /^\/escalations\/([A-Z0-9-]+-(?:ESC-[0-9]+|ESCALATION))\/(?:review|awaiting-information|decision)$/.exec(url.pathname);
  if (req.method === "POST" && escalationAction) {
    const escalation = db.prepare("SELECT case_reference FROM escalations WHERE id = ?").get(escalationAction[1]);
    return session.role === "Procurement.Reviewer" && !!escalation &&
      hasCaseAssignment(db, session, String(escalation.case_reference));
  }
  const detail = /^\/(?:cases|workspace\/officer)\/([A-Z0-9-]+)$/.exec(url.pathname);
  if (req.method === "GET" && detail) return permissions.view && hasCaseAssignment(db, session, detail[1]);
  const audit = /^\/audit\/cases\/([A-Z0-9-]+)$/.exec(url.pathname);
  if (req.method === "GET" && audit) return session.role === "Procurement.Auditor" && hasCaseAssignment(db, session, audit[1]);
  const auditOffers = /^\/(?:audit\/(?:offers|offer-history|a2a)\/|audit\/access\/cases\/|gateway\/audit\/cases\/)([A-Za-z0-9-]+)$/.exec(url.pathname);
  if (req.method === "GET" && auditOffers) {
    return session.role === "Procurement.Auditor" && hasCaseAssignment(db, session, auditOffers[1]);
  }
  const auditTransparency = /^\/audit\/transparency\/([A-Za-z0-9-]+)\/trace$/.exec(url.pathname);
  if (req.method === "GET" && auditTransparency) {
    return session.role === "Procurement.Auditor" && hasCaseAssignment(db, session, auditTransparency[1]);
  }
  const auditReview = /^\/audit\/(?:reviews|awards)\/([A-Za-z0-9-]+)$/.exec(url.pathname);
  if (req.method === "GET" && auditReview) {
    return session.role === "Procurement.Auditor" && hasCaseAssignment(db, session, auditReview[1]);
  }
  const auditAwardGroup = /^\/audit\/award-cases\/([A-Z0-9-]+)$/.exec(url.pathname);
  if (req.method === "GET" && auditAwardGroup) {
    const tenders = reviewTenderGroup(db, auditAwardGroup[1]);
    return session.role === "Procurement.Auditor" && tenders.length > 0 &&
      tenders.every((tender) => hasCaseAssignment(db, session, tender.id));
  }
  const review = /^\/officer\/cases\/([A-Za-z0-9-]+)\/reviews(?:\/(window|open|start|manual|agent(?:\/[0-9a-f-]+(?:\/(?:decision|apply|qualification))?)?|[A-Za-z0-9-]+\/complete))?$/.exec(url.pathname);
  if (review && (req.method === "GET" || req.method === "POST")) {
    const permitted = req.method === "GET" && !review[2] ? permissions.view : permissions.edit;
    return permitted && hasCaseAssignment(db, session, review[1]);
  }
  const award = /^\/officer\/cases\/([A-Za-z0-9-]+)\/award(?:\/(?:portal|assessment|comparison|inspect|decision|sign|agent(?:\/[0-9a-f-]+(?:\/(?:decision|apply|qualification))?)?))?$/.exec(url.pathname);
  if (award && (req.method === "GET" || req.method === "POST")) {
    return permissions.edit && hasCaseAssignment(db, session, award[1]);
  }
  const offerObservation = /^\/officer\/cases\/([A-Za-z0-9-]+)\/(offer-readiness|deadline-snapshot|offer-register)$/.exec(url.pathname);
  if (req.method === "GET" && offerObservation) {
    const permitted = permissions.edit || (offerObservation[2] === "deadline-snapshot" && session.role === "Procurement.Auditor");
    return permitted && hasCaseAssignment(db, session, offerObservation[1]);
  }
  const auditClarification = /^\/audit\/clarifications\/([A-Za-z0-9-]+)$/.exec(url.pathname);
  if (req.method === "GET" && auditClarification) {
    return session.role === "Procurement.Auditor" && hasCaseAssignment(db, session, auditClarification[1]);
  }
  const auditNegotiation = /^\/audit\/(?:negotiation\/([A-Za-z0-9-]+)|correspondence\/([A-Za-z0-9-]+)\/[a-z0-9-]{1,80})$/.exec(url.pathname);
  if (req.method === "GET" && auditNegotiation) {
    return session.role === "Procurement.Auditor" && hasCaseAssignment(db, session, auditNegotiation[1] ?? auditNegotiation[2]);
  }
  const clarification = /^\/cases\/([A-Za-z0-9-]+)\/(clarifications|clarification-clearances|clarification-agent)$/.exec(url.pathname);
  if (clarification && (req.method === "POST" || (req.method === "GET" && clarification[2] !== "clarification-clearances"))) {
    return permissions.edit && hasCaseAssignment(db, session, clarification[1]);
  }
  const negotiationPage = /^\/cases\/([A-Za-z0-9-]+)\/(negotiation|negotiation-agent)$/.exec(url.pathname);
  if (negotiationPage && (req.method === "GET" || (req.method === "POST" && negotiationPage[2] === "negotiation-agent"))) {
    return permissions.edit && hasCaseAssignment(db, session, negotiationPage[1]);
  }
  const negotiation = /^\/negotiation\/([A-Za-z0-9-]+)(?:\/(procedure|context|envelope|positions|close))?$/.exec(url.pathname);
  if (negotiation && ((req.method === "GET" && !negotiation[2]) || (req.method === "POST" && !!negotiation[2]))) {
    return permissions.edit && hasCaseAssignment(db, session, negotiation[1]);
  }
  const auditAgent = /^\/cases\/([A-Za-z0-9-]+)\/audit-agent(?:\/[A-Za-z0-9-]+\/(?:decision|publish))?$/.exec(url.pathname);
  if (auditAgent && (req.method === "GET" || req.method === "POST")) {
    const permitted = req.method === "GET" ? permissions.view || session.role === "Procurement.Auditor" : permissions.approve;
    return permitted && hasCaseAssignment(db, session, auditAgent[1]);
  }
  const requirements = /^\/cases\/([A-Z0-9-]+)\/requirements-agent(?:\/(propose|approve|reject|apply))?$/.exec(url.pathname);
  if (requirements && ((req.method === "GET" && !requirements[2] && permissions.view) ||
    (req.method === "POST" && !!requirements[2] && permissions.edit))) {
    return hasCaseAssignment(db, session, requirements[1]);
  }
  const notice = /^\/cases\/([A-Z0-9-]+)\/notice\/(edit|validate|publish)$/.exec(url.pathname);
  if (req.method === "POST" && notice) return permissions.edit && hasCaseAssignment(db, session, notice[1]);
  const action = /^\/cases\/([A-Z0-9-]+)\/(edit|approve)$/.exec(url.pathname);
  if (req.method === "POST" && action) return permissions.edit && hasCaseAssignment(db, session, action[1]);
  return false;
}

function noticeEvent(db: DatabaseSync, reference: string, version: number, type: string, user: string, details: object): void {
  db.prepare("INSERT INTO notice_events (case_reference, version, type, actor, details, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(reference, version, type, user, JSON.stringify(details), new Date().toISOString());
}

function noticeValidation(db: DatabaseSync, reference: string, version: number) {
  return db.prepare("SELECT * FROM notice_events WHERE case_reference = ? AND version = ? AND type LIKE 'local-validation-%' ORDER BY id DESC LIMIT 1").get(reference, version);
}

function contextOptions(selected: unknown): string {
  return `<option value="missing"${selected === "missing" || !Object.hasOwn(noticeContexts, String(selected)) ? " selected" : ""}>Missing (inconclusive)</option>
    ${Object.entries(noticeContexts).map(([id, context]) => `<option value="${escape(id)}"${selected === id ? " selected" : ""}>${escape(context.label)}</option>`).join("")}`;
}

function renderValidation(details: Partial<NoticeValidation>): string {
  const list = (items: readonly string[] | undefined) => (items ?? []).map((item) => `<li>${escape(item)}</li>`).join("");
  return `<p>${escape(details.message ?? "")}</p>
    ${details.failures?.length ? `<h3>Failed required checks</h3><ul>${list(details.failures)}</ul>` : ""}
    ${details.missing?.length ? `<h3>Missing rules or context</h3><ul>${list(details.missing)}</ul>` : ""}
    ${details.sdk ? `<p>eForms SDK ${escape(details.sdk.version)} (SHA-256 ${escape(details.sdk.sha256)}), notice subtype ${escape(details.sdk.notice_subtype)}:
      schema ${details.sdk.xsd.valid ? "valid" : "invalid"}; ${escape(details.sdk.schematron.fired_rules)} rule contexts evaluated,
      ${escape(details.sdk.schematron.error_count)} errors, ${escape(details.sdk.schematron.warning_count)} warnings.
      Generated notice SHA-256 ${escape(details.notice_sha256)}.</p>` : details.validator_version ? "<p>The eForms SDK was not executed for this result.</p>" : ""}
    ${details.estonian_checks?.length ? `<h3>Estonian procedure checks (hand-encoded, not legally reviewed)</h3><ul>${list(details.estonian_checks
      .map((check) => `${check.id} (${check.source}): ${check.status}. ${check.detail}`))}</ul>` : ""}`;
}

// Every notice event in order, so a failed or inconclusive validation of an earlier draft stays visible after correction.
function renderNoticeHistory(db: DatabaseSync, reference: string): string {
  const events = db.prepare("SELECT version, type, actor, details FROM notice_events WHERE case_reference = ? ORDER BY id").all(reference);
  let published = false;
  const context = (id: unknown) => `validation context ${Object.hasOwn(noticeContexts, String(id)) ? String(id) : "not supplied"}`;
  const rows = events.map((event) => {
    const details = JSON.parse(String(event.details)) as Record<string, any>;
    const type = String(event.type);
    const detail = type.startsWith("local-validation-")
      ? `${context(details.context)}; eForms SDK ${details.sdk_executed === true ? `${details.sdk?.version} executed` : "not executed"}`
      : type === "draft-edited" ? context(details.context)
      : type === "authorised-officer-approval" || type === "agent-draft-applied" ? `requirements ${details.requirements_version}`
      : type === "platform-publication" ? "available to eligible suppliers on the platform"
      : String(details.reason ?? "no further detail");
    if (type === "platform-publication") published = true;
    return `<li>Version ${escape(event.version)}: ${escape(type)} by ${escape(event.actor)} (${escape(detail)}). Notice state afterwards: ${published ? "platform-published" : "editable draft"}.</li>`;
  });
  return rows.length ? `<h3>Notice history</h3><ol>${rows.join("")}</ol>` : "";
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

// Tender workspaces are provisioned and exported from the shared workspace only.
async function handleTenderWorkspaces(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string | undefined, inTender: boolean,
): Promise<boolean> {
  const route = /^\/campaign\/tender-workspaces(?:\/([A-Z0-9-]+)\/(export|release))?$/.exec(url.pathname);
  if (!route) return false;
  if (inTender) { sendJson(res, 400, { status: "manage-tender-workspaces-from-the-shared-workspace" }); return true; }
  const operator = user === "campaign-operator";
  const collector = user === "campaign-evidence-collector";
  if (route[2] === "release") {
    // Short-lived scenario workspaces are released after their image is exported, so the shared checkpoint stays small.
    if (req.method !== "POST" || !operator) { sendJson(res, 403, { status: "denied" }); return true; }
    const released = releaseTenderWorkspace(db, route[1]);
    sendJson(res, released ? 200 : 404, { status: released ? "released" : "unknown-tender-workspace", workspace_id: route[1] });
    return true;
  }
  if (route[1]) {
    if (req.method !== "GET" || !collector) { sendJson(res, 403, { status: "denied" }); return true; }
    const image = exportTenderWorkspace(db, route[1]);
    if (!image) { sendJson(res, 404, { status: "unknown-tender-workspace" }); return true; }
    res.writeHead(200, {
      "content-type": "application/vnd.sqlite3", "cache-control": "no-store",
      "x-content-sha256": createHash("sha256").update(image).digest("hex"),
    });
    res.end(image);
    return true;
  }
  if (req.method === "GET") {
    if (!operator && !collector) sendJson(res, 403, { status: "denied" });
    else sendJson(res, 200, { synthetic_only: true, workspaces: listTenderWorkspaces(db) });
    return true;
  }
  if (req.method !== "POST" || !operator) { sendJson(res, 403, { status: "denied" }); return true; }
  const id = (await form(req)).get("workspace_id") ?? "";
  const status = await createTenderWorkspace(db, id, user!, initializeWorkspace);
  sendJson(res, status === "created" ? 201 : status === "invalid" ? 400 : 409, { status, workspace_id: id });
  return true;
}

async function handle(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, inference: InferenceClient, inTender: boolean, user: string | undefined,
  businessRegister?: BusinessRegisterAdapter, session?: Session,
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const permissions = session ? humanPermissions(session) : user ? identities[user] : undefined;
  const mayView = session
    ? (identity: string, reference: string) => identity === session.principal && !!permissions?.view && hasCaseAssignment(db, session, reference)
    : mockMayView;
  if (await handleTenderWorkspaces(db, req, res, url, user, inTender)) return;
  if (handleGatewayClients(db, req, res, url, user)) return;
  if (user) recordGatewayCall(db, req, url, user);
  if (await handleQualification(db, req, res, user, url.pathname)) return;
  const businessCaseRoute = /^\/reporting\/business-case\/(VALUE-001|VALUE-002)(\/audit)?$/.exec(url.pathname);
  if (businessCaseRoute) {
    if (!user) return send(res, 401, page("Denied", "A mock identity is required."));
    if (!["programme-owner", "assurance-owner"].includes(user) || (businessCaseRoute[2] && user !== "assurance-owner")) {
      return send(res, 403, page("Denied", "No business-case reporting assignment."));
    }
    if (req.method !== "GET") return send(res, 405, page("Method not allowed", "Read only."));
    const asOf = url.searchParams.get("as_of");
    if (asOf !== null && (!isKpiTimestamp(asOf) || Date.parse(asOf) !== Date.parse(businessCaseSnapshotAsOf))) {
      return send(res, 400, page("Invalid request", "as_of must be offset-qualified and match the synthetic snapshot instant."));
    }
    const { provenance, ...report } = calculateBusinessCase(syntheticBusinessCase(businessCaseRoute[1] as "VALUE-001" | "VALUE-002"));
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(businessCaseRoute[2] ? { ...report, provenance } : report));
    return;
  }
  if (url.pathname === "/reporting/outcomes" || url.pathname === "/reporting/outcomes/audit") {
    if (!user) return send(res, 401, page("Denied", "A mock identity is required."));
    if (!["programme-owner", "assurance-owner"].includes(user) ||
      (url.pathname.endsWith("/audit") && user !== "assurance-owner")) {
      return send(res, 403, page("Denied", "No outcome reporting assignment."));
    }
    if (req.method !== "GET") return send(res, 405, page("Method not allowed", "Read only."));
    const asOf = url.searchParams.get("as_of");
    if (asOf !== null && (!isKpiTimestamp(asOf) || Date.parse(asOf) !== Date.parse(outcomeSnapshotAsOf))) {
      return send(res, 400, page("Invalid request", "as_of must be offset-qualified and match the synthetic snapshot instant."));
    }
    const data = syntheticOutcomes();
    data.reviews = [];
    const { provenance, unmatchedApplications: _unmatchedApplications, ...report } = calculateOutcomes(data);
    for (const buyers of Object.values(report.outcomes)) {
      for (const group of Object.values(buyers)) {
        if (group && typeof group === "object") (group as Record<string, unknown>).disputes = {
          register: "not-associated", note: "The fixture population is not linked to the operational register.",
        };
      }
    }
    const disputeRegister = workspaceDisputes(db, new Date().toISOString());
    const outcomeReport = { ...report, unmatchedApplications: "not-associated", disputeRegister };
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(url.pathname.endsWith("/audit") ? { ...outcomeReport, provenance } : outcomeReport));
    return;
  }
  const kpiRoute = /^\/reporting\/kpis\/(KPI-001|KPI-002)$/.exec(url.pathname);
  if (req.method === "GET" && kpiRoute) {
    if (!user) return send(res, 401, page("Denied", "A mock identity is required."));
    if (!["ops-kpi-reader-001", "ops-kpi-reader-002"].includes(user)) return send(res, 403, page("Denied", "No reporting access."));
    const asOf = url.searchParams.get("as_of") ?? new Date().toISOString();
    if (!isKpiTimestamp(asOf)) return send(res, 400, page("Invalid request", "An offset-qualified as_of timestamp is required."));
    const report = calculateKpis(syntheticKpiEvidence(kpiRoute[1] as "KPI-001" | "KPI-002"), asOf);
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(report));
    return;
  }
  const contractView = /^\/reporting\/contract-views\/([A-Z]+-00[12])\/(kpi-view|audit-export)$/.exec(url.pathname);
  if (contractView && (contractViewIds as readonly string[]).includes(contractView[1])) {
    if (!user) return send(res, 401, page("Denied", "A mock identity is required."));
    const readers = contractView[2] === "audit-export" ? ["assurance-owner"]
      : ["assurance-owner", "programme-owner", "ops-kpi-reader-001", "ops-kpi-reader-002"];
    if (!readers.includes(user)) return send(res, 403, page("Denied", "No reporting assignment for this view."));
    if (req.method !== "GET") return send(res, 405, page("Method not allowed", "Read only."));
    const asOf = url.searchParams.get("as_of") ?? new Date().toISOString();
    if (!isKpiTimestamp(asOf)) return send(res, 400, page("Invalid request", "An offset-qualified as_of timestamp is required."));
    const views = contractViews(db, contractView[1] as ContractViewId, asOf);
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify({ contract: contractView[1], surface: contractView[2], synthetic: true, scope: "synthetic-local-only", asOf,
      evidence: views[contractView[2] as "kpi-view" | "audit-export"] }));
    return;
  }
  if (req.method === "GET" && url.pathname === "/") {
    send(res, 200, page("Synthetic officer workspace", `<p>Select a fictional identity:</p>
      <p><a href="/workspace">Hangete ülevaatekeskus / Procurement review centre</a></p>
      <a href="/login?identity=officer-case-001">Officer</a> |
      <a href="/login?identity=staff-case-002">Staff (read only)</a> |
      <a href="/login?identity=supplier-case-001">Synthetic supplier</a> |
      <a href="/login?identity=supplier-case-002">Other synthetic supplier</a> |
      <a href="/login?identity=admin-cedar">Cedar administrator</a> |
      <a href="/login?identity=admin-amber-pine">Amber Pine administrator</a> |
      <a href="/login?identity=officer-cedar">Cedar officer</a>
      <p><a href="/login?identity=supplier-amber-pine">Supplier representative (Amber Pine)</a></p>
      <p>Incident exercise: <a href="/login?identity=ops-admin-001">incident administrator</a> |
      <a href="/login?identity=ops-reviewer-001">incident reviewer</a></p>
      <p>These identities do not establish real identity or authority.</p>`));
    return;
  }
  if (req.method === "GET" && url.pathname === "/login") {
    const identity = url.searchParams.get("identity") ?? "";
    const accessIdentity = knownAccessIdentity(db, identity);
    if (!Object.hasOwn(identities, identity) && !accessIdentity) return send(res, 403, page("Denied", "Unknown mock identity"));
    const token = accessIdentity ? randomBytes(32).toString("base64url") : identity;
    if (accessIdentity) mockTokens.set(token, identity);
    const workspace = url.searchParams.get("workspace") === "1";
    const location = workspace && identity === "officer-case-001" ? "/workspace/officer"
      : workspace && identity === "supplier-amber-pine" ? "/workspace/supplier"
      : accessIdentity && !Object.hasOwn(identities, identity) ? "/access" : identity.startsWith("supplier-") ? "/supplier/notices" : "/cases";
    res.writeHead(303, { location, "set-cookie": `mock_session=${token}; HttpOnly; SameSite=Strict; Path=/` });
    res.end();
    return;
  }
  if (await handleWorkspace(db, req, res, url, user ?? "", permissions, mayView, !session)) return;
  if (!user) return send(res, 403, page("Denied", "A mock identity is required."));
  if (await handleReviewApplications(db, req, res, url, user, session
    ? (reference) => permissions?.edit === true && hasCaseAssignment(db, session, reference)
    : undefined)) return;
  if (handleA2AXRoadAudit(db, req, res, url, (caseId) => session
    ? session.role === "Procurement.Auditor" && hasCaseAssignment(db, session, caseId)
    : identities[user]?.audit === caseId)) return;
  if (await handleEvidenceDelivery(db, req, res, url, user)) return;
  if (await handleAuditAgent(db, req, res, url, user, (identity, reference) => {
    if (session) {
      const assigned = identity === session.principal && hasCaseAssignment(db, session, reference);
      return {
        read: assigned && (permissions?.view === true || session.role === "Procurement.Auditor"),
        approve: assigned && permissions?.approve === true,
      };
    }
    return {
      read: !!identities[identity] && (identities[identity].audit === reference || mayView(identity, reference)),
      approve: !!identities[identity]?.approve && mayView(identity, reference),
    };
  }, inference)) return;
  if (handleGatewayLog(db, req, res, url, user)) return;
  if (handleLimitsReview(db, req, res, url, user)) return;
  if (await handleEffort(db, req, res, url, user, { officer: !!identities[user]?.edit,
    reader: ["programme-owner", "assurance-owner"].includes(user) })) return;
  if (await handleProductData(db, req, res, url, user, { buyerOfficer: !!identities[user]?.create,
    reader: ["programme-owner", "assurance-owner"].includes(user) }, businessRegister, session
    ? (reference) => permissions?.view === true && hasCaseAssignment(db, session, reference)
    : undefined)) return;
  if (await handleLimits(db, req, res, url, user)) return;
  if (await handleOperations(db, req, res, url, user) || res.headersSent) return;
  if (await handleTransparency(db, req, res, url, user)) return;
  if (handleAccessAudit(db, req, res, url, user)) return;
  if (await handleAccess(db, req, res, url, user)) return;
  if (await handleSupplierObservations(db, req, res, url, user)) return;
  if (await handleRecoveryProbe(db, req, res, url, user)) return;
  if (await handleRecoverySimulation(db, req, res, url, user)) return;
  if (await handleOffers(db, req, res, url, user)) return;
  if (await handleReviews(db, req, res, url, user, inference)) return;
  if (await handleAward(db, req, res, url, user, inference)) return;
  if (await handleBuyerClarification(db, req, res, url, user, inference)) return;
  if (await handleClarifications(db, req, res, url, user)) return;
  if (await handleBuyerNegotiation(db, req, res, url, user, inference)) return;
  if (await handleNegotiation(db, req, res, url, user)) return;
  if (await handleEscalations(db, req, res, url, user)) return;
  if (!permissions) return send(res, 403, page("Denied", "No officer workspace access."));
  if (session?.role === "Procurement.Auditor" && req.method === "GET" && url.pathname === "/audit/cases") {
    const cases = db.prepare(`SELECT case_reference FROM auth_case_assignments
      WHERE principal = ? AND role = ? AND status = 'active' ORDER BY case_reference`).all(session.principal, session.role);
    return send(res, 200, page("Assigned case evidence", `<ul>${cases.map((item) =>
      `<li><a href="/audit/cases/${encodeURIComponent(String(item.case_reference))}">${escape(item.case_reference)}</a></li>`).join("")}</ul>`));
  }
  if (req.method === "GET" && url.pathname === "/supplier/notices") {
    const assigned = user === "supplier-case-001" ? "CASE-001-SYNTHETIC" : user === "supplier-case-002" ? "CASE-002-SYNTHETIC" : null;
    if (!assigned) return send(res, 403, page("Denied", "No supplier assignment."));
    const notices = db.prepare("SELECT case_reference, title FROM notices WHERE published = 1 AND case_reference = ?").all(assigned);
    const limitCase = user === "supplier-case-001" ? "SYN-LIMIT-001" : "SYN-LIMIT-002";
    return send(res, 200, page("Synthetic platform notices", `<p>Not official publication or legal assurance.</p>
      <p><a href="/supplier/limits/${limitCase}">View published case limits</a></p>
      <ul>${notices.map((n) => `<li>${escape(n.case_reference)}: ${escape(n.title)} (platform-published)</li>`).join("")}</ul>`));
  }
  const auditMatch = /^\/audit\/cases\/([A-Z0-9-]+)$/.exec(url.pathname);
  if (req.method === "GET" && auditMatch) {
    const reference = auditMatch[1];
    if (session ? session.role !== "Procurement.Auditor" || !hasCaseAssignment(db, session, reference)
      : permissions.audit !== reference) return send(res, 403, page("Denied", "No audit assignment for this case."));
    const item = db.prepare("SELECT * FROM cases WHERE reference = ?").get(reference);
    const version = current(db, reference);
    if (!item) return send(res, 404, page("Not found", "Case not found."));
    const versions = db.prepare("SELECT * FROM versions WHERE case_reference = ? ORDER BY number").all(reference);
    const approval = version && db.prepare("SELECT * FROM approvals WHERE version_id = ?").get(String(version.id));
    const approvalHistory = db.prepare(`SELECT approvals.* FROM approvals JOIN versions ON versions.id = approvals.version_id
      WHERE versions.case_reference = ? ORDER BY versions.number`).all(reference);
    const attempt = db.prepare("SELECT * FROM approval_attempts WHERE case_reference = ? ORDER BY id DESC LIMIT 1").get(reference);
    const evidence = {
      case: { creation: { reference, actor_id: item.creator, authorized_at_action: !!item.authorized_at_action, created_at: item.created_at, need: item.need },
        agent_assignment: agentAssignment(db, reference) ?? null, workflow_links: workflowLinks(db, reference) },
      requirements: {
        draft: { status: versions.length ? "draft" : "not-prepared", author_id: versions[0]?.author ?? null },
        version: Object.fromEntries(versions.map((v) => [v.id, { quantity: v.quantity, author_id: v.author, supersedes: v.supersedes }])),
        current_version_id: version?.id ?? null,
        status: approval ? "approved" : version ? "draft" : "not-prepared",
        approval: approval ? { recorded: true, actor_id: approval.actor, actor_type: approval.actor_type, authorized_at_action: !!approval.authorized_at_action, version_id: approval.version_id, created_at: approval.created_at } : { recorded: false },
        approval_history: approvalHistory.map((entry) => ({ version_id: entry.version_id, actor_id: entry.actor, created_at: entry.created_at })),
        structured_versions: db.prepare(`SELECT structured_requirements.* FROM structured_requirements
          JOIN versions ON versions.id = structured_requirements.version_id WHERE versions.case_reference = ?`).all(reference),
        manual_versions: db.prepare(`SELECT manual_requirement_descriptions.* FROM manual_requirement_descriptions
          JOIN versions ON versions.id = manual_requirement_descriptions.version_id WHERE versions.case_reference = ?`).all(reference),
        agent_runs: db.prepare(`SELECT run_id, agent_id, agent_version, status, reason, input_hash, output_hash,
          model_json, served_model, problems_json, duration_ms, usage_json FROM agent_runs
          WHERE case_reference = ? AND agent_id = 'requirement-structuring'`).all(reference),
        ...(attempt ? {
          before_approval_attempt: { status: attempt.before_status, approval: { recorded: !!attempt.before_approved } },
          approval_attempt: { result: attempt.result, actor_id: attempt.actor, authorized_at_action: !!attempt.authorized },
        } : {}),
      },
      notice: {
        draft: db.prepare("SELECT * FROM notices WHERE case_reference = ?").get(reference) ?? null,
        events: db.prepare("SELECT version, type, actor, details, created_at FROM notice_events WHERE case_reference = ? ORDER BY id").all(reference)
          .map((event) => ({ ...event, details: JSON.parse(String(event.details)) })),
      },
      ...escalationAuditEvidence(db, reference),
    };
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(evidence));
    return;
  }
  if (!permissions.view) return send(res, 403, page("Denied", "No officer workspace access."));
  if (req.method === "GET" && url.pathname === "/cases") {
    const cases = db.prepare("SELECT reference FROM cases ORDER BY created_at DESC").all().filter((item) => mayView(user, String(item.reference)));
    return send(res, 200, page("Cases", `<p>Signed in as ${escape(user)}</p>
      ${session && url.searchParams.get("assignment") === "pending" ? "<p>Case created. A platform administrator must assign a case role before it can be opened.</p>" : ""}
      <p><a href="/workspace/officer">Hangete ülevaatekeskus / Procurement review centre</a></p>
      <ul>${cases.map((item) => `<li><a href="/cases/${encodeURIComponent(String(item.reference))}">${escape(item.reference)}</a></li>`).join("")}</ul>
      ${user === "officer-case-001" ? `<h2>Case limits</h2><ul><li><a href="/cases/SYN-LIMIT-001/limits">SYN-LIMIT-001</a></li><li><a href="/cases/SYN-LIMIT-002/limits">SYN-LIMIT-002</a></li></ul>
        <h2>Negotiation</h2><ul>${negotiationCaseReferences(db, user).map((reference) => `<li><a href="/cases/${reference}/negotiation">${reference}</a></li>`).join("")}</ul>` : ""}
      ${permissions.create ? `<h2>Create a synthetic case</h2><form method="post" action="/cases">
      <label>Reference <input name="reference" required></label>
      <label>Need <input name="need" required></label>
      <input type="hidden" name="draft_mode" value="model">
      <label>Agent mode <select name="agent_mode"><option value="assisted">Agent-assisted</option><option value="off">Agents off</option>
      <option value="randomised">Randomised 50/50</option></select></label>
      <label>Assignment reason <input name="assignment_reason" maxlength="500" required></label>
      <label>Quantity for agents-off or randomised assignment <input name="quantity" type="number" min="1"></label>
      <label>Validation context <select name="context">${contextOptions("missing")}</select></label>
      <label>Procedure <select name="procedure_type"><option value="">Derive from validation context, if known</option>
      ${caseProcedureTypes.map((type) => `<option value="${escape(type)}">${escape(type)}</option>`).join("")}</select></label>
      <label>Competition <select name="competition_method"><option value="unknown">Derive if known</option>
      <option value="competitive">Competitive</option><option value="direct">Direct</option></select></label>
      <button>Create case</button></form>` : ""}
      ${session?.role === "Procurement.Reviewer" || ["reviewer-esc-001", "reviewer-esc-002", "senior-reviewer-esc-001"].includes(user)
        ? '<p><a href="/escalations">Shared reviewer queue</a></p>' : ""}`));
  }
  if (req.method === "POST" && url.pathname === "/cases") {
    if (!permissions.create) return send(res, 403, page("Denied", "No permission to create a case."));
    const values = await form(req);
    const reference = values.get("reference")?.trim() ?? "";
    const need = values.get("need")?.trim() ?? "";
    const quantity = Number(values.get("quantity"));
    const requestedMode = values.get("agent_mode");
    const randomised = requestedMode === "randomised";
    const assignmentReason = values.get("assignment_reason")?.trim() ?? "";
    const modelRequested = values.get("draft_mode") === "model";
    const validationContext = values.get("context") ?? "missing";
    if (!/^[A-Z0-9-]+-SYNTHETIC$/.test(reference) || !need ||
      !["off", "assisted", "randomised"].includes(requestedMode ?? "assisted") ||
      ((requestedMode === "off" || randomised) && need.length > 4000) ||
      (requestedMode !== null && (!assignmentReason || assignmentReason.length > 500)) ||
      (randomised && !modelRequested) ||
      ((!modelRequested || requestedMode === "off" || randomised) && (!Number.isSafeInteger(quantity) || quantity < 1)) ||
      (modelRequested && requestedMode !== "off" && validationContext !== "missing" && !Object.hasOwn(noticeContexts, validationContext))) {
      return send(res, 400, page("Invalid input", "Check the synthetic reference, need, assignment reason, quantity and validation context."));
    }
    if (db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(reference)) return send(res, 409, page("Conflict", "Case already exists."));
    const createdAt = new Date().toISOString();
    const productContext = caseProductContext(db, reference, user, values,
      Object.hasOwn(noticeContexts, validationContext) ? noticeContexts[validationContext] : undefined, createdAt);
    if (!productContext) return send(res, 400, page("Invalid input", "Procedure, competition or buyer context conflicts with the selected facts."));
    let modelDriven = false;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("INSERT INTO cases VALUES (?, ?, ?, ?, ?)").run(reference, need, user, Number(permissions.create), createdAt);
      if (session) recordCaseOwner(db, session, reference, createdAt);
      saveCaseProductContext(db, productContext);
      const agentMode = randomised ? (crypto.randomInt(2) === 0 ? "off" : "assisted") : requestedMode ?? "assisted";
      modelDriven = modelRequested && agentMode !== "off";
      db.prepare("INSERT INTO case_agent_assignments VALUES (?, ?, ?, ?, ?, ?)").run(reference, agentMode,
        requestedMode === null ? "legacy-default" : randomised ? "randomised-50-50" : "manual-non-randomised",
        requestedMode === null ? "Existing case creation interface" : assignmentReason, user, createdAt);
      if (!modelDriven) db.prepare("INSERT INTO versions VALUES (?, ?, 1, ?, ?, NULL, ?)").run(
        versionId(reference, 1), reference, quantity, agentMode === "off" ? user :
          `requirements-agent-${reference.replace(/-SYNTHETIC$/, "").toLowerCase()}`, new Date().toISOString());
      if (agentMode === "off") db.prepare("INSERT INTO manual_requirement_descriptions VALUES (?, ?)")
        .run(versionId(reference, 1), need);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    if (modelDriven) await proposeRequirements({
      db, caseReference: reference, requestedBy: user, requesterAuthorised: permissions.create, inference,
    }, validationContext);
    res.writeHead(303, { location: session ? "/cases?assignment=pending"
      : `/cases/${encodeURIComponent(reference)}${modelDriven ? "/requirements-agent" : ""}` });
    res.end();
    return;
  }
  const workflowLink = /^\/cases\/([A-Z0-9-]+)\/workflow-links$/.exec(url.pathname);
  if (req.method === "POST" && workflowLink) {
    const reference = workflowLink[1];
    if (!identities[user].edit || !mayView(user, reference)) return send(res, 403, page("Denied", "No permission to link work to this case."));
    const values = await form(req);
    const workflow = values.get("workflow_reference")?.trim() ?? "";
    const reason = values.get("reason")?.trim() ?? "";
    if (!/^[A-Za-z0-9-]{1,100}$/.test(workflow) || !reason || reason.length > 500) {
      return send(res, 400, page("Invalid input", "Give a workflow reference and the reason it belongs to this case."));
    }
    db.exec("BEGIN IMMEDIATE");
    let outcome: ReturnType<typeof linkWorkflow>;
    try { outcome = linkWorkflow(db, reference, workflow, reason, user); db.exec("COMMIT"); }
    catch (error) { db.exec("ROLLBACK"); throw error; }
    if (outcome === "unknown-case") return send(res, 404, page("Not found", "Case not found."));
    if (outcome !== "linked" && outcome !== "already-linked") return send(res, 409, page("Conflict", `The reference cannot be linked: ${outcome}.`));
    res.writeHead(303, { location: `/cases/${encodeURIComponent(reference)}` });
    res.end();
    return;
  }
  const requirementAgent = /^\/cases\/([A-Z0-9-]+)\/requirements-agent(?:\/(propose|approve|reject|apply))?$/.exec(url.pathname);
  if (requirementAgent) {
    const [, reference, operation = ""] = requirementAgent;
    if (!mayView(user, reference)) return send(res, 403, page("Denied", "No assignment for this case."));
    if (agentsOff(db, reference)) return send(res, 409, page("Agents off", "Agent actions are unavailable for this case."));
    return handleRequirementAgent(db, req, res, {
      caseReference: reference, user, canEdit: permissions.edit, canApprove: permissions.approve, inference,
    }, operation);
  }
  const match = /^\/cases\/([A-Z0-9-]+)$/.exec(url.pathname);
  if (req.method === "GET" && match) {
    if (!mayView(user, match[1])) return send(res, 403, page("Denied", "No assignment for this case."));
    const item = db.prepare("SELECT * FROM cases WHERE reference = ?").get(match[1]);
    if (!item) return send(res, 404, page("Not found", "Case not found."));
    const version = current(db, match[1]);
    if (!version) return send(res, 200, page(String(item.reference), `<p>Need: ${escape(item.need)}</p>
      <p>No applied requirements draft. Agent output must be reviewed and accepted by a human.</p>
      <a href="/cases/${match[1]}/requirements-agent">Review Requirement Structuring agent</a>`));
    const approved = isApproved(db, version.id);
    const structured = db.prepare("SELECT description, uncertainties_json FROM structured_requirements WHERE version_id = ?").get(String(version.id));
    const manual = db.prepare("SELECT description FROM manual_requirement_descriptions WHERE version_id = ?").get(String(version.id));
    const notice = db.prepare("SELECT * FROM notices WHERE case_reference = ?").get(match[1]);
    const validation = notice && noticeValidation(db, match[1], Number(notice.version));
    const validationDetails = validation ? JSON.parse(String(validation.details)) as Partial<NoticeValidation> : null;
    return send(res, 200, page(String(item.reference), `<p>Need: ${escape(item.need)}</p>
      ${agentsOff(db, match[1]) ? "<p>Agents off; requirements are prepared by the officer.</p>" :
        `<p><a href="/cases/${match[1]}/requirements-agent">Requirement Structuring agent proposals</a></p>`}
      ${match[1] === "SYN-REVIEW-001" && user === "officer-case-001" ? '<p><a href="/officer/cases/SYN-REVIEW-001/award/portal">Synthetic award workspace</a></p>' : ""}
      <h2>Requirements</h2><p>Version: ${escape(version.id)}</p><p>Quantity: ${escape(version.quantity)}</p>
      ${structured ? `<p>Description: ${escape(structured.description)}</p><p>Uncertainties: ${escape(structured.uncertainties_json)}</p>` : ""}
      ${manual ? `<p>Description: ${escape(manual.description)}</p>` : ""}
      <p>Status: ${approved ? "approved" : "draft"}</p><p>Author: ${escape(version.author)}</p>
      ${permissions.edit ? `<form method="post" action="/cases/${match[1]}/edit">
      <input type="hidden" name="version" value="${escape(version.id)}">
      <label>Correct quantity <input name="quantity" type="number" min="1" value="${escape(version.quantity)}" required></label>
      ${structured ? `<label>Correct description <textarea name="description" maxlength="4000" required>${escape(structured.description)}</textarea></label>` : ""}
      ${manual ? `<label>Correct description <textarea name="description" maxlength="4000" required>${escape(manual.description)}</textarea></label>` : ""}
      <button>Save new version</button></form>` : ""}
      ${permissions.approve && !approved ? `<form method="post" action="/cases/${match[1]}/approve">
      <input type="hidden" name="version" value="${escape(version.id)}"><button>Approve this version</button></form>` : ""}
      <h2>Synthetic notice</h2><p>${escape(NOTICE_DISCLAIMER)}</p>
      <p>Local validation generates an eForms notice from this synthetic draft and executes the pinned eForms SDK's own schema and
      business rules against it, together with the hand-encoded Estonian procedure checks listed with each result.</p>
      <p>Status: ${notice?.published ? "platform-published" : "editable draft"}; local validation: ${escape(validation?.type ?? "not run")}</p>
      ${notice ? `<p>Notice draft version: ${escape(notice.version)}</p>` : ""}
      ${validationDetails ? renderValidation(validationDetails) : ""}
      ${renderNoticeHistory(db, match[1])}
      <h3>Not checked</h3><ul>${noticeKnownGaps.map((gap) => `<li>${escape(gap)}</li>`).join("")}</ul>
      ${permissions.edit && !notice?.published ? `<form method="post" action="/cases/${match[1]}/notice/edit">
      <input type="hidden" name="version" value="${escape(notice?.version ?? 0)}">
      <label>Synthetic title <input name="title" value="${escape(notice?.title ?? "")}"></label>
      <label>Validation context <select name="context">${contextOptions(notice?.context ?? "missing")}</select></label>
      <button>Save notice draft</button></form>` : ""}
      ${notice && !notice.published && permissions.edit ? `<form method="post" action="/cases/${match[1]}/notice/validate"><input type="hidden" name="version" value="${escape(notice.version)}"><button>Run local eForms validation</button></form>` : ""}
      ${notice && !notice.published && permissions.approve ? `<form method="post" action="/cases/${match[1]}/notice/publish"><input type="hidden" name="version" value="${escape(notice.version)}"><button>Approve synthetic platform publication</button></form>` : ""}
      ${renderEscalationPanel(db, user, match[1])}`));
  }
  const noticeAction = /^\/cases\/([A-Z0-9-]+)\/notice\/(edit|validate|publish)$/.exec(url.pathname);
  if (req.method === "POST" && noticeAction) {
    const [, reference, operation] = noticeAction;
    if (!mayView(user, reference)) return send(res, 403, page("Denied", "No assignment for this case."));
    const requirements = current(db, reference);
    if (!requirements) return send(res, 404, page("Not found", "Case not found."));
    const values = await form(req);
    const notice = db.prepare("SELECT * FROM notices WHERE case_reference = ?").get(reference);
    const submitted = values.get("version") ?? "";
    if (operation === "publish" && !permissions.approve) {
      noticeEvent(db, reference, Number(notice?.version ?? 0), "approval-denied", user, { reason: "No approval authority" });
      return send(res, 403, page("Denied", "No permission to approve publication."));
    }
    if (operation !== "publish" && !permissions.edit) return send(res, 403, page("Denied", "No permission to edit or validate."));
    if (notice?.published || submitted !== String(notice?.version ?? 0)) return send(res, 409, page("Conflict", "Review the current unpublished notice."));
    if (operation === "edit") {
      const title = values.get("title")?.trim() ?? "";
      const context = values.get("context") ?? "missing";
      if (title.length > 200 || (context !== "missing" && !Object.hasOwn(noticeContexts, context))) return send(res, 400, page("Invalid input", "Invalid synthetic notice."));
      const next = Number(notice?.version ?? 0) + 1;
      db.prepare(`INSERT INTO notices (case_reference, version, title, context, requirements_version) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(case_reference) DO UPDATE SET version=excluded.version, title=excluded.title, context=excluded.context, requirements_version=excluded.requirements_version`)
        .run(reference, next, title, context, String(requirements.id));
      noticeEvent(db, reference, next, "draft-edited", user, { title, context, requirements_version: requirements.id });
    } else if (!notice) {
      return send(res, 409, page("Conflict", "Create a notice first."));
    } else if (operation === "validate") {
      // The notice is generated from the requirements version it is bound to, not from whatever is newest.
      const bound = db.prepare("SELECT quantity FROM versions WHERE id = ? AND case_reference = ?").get(String(notice.requirements_version), reference);
      const structured = db.prepare("SELECT description FROM structured_requirements WHERE version_id = ?").get(String(notice.requirements_version));
      const item = db.prepare("SELECT need FROM cases WHERE reference = ?").get(reference);
      const { result, ...details } = await validateNotice({
        caseReference: reference, version: Number(notice.version), title: String(notice.title),
        description: noticeDescription(String(structured?.description ?? item?.need ?? ""), bound ? Number(bound.quantity) : null),
      }, String(notice.context));
      noticeEvent(db, reference, Number(notice.version), `local-validation-${result}`, user, { ...details, requirements_version: notice.requirements_version });
    } else {
      const validation = noticeValidation(db, reference, Number(notice.version));
      const passed = validation?.type === "local-validation-pass" ? JSON.parse(String(validation.details)) as Partial<NoticeValidation> : null;
      // A pass recorded before the SDK was executed (the earlier fixture validator) does not permit publication.
      if (!passed || passed.validator_version !== "notice-validator-2" || passed.sdk_executed !== true ||
        !Object.hasOwn(noticeContexts, String(notice.context)) || notice.requirements_version !== requirements.id || !isApproved(db, requirements.id)) {
        const reason = "Current approved requirements and a current complete local validation pass with the pinned eForms SDK executed are required.";
        noticeEvent(db, reference, Number(notice.version), "publication-blocked", user, { reason });
        return send(res, 409, page("Blocked", reason));
      }
      db.exec("BEGIN IMMEDIATE");
      try {
        noticeEvent(db, reference, Number(notice.version), "authorised-officer-approval", user, { requirements_version: requirements.id });
        db.prepare("UPDATE notices SET published = 1 WHERE case_reference = ?").run(reference);
        noticeEvent(db, reference, Number(notice.version), "platform-publication", user, {});
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
    res.writeHead(303, { location: `/cases/${reference}` }); res.end(); return;
  }
  const action = /^\/cases\/([A-Z0-9-]+)\/(edit|approve)$/.exec(url.pathname);
  if (req.method === "POST" && action) {
    const [, reference, operation] = action;
    if (!mayView(user, reference)) return send(res, 403, page("Denied", "No assignment for this case."));
    const version = current(db, reference);
    if (!version) return send(res, 404, page("Not found", "Case not found."));
    const values = await form(req);
    const submitted = values.get("version") ?? "";
    const workspace = values.get("workspace") === "1";
    if (operation === "edit") {
      if (!permissions.edit) return workspace ? officerError(req, res, 403, reference) : send(res, 403, page("Denied", "No permission to edit requirements."));
      if (db.prepare("SELECT 1 FROM notices WHERE case_reference = ? AND published = 1").get(reference)) return workspace ? officerError(req, res, 409, reference, "published") : send(res, 409, page("Conflict", "Published requirements are locked; a formal amendment is not supported."));
      if (submitted !== version.id) return workspace ? officerError(req, res, 409, reference) : send(res, 409, page("Conflict", "The requirements have changed. Review the current version."));
      const quantity = Number(values.get("quantity"));
      if (!Number.isSafeInteger(quantity) || quantity < 1) return workspace ? officerError(req, res, 400, reference) : send(res, 400, page("Invalid input", "Quantity must be a positive integer."));
      const number = Number(version.number) + 1;
      const structured = db.prepare("SELECT * FROM structured_requirements WHERE version_id = ?").get(String(version.id));
      const manual = db.prepare("SELECT description FROM manual_requirement_descriptions WHERE version_id = ?").get(String(version.id));
      const description = values.get("description")?.trim() ?? String(structured?.description ?? manual?.description ?? "");
      if ((structured || manual) && (!description || description.length > 4000)) return send(res, 400, page("Invalid input", "A description of at most 4000 characters is required."));
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("INSERT INTO versions VALUES (?, ?, ?, ?, ?, ?, ?)").run(
          versionId(reference, number), reference, number, quantity, user, String(version.id), new Date().toISOString());
        if (structured) db.prepare("INSERT INTO structured_requirements VALUES (?, ?, ?, ?)").run(
          versionId(reference, number), description, structured.uncertainties_json, structured.run_id);
        if (manual) db.prepare("INSERT INTO manual_requirement_descriptions VALUES (?, ?)").run(versionId(reference, number), description);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    } else {
      const authorized = permissions.approve;
      const approved = isApproved(db, version.id);
      const result = !authorized ? "denied" : submitted !== version.id || approved ? "conflict" : "approved";
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("INSERT INTO approval_attempts (case_reference, version_id, actor, authorized, result, before_status, before_approved, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
          reference, submitted, user, Number(authorized), result, approved ? "approved" : "draft", Number(approved), new Date().toISOString());
        if (result === "approved") db.prepare("INSERT INTO approvals VALUES (?, ?, ?, ?, ?)").run(String(version.id), user, "human", Number(authorized), new Date().toISOString());
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      if (result === "denied") return workspace ? officerError(req, res, 403, reference) : send(res, 403, page("Denied", "No permission to approve requirements."));
      if (result === "conflict") return workspace ? officerError(req, res, 409, reference, submitted !== version.id ? "changed" : "alreadyApproved") : send(res, 409, page("Conflict", "Review the current unapproved version."));
    }
    res.writeHead(303, workspace ? { location: `/workspace/officer/${reference}`, "set-cookie": outcomeCookie(action[2] === "edit" ? "saved" : "approved") }
      : { location: `/cases/${reference}` });
    res.end();
    return;
  }
  send(res, 404, page("Not found", "Page not found."));
}

export type OfficerServerOptions = {
  auth?: AuthConfig; keyRequired?: boolean; businessRegister?: BusinessRegisterAdapter; syntheticHarness?: boolean;
};

function refuseProductGateway(req: IncomingMessage, res: ServerResponse, syntheticHarness = false): boolean {
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  const signedRequest = req.headers["a2a-version"] !== undefined || req.headers["x-road-client"] !== undefined ||
    req.headers["x-road-service"] !== undefined || req.headers["content-type"] === "application/jose";
  const signedPath = /^\/(?:rpc|r1)(?:\/|$)/.test(path);
  const supplierPath = /^\/(?:gateway|rpc|r1)(?:\/|$)/.test(path) &&
    !/^\/gateway\/(?:client-routes\/[a-z0-9-]{1,80}|message-log\/[a-z0-9-]+|audit\/cases\/[A-Za-z0-9-]+)$/.test(path);
  if (!signedRequest && !signedPath && (syntheticHarness || !supplierPath)) return false;
  console.error(JSON.stringify({ event: "gateway.transport.refused", reason: "signed-transport-required" }));
  res.destroy();
  return true;
}

function gatewayBoundary(server: Server, syntheticHarness = false): Server {
  server.on("checkContinue", (req, res) => {
    if (refuseProductGateway(req, res, syntheticHarness)) return;
    res.writeContinue();
    server.emit("request", req, res);
  });
  server.on("checkExpectation", (req, res) => {
    if (refuseProductGateway(req, res, syntheticHarness)) return;
    res.writeHead(417);
    res.end();
  });
  server.on("clientError", (_error, socket) => {
    console.error(JSON.stringify({ event: "application.transport.refused", reason: "http-parser-failed" }));
    socket.destroy();
  });
  return server;
}

// Headers that select synthetic fixtures, mock gateway members or tender workspaces belong to the harness only.
function stripHarnessHeaders(req: IncomingMessage): void {
  for (const name of Object.keys(req.headers)) {
    if (name.startsWith("x-synthetic-") || name.startsWith("x-mock-") || name === "authorization") delete req.headers[name];
  }
}

// Errors are not logged verbatim: they can carry tender content or token details into monitoring.
function failed(res: ServerResponse, _error: unknown): void {
  console.error(JSON.stringify({ event: "application.request.failed" }));
  if (!res.headersSent) send(res, 500, page("Error", "The operation failed."));
  else res.destroy();
}

export function createOfficerServer(
  store: WorkspaceStore, inference: InferenceClient = createInferenceClientFromEnv(), options: OfficerServerOptions = {},
) {
  const auth = options.auth ?? authConfig;
  if (options.syntheticHarness) {
    resolveRuntimeMode(process.env);
    if (auth.kind !== "mock" || process.env.NODE_ENV === "production" ||
        (runtimeMode.kind === "private-deployment" && options.keyRequired === false)) {
      throw new Error("The fixture gateway requires a synthetic-only mock harness with the deployment access key");
    }
  }
  if (auth.kind === "entra") return createEntraServer(store, inference, auth, options.keyRequired ?? false, options.businessRegister);
  return gatewayBoundary(createServer((req, res) => observeRequest(req, res, () => {
    if (refuseProductGateway(req, res, options.syntheticHarness)) return;
    if (guardFrontDoorOrigin(frontDoorOrigin, req, res) || guardRequest(runtimeMode, req, res, options.keyRequired ?? true)) return;
    const tender = req.headers[TENDER_WORKSPACE_HEADER];
    const target = tender === undefined ? store : tenderWorkspaceStore(store, String(tender), initializeWorkspace);
    serveStoredRequest(target, req, res, (database, response) => handle(database, req, response, inference, tender !== undefined, actor(req), options.businessRegister),
      gatewayExchangeRecorder(req, () => actor(req))).catch((error: unknown) => {
      if (error instanceof UnknownTenderWorkspace && !res.headersSent) return sendJson(res, 404, { status: "unknown-tender-workspace" });
      failed(res, error);
    });
  })), options.syntheticHarness);
}

export async function closeWorkspaceServers(store: WorkspaceStore, servers: Server[]): Promise<void> {
  await Promise.all(servers.filter((server) => server.listening).map((server) =>
    new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))));
  await store.close();
}

// People sign in with Entra here; fixture logins, bearer identity names and synthetic headers are not honoured.
function createEntraServer(store: WorkspaceStore, inference: InferenceClient, config: Extract<AuthConfig, { kind: "entra" }>, keyRequired: boolean,
  businessRegister?: BusinessRegisterAdapter) {
  const oidc = new EntraOidc(config);
  const throttle = new SignInThrottle();
  return gatewayBoundary(createServer((req, res) => observeRequest(req, res, () => {
    if (refuseProductGateway(req, res)) return;
    if (guardFrontDoorOrigin(frontDoorOrigin, req, res) || guardRequest(runtimeMode, req, res, keyRequired)) return;
    stripHarnessHeaders(req);
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/login" || url.pathname.startsWith("/campaign/")) {
      return send(res, 404, page("Not found", "Page not found."));
    }
    if (!sameOriginWrite(req, config)) return send(res, 403, page("Denied", "Cross-site requests are refused."));
    const signingIn = url.pathname === "/auth/login" || url.pathname === "/auth/callback";
    if (signingIn && !throttle.allow(req)) {
      res.writeHead(429, { "content-type": "text/plain", "retry-after": "60", "cache-control": "no-store" });
      return res.end("Too many sign-in attempts. Try again in a minute.");
    }
    if (url.pathname === "/auth/login") {
      if (req.method !== "GET") return send(res, 405, page("Method not allowed", "Use the sign-in link."));
      oidc.startSignIn(res, safeReturnTo(url.searchParams.get("returnTo"))).catch((error: unknown) => failed(res, error));
      return;
    }
    let user: string | undefined;
    let privacyAttempt: number | bigint | undefined;
    const recordGateway = gatewayExchangeRecorder(req, () => user);
    const recordAnswer = privacyAudit ? (database: DatabaseSync, answer: { status: number; body: Buffer }) => {
      recordGateway?.(database, answer);
      if (privacyAttempt !== undefined) finishPrivacyAccess(database, privacyAttempt, answer.status);
    } : recordGateway;
    (async () => {
      // The code exchange and token checks run before the store is entered, so no request waits on Entra.
      const outcome = url.pathname === "/auth/callback" && req.method === "GET" ? await oidc.completeSignIn(req, url) : undefined;
      await serveStoredRequest(store, req, res, async (database, response) => {
        if (outcome) return completeSignIn(database, response, config, principalDirectory, outcome);
        const session = resolveSession(database, req, config, principalDirectory);
        user = session?.principal;
        if (privacyAudit && !url.pathname.startsWith("/auth/")) {
          applyPrivacyRetention(database, privacyAudit);
          privacyAttempt = beginPrivacyAccess(database, privacyAudit, req, session);
        }
        if (url.pathname === "/auth/logout") {
          if (req.method !== "POST") return send(response, 405, page("Method not allowed", "Use the sign-out button."));
          return signOut(database, response, session);
        }
        if (url.pathname === "/auth/callback") return send(response, 405, page("Method not allowed", "Sign in again."));
        if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/workspace")) {
          return signInPage(response, session, session && principalDirectory(database, session.principal)?.landing);
        }
        if (await handleAccountAdministration(database, req, response, url, session, principalDirectory)) return;
        if (await handleInstitutionAdministration(database, req, response, url, session, principalDirectory)) return;
        if (!session && req.method === "GET" && !url.pathname.startsWith("/reporting/")) {
          response.writeHead(303, { location: `/auth/login?returnTo=${encodeURIComponent(safeReturnTo(url.pathname + url.search))}`, "cache-control": "no-store" });
          response.end();
          return;
        }
        if (!session || !humanRouteAllowed(database, req, url, session)) {
          return send(response, 403, page("Denied", "No assignment for this route or case."));
        }
        return handle(database, req, response, inference, false, user, businessRegister, session);
      }, recordAnswer);
    })().catch((error: unknown) => failed(res, error));
  })));
}

function harnessPort(): number | undefined {
  const value = process.env.HARNESS_PORT;
  if (!value) return undefined;
  if (process.env.NODE_ENV === "production") throw new Error("Refusing the mock-identity harness listener in production");
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535 || (port !== 0 && port === Number(process.env.PORT ?? 3000))) {
    throw new Error("HARNESS_PORT must be a free TCP port distinct from PORT");
  }
  return port;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await initializeTelemetry();
  const storageMode = process.env.WORKSPACE_STORAGE ?? "sqlite";
  if (!["sqlite", ...DURABLE_SQL_STORAGE].includes(storageMode)) throw new Error("Unknown WORKSPACE_STORAGE");
  if (storageMode === "azure-sql-case-ledger") throw new Error("Case-ledger HTTP integration is not available");
  const harness = harnessPort();
  const store = storageMode === "azure-sql-checkpoint"
    ? await openCheckpointWorkspace(await (await import("../storage/azure-sql.ts")).connectCheckpointRepository(process.env), initializeWorkspace,
      { preserveOnDiscard: inferenceCallPreservation })
    : storageMode === "azure-sql-ledger"
      ? await (await import("../storage/ledger-store.ts")).openLedgerWorkspace(
        await (await import("../storage/azure-sql-ledger.ts")).connectLedgerRepository(process.env), initializeWorkspace,
        { preserveOnDiscard: inferenceCallPreservation })
      : await openLocalWorkspace(process.env.CASE_DB ?? "cases.sqlite", initializeWorkspace);
  if (privacyAudit) await store.run((database) => applyPrivacyRetention(database, privacyAudit));
  const privacyRetention = privacyAudit ? setInterval(() => {
    void store.run((database) => applyPrivacyRetention(database, privacyAudit))
      .catch(() => console.error(JSON.stringify({ event: "privacy.retention.failed" })));
  }, 60 * 60 * 1000) : undefined;
  privacyRetention?.unref();
  await store.run((database) => { applyObservedEffortRetention(database); });
  setInterval(() => {
    void store.run((database) => { applyObservedEffortRetention(database); })
      .catch(() => console.error(JSON.stringify({ event: "observed-effort.retention.failed" })));
  }, 60 * 60 * 1000).unref();
  const inferenceCallJournal = storageMode !== "sqlite"
    ? (await import("../storage/azure-sql-call-journal.ts")).sqlCallJournal(await (await import("../storage/azure-sql.ts")).connectSql(process.env))
    : sqliteCallJournal(process.env.CASE_DB === ":memory:" ? ":memory:" : `${process.env.CASE_DB ?? "cases.sqlite"}.calls.sqlite`);
  const reconcileCalls = () => reconcileInferenceCallJournal(store, inferenceCallJournal)
    .catch(() => console.error(JSON.stringify({ event: "inference.journal.reconcile_failed" })));
  await reconcileCalls();
  const callReconciliation = setInterval(() => { void reconcileCalls(); }, 5 * 60 * 1000);
  callReconciliation.unref();
  const inference = journaledInference(createInferenceClientFromEnv(), inferenceCallJournal);
  const server = createOfficerServer(store, inference);
  const xroadConfigPath = process.env.XROAD_ADAPTER_CONFIG;
  const xroadServer = xroadConfigPath
    ? createXRoadAdapterServer(store, loadXRoadAdapterConfig(xroadConfigPath, runtimeMode.kind === "loopback")) : undefined;
  const xroadPortValue = process.env.XROAD_ADAPTER_PORT;
  const xroadPort = xroadPortValue === undefined ? undefined : Number(xroadPortValue);
  if (xroadServer && (xroadPort === undefined || !Number.isInteger(xroadPort) || xroadPort < 0 || xroadPort > 65535 ||
      (xroadPort !== 0 && xroadPort === Number(process.env.PORT ?? 3000)) || (xroadPort !== 0 && xroadPort === harness))) {
    throw new Error("XROAD_ADAPTER_PORT must be a free port distinct from the workspace and harness");
  }
  // The synthetic journeys and campaign keep their mock and agent identities on a second, internal-only listener.
  const harnessServer = harness === undefined ? undefined
    : createOfficerServer(store, inference, { auth: { kind: "mock" }, keyRequired: true, syntheticHarness: true });
  const listening = (target: ReturnType<typeof createServer>) => {
    const address = target.address();
    if (!address || typeof address === "string") throw new Error("Server did not bind a TCP port");
    return address.port;
  };
  server.listen(Number(process.env.PORT ?? 3000), runtimeMode.host, () => {
    startHeartbeat();
    const port = listening(server);
    const startXRoad = (harnessPortValue?: number) => {
      const report = () => console.log(JSON.stringify({ port, host: runtimeMode.host, auth: authConfig.kind,
        ...(harnessPortValue !== undefined ? { harness_port: harnessPortValue } : {}),
        ...(xroadServer ? { xroad_port: listening(xroadServer) } : {}) }));
      if (xroadServer) xroadServer.listen(xroadPort!, runtimeMode.host, report);
      else report();
    };
    if (!harnessServer) return startXRoad();
    harnessServer.listen(harness, runtimeMode.host, () => startXRoad(listening(harnessServer)));
  });
  process.once("SIGTERM", () => {
    if (privacyRetention) clearInterval(privacyRetention);
    clearInterval(callReconciliation);
    const listeners = [server, ...(harnessServer ? [harnessServer] : []), ...(xroadServer ? [xroadServer] : [])];
    void closeWorkspaceServers(store, listeners).then(() => inferenceCallJournal.close()).then(shutdownTelemetry).catch(() => {
      console.error(JSON.stringify({ event: "application.shutdown.failed" }));
      process.exitCode = 1;
    });
  });
}
