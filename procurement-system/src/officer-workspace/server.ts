import { BASE_STYLE } from "./style.ts";
import { auditEvidenceHtml, wantsHtml } from "./audit-view.ts";
import { renderJsonForBrowsers } from "./json-page.ts";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { DURABLE_SQL_STORAGE, openLocalWorkspace, type WorkspaceStore } from "../storage/workspace.ts";
import { openCheckpointWorkspace } from "../storage/checkpoint.ts";
import { initializeWorkspace } from "../storage/initialize.ts";
import { READ_ONLY_PROBE_HEADER, serveReadOnlyRequest, serveStoredRequest } from "../storage/http.ts";
import { SYNTHETIC_HEALTH_FLOWS } from "../campaign/fixtures/health-probes.ts";
import crypto, { randomBytes } from "node:crypto";
import { activeAssignment, authorization, handleAccess, knownAccessIdentity, recordOfferView, supplierIdentity } from "./access.ts";
import { handleAccessAudit } from "./access-audit.ts";
import {
  escalationAuditEvidence, handleEscalations, partitionedEscalationQueue, renderEscalationPanel,
  renderPartitionedEscalationQueue, type EscalationQueueEntry,
} from "./escalation.ts";
import { handleLimits } from "./limits.ts";
import { handleLimitsReview } from "./limits-review.ts";
import { handleGatewayLog, gatewayExchangeRecorder } from "./gateway-log.ts";
import { handleOperations } from "./operations.ts";
import { caseSupplierEvidence, handleOffers } from "./offers.ts";
import { handleSupplierObservations } from "./supplier-observations.ts";
import { handleRecoveryProbe } from "./recovery-probe.ts";
import { handleRecoverySimulation } from "./recovery-simulation.ts";
import { handleClarifications } from "./clarifications.ts";
import { handleBuyerClarification } from "./buyer-clarification.ts";
import { handleNegotiation, negotiationCaseReferences } from "./negotiation.ts";
import { handleBuyerNegotiation } from "./buyer-negotiation.ts";
import { handleReviews } from "./reviews.ts";
import { handleAward } from "./award.ts";
import { reviewTenderGroup } from "./review-tenders.ts";
import { handleTransparency } from "./transparency.ts";
import { handleAuditAgent } from "./audit-agent.ts";
import {
  caseEvidenceRequests, caseHasEvidenceIdentifier, handleEvidenceDelivery, isEvidenceDate,
} from "./evidence-delivery.ts";
import { handleReviewApplications } from "./review-applications.ts";
import { calculateKpis, isKpiTimestamp } from "./kpis.ts";
import { calculateOutcomes } from "./outcomes.ts";
import { calculateBusinessCase } from "./business-case.ts";
import { caseSupplierDrafts, handleWorkspace, officerError, officerQueueEntry, outcomeCookie, renderOfficerQueue,
  renderSupplierQueue, type OfficerQueueEntry, type SupplierDraftEntry } from "./workspace.ts";
import { mayViewWorkspaceCase, workspaceCasePermission, workspacePrincipal } from "./principals.ts";
import { handleQualification } from "./qualification.ts";
import { guardRequest, resolveRuntimeMode } from "./runtime-guard.ts";
import { guardFrontDoorOrigin, resolveFrontDoorOrigin } from "./front-door-origin.ts";
import { NOTICE_DISCLAIMER, noticeContext, noticeContextHash, noticeContexts, noticeDescription, noticeKnownGaps, validateNotice, type NoticeValidation } from "./notice-validation.ts";
import { handleRequirementAgent, proposeRequirements } from "./requirements.ts";
import { applyCaseObservedEffortRetention, applyLedgerObservedEffortRetention, applyObservedEffortRetention,
  applyPartitionedObservedEffortRetention, handleEffort, reportingPermission, type ReportingPermission } from "./effort.ts";
import { caseProcedureTypes, caseProductContext, handleProductData, readCaseProductContext, saveCaseProductContext, supplierSme,
  type BusinessRegisterAdapter, type CaseProductContext } from "./product-data.ts";
import { agentAssignment, agentsOff, governingCase, linkWorkflow, workflowLinks } from "./agent-assignment.ts";
import { requirementDraftAuthor, requirementVersionId } from "./requirement-versioning.ts";
import { reportingViews, type ReportingViewKind } from "../reporting/views.ts";
import { workspaceReportingEvidence } from "../reporting/campaign.ts";
import { sourceRegisterCases, sourceRegisterKind, sourceRegisterReport } from "../reporting/source-registers.ts";
import { PartitionedReportRefused, partitionedSourceRegisterReport } from "../reporting/partitioned-registers.ts";
import { handleRegisterInput } from "../reporting/register-input.ts";
import { createInferenceClientFromEnv, type InferenceClient } from "../agent-runtime/inference.ts";
import { effectiveAgentRestriction, inferenceCallPreservation, isAgentPaused, type AgentPartitionScope } from "../agent-runtime/runtime.ts";
import {
  bindJournalToStore, journaledInference, reconcileInferenceCallJournal, reconcileInferenceCallJournalByStore,
  sqliteCallJournal, syntheticJournalKeyExpiry, type JournalStoreLocator,
} from "../agent-runtime/call-journal.ts";
import {
  TENDER_WORKSPACE_HEADER, UnknownTenderWorkspace, hasTenderWorkspacePermission, imageTenderWorkspaces, type TenderWorkspaceProvider,
} from "../storage/tender-workspaces.ts";
import {
  UNPARSEABLE_BODY, casePartitionId, casePartitionsRequired, mapsAnyCase, partitionedCaseIn, partitionedCaseInBody,
} from "../storage/case-partition-map.ts";
import {
  IncompleteCasePartition, UnknownCasePartition, casePartitionOf, casePartitionedCases, type CasePartitionProvider,
} from "../storage/case-partitions.ts";
import { SHARED_CASE_PARTITION, type CasePartitions } from "../storage/case-workspaces.ts";
import { insertNoticeContexts, noticeContextRows } from "../storage/case-split.ts";
import { createHash } from "node:crypto";
import { handleGatewayClients, recordGatewayCall } from "./gateway-clients.ts";
import { resolveAuthConfig, type AuthConfig } from "../identity/config.ts";
import { EntraOidc, safeReturnTo } from "../identity/oidc.ts";
import {
  completeSignIn, handleAccountAdministration, handleInstitutionAdministration, hasCaseAssignment,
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

const mockTokens = new Map<string, string>();

function actor(db: DatabaseSync, req: IncomingMessage): string | undefined {
  const token = req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7) : req.headers.cookie?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith("mock_session="))?.slice("mock_session=".length);
  if (!token) return undefined;
  const loggedIn = mockTokens.get(token);
  if (loggedIn && (knownAccessIdentity(db, loggedIn) || workspacePrincipal(db, loggedIn))) return loggedIn;
  return workspacePrincipal(db, token)?.rawMockToken ? token : undefined;
}

function escape(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]!);
}

function page(title: string, content: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">${BASE_STYLE}<title>${escape(title)}</title></head>
  <body><header><strong>Synthetic procurement workspace</strong> — local demonstration only; not a real procurement<a href="/" style="float:right;font-weight:600">Home</a></header>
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

async function routingForm(req: IncomingMessage): Promise<URLSearchParams> {
  const values = await form(req);
  Object.defineProperty(req, Symbol.asyncIterator, {
    configurable: true,
    value: async function* () { yield values.toString(); },
  });
  return values;
}

type CaseCreation = {
  reference: string; need: string; quantity: number; requestedMode: "off" | "assisted" | "randomised" | null;
  assignmentReason: string; modelRequested: boolean; validationContext: string;
};

function parseCaseCreation(db: DatabaseSync, values: URLSearchParams): CaseCreation | undefined {
  const reference = values.get("reference")?.trim() ?? "";
  const need = values.get("need")?.trim() ?? "";
  const quantity = Number(values.get("quantity"));
  const requestedMode = values.get("agent_mode");
  const assignmentReason = values.get("assignment_reason")?.trim() ?? "";
  const modelRequested = values.get("draft_mode") === "model";
  const validationContext = values.get("context") ?? "missing";
  if (requestedMode !== null && requestedMode !== "off" && requestedMode !== "assisted" && requestedMode !== "randomised") return;
  const randomised = requestedMode === "randomised";
  if (!/^[A-Z0-9][A-Z0-9-]{0,79}$/.test(reference) || !need ||
    ((requestedMode === "off" || randomised) && need.length > 4000) ||
    (requestedMode !== null && (!assignmentReason || assignmentReason.length > 500)) ||
    (randomised && !modelRequested) ||
    ((!modelRequested || requestedMode === "off" || randomised) && (!Number.isSafeInteger(quantity) || quantity < 1)) ||
    (validationContext !== "missing" && !noticeContext(db, validationContext))) return;
  return { reference, need, quantity, requestedMode, assignmentReason, modelRequested, validationContext };
}

function assignmentDetails(input: CaseCreation) {
  return {
    method: input.requestedMode === null ? "legacy-default"
      : input.requestedMode === "randomised" ? "randomised-50-50" : "manual-non-randomised",
    reason: input.requestedMode === null ? "Existing case creation interface" : input.assignmentReason,
  };
}

function writeAgentAssignment(
  db: DatabaseSync, input: CaseCreation, actor: string, mode: "off" | "assisted", createdAt: string,
): void {
  const assignment = assignmentDetails(input);
  db.prepare("INSERT INTO case_agent_assignments VALUES (?, ?, ?, ?, ?, ?)")
    .run(input.reference, mode, assignment.method, assignment.reason, actor, createdAt);
}

function writeCaseCreation(
  db: DatabaseSync, input: CaseCreation, actor: string, context: CaseProductContext,
  mode: "off" | "assisted", createdAt: string, idempotent = false, sharedAssignment = false,
): void {
  const insert = idempotent ? "INSERT OR IGNORE" : "INSERT";
  db.prepare(`${insert} INTO cases VALUES (?, ?, ?, 1, ?)`).run(input.reference, input.need, actor, createdAt);
  if (!idempotent || !db.prepare("SELECT 1 FROM case_measurement_context WHERE case_reference = ?").get(input.reference)) {
    saveCaseProductContext(db, context);
  }
  if (!sharedAssignment) writeAgentAssignment(db, input, actor, mode, createdAt);
  const modelDriven = input.modelRequested && mode !== "off";
  if (!modelDriven) db.prepare(`${insert} INTO versions VALUES (?, ?, 1, ?, ?, NULL, ?)`)
    .run(requirementVersionId(db, input.reference, 1), input.reference, input.quantity,
      mode === "off" ? actor : requirementDraftAuthor(db, input.reference), new Date().toISOString());
  if (mode === "off") db.prepare(`${insert} INTO manual_requirement_descriptions VALUES (?, ?)`)
    .run(requirementVersionId(db, input.reference, 1), input.need);
}

function caseContextDigest(context: CaseProductContext): string {
  const stable = [
    context.case, context.procedureType, context.workflow, context.unitType, context.buyerOrganisation,
    context.buyerContext, context.competitive,
    ...(["procedureType", "workflow", "buyerContext", "competitive"] as const).map((key) => {
      const { source, method, actor } = context.provenance[key];
      return [source, method, actor];
    }),
  ];
  return createHash("sha256").update(JSON.stringify(stable)).digest("hex");
}

function caseCreationDigest(input: CaseCreation, values: URLSearchParams, actor: string): string {
  return createHash("sha256").update(JSON.stringify([
    actor, input.reference, input.need, input.quantity, input.requestedMode, assignmentDetails(input).reason,
    input.modelRequested, input.validationContext, values.get("procedure_type")?.trim() || null,
    values.get("competition_method") || "unknown",
  ])).digest("hex");
}

function verifiedCaseCreation(
  db: DatabaseSync, input: CaseCreation, actor: string, mode: "off" | "assisted", contextDigest: string,
): boolean {
  const item = db.prepare("SELECT need, creator, authorized_at_action FROM cases WHERE reference = ?").get(input.reference);
  const version = db.prepare("SELECT case_reference, number, quantity, author, supersedes FROM versions WHERE id = ?")
    .get(requirementVersionId(db, input.reference, 1));
  const manual = db.prepare("SELECT description FROM manual_requirement_descriptions WHERE version_id = ?")
    .get(requirementVersionId(db, input.reference, 1));
  const savedContext = db.prepare("SELECT 1 FROM case_measurement_context WHERE case_reference = ?").get(input.reference)
    ? readCaseProductContext(db, input.reference) : null;
  return db.prepare("SELECT COUNT(*) AS n FROM cases").get()?.n === 1 &&
    !!item && item.need === input.need && item.creator === actor && item.authorized_at_action === 1 &&
    !db.prepare("SELECT 1 FROM case_agent_assignments LIMIT 1").get() &&
    !db.prepare("SELECT 1 FROM case_workflow_links LIMIT 1").get() &&
    !!version && version.case_reference === input.reference && version.number === 1 &&
    version.quantity === input.quantity && version.author === (mode === "off" ? actor : requirementDraftAuthor(db, input.reference)) &&
    version.supersedes === null &&
    (mode === "off" ? manual?.description === input.need : !manual) && !!savedContext &&
    caseContextDigest(savedContext) === contextDigest;
}

async function createPartitionedCase(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, session: Session, cases: CasePartitionProvider,
): Promise<void> {
  const values = await form(req);
  const input = parseCaseCreation(db, values);
  if (!input) return send(res, 400, page("Invalid input", "Check the synthetic reference, need, assignment reason, quantity and validation context."));
  if (input.requestedMode === "randomised" || (input.modelRequested && input.requestedMode !== "off")) {
    return send(res, 409, page("Unavailable", "Model-driven and randomised case creation are not available in case-ledger mode."));
  }
  if (governingCase(db, input.reference) !== input.reference) {
    return send(res, 409, page("Conflict", "The reference is already linked to another case."));
  }
  const mode = input.requestedMode ?? "assisted";
  const createdAt = new Date().toISOString();
  const context = caseProductContext(db, input.reference, session.principal, values,
    noticeContext(db, input.validationContext), createdAt);
  const requestDigest = caseCreationDigest(input, values, session.principal);
  const contextRows = input.validationContext === "missing" ? [] : noticeContextRows(db, [input.validationContext]);
  const hasContext = (partition: DatabaseSync) => contextRows.every((row) =>
    !!partition.prepare("SELECT 1 FROM notice_validation_contexts WHERE id = ?").get(row.id as string));
  const receipt = (partition: DatabaseSync) => partition.prepare(
    "SELECT request_sha256, context_sha256 FROM case_creation_receipts WHERE case_reference = ?").get(input.reference);
  let outcome: Awaited<ReturnType<CasePartitionProvider["create"]>>;
  try {
    outcome = await cases.create(db, input.reference, session.principal, {
      content: (partition) => {
        const existing = receipt(partition);
        const hasCase = !!partition.prepare("SELECT 1 FROM cases WHERE reference = ?").get(input.reference);
        if (existing && existing.request_sha256 !== requestDigest) {
          throw new Error("case-partition-content-unverified");
        }
        if (!context) throw new Error("case-partition-creation-context-invalid");
        if (!existing && hasCase && !verifiedCaseCreation(partition, input, session.principal, mode, caseContextDigest(context))) {
          throw new Error("case-partition-content-unverified");
        }
        try {
          insertNoticeContexts(partition, contextRows);
        } catch (error) {
          if (error instanceof Error && error.message.startsWith("notice-context-conflict")) {
            throw new Error("case-partition-content-unverified");
          }
          throw error;
        }
        writeCaseCreation(partition, input, session.principal, context, mode, createdAt, true, true);
        if (!existing) partition.prepare("INSERT INTO case_creation_receipts VALUES (?, ?, ?)")
          .run(input.reference, requestDigest, caseContextDigest(context));
      },
      verify: (partition) => {
        const existing = receipt(partition);
        return !!existing && existing.request_sha256 === requestDigest && typeof existing.context_sha256 === "string" &&
          hasContext(partition) &&
          verifiedCaseCreation(partition, input, session.principal, mode, existing.context_sha256);
      },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "case-partition-content-unverified") {
      return send(res, 409, page("Conflict", "Case could not be created."));
    }
    if (error instanceof Error && error.message === "case-partition-creation-context-invalid") {
      return send(res, 400, page("Invalid input", "Procedure, competition or buyer context conflicts with the selected facts."));
    }
    throw error;
  }
  if (outcome !== "created") return send(res, outcome === "invalid" ? 400 : 409,
    page(outcome === "invalid" ? "Invalid input" : "Conflict", "Case could not be created."));
  writeAgentAssignment(db, input, session.principal, mode, createdAt);
  recordCaseOwner(db, session, input.reference, createdAt);
  res.writeHead(303, { location: "/cases?assignment=pending" });
  res.end();
}

function current(db: DatabaseSync, reference: string) {
  return db.prepare("SELECT * FROM versions WHERE case_reference = ? ORDER BY number DESC LIMIT 1").get(reference);
}

function isApproved(db: DatabaseSync, id: unknown): boolean {
  return !!db.prepare("SELECT 1 FROM approvals WHERE version_id = ?").get(String(id));
}

function humanPermissions(session: Session) {
  const officer = session.role === "Procurement.Officer";
  return {
    create: officer, edit: officer, approve: officer,
    view: officer || session.role === "Procurement.Staff" || session.role === "Procurement.Reviewer",
    role: session.role,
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
  const award = /^\/officer\/cases\/([A-Za-z0-9-]+)\/award(?:\/(?:portal|assessment|comparison|inspect|decision|sign|close|agent(?:\/[0-9a-f-]+(?:\/(?:decision|apply|qualification))?)?))?$/.exec(url.pathname);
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

function sharedCaseLedgerRoute(req: IncomingMessage, url: URL): boolean {
  return (req.method === "GET" && ["/cases", "/audit/cases"].includes(url.pathname)) ||
    (req.method === "POST" && url.pathname === "/workspace/language");
}

function noticeEvent(db: DatabaseSync, reference: string, version: number, type: string, user: string, details: object): void {
  db.prepare("INSERT INTO notice_events (case_reference, version, type, actor, details, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(reference, version, type, user, JSON.stringify(details), new Date().toISOString());
}

function noticeValidation(db: DatabaseSync, reference: string, version: number) {
  return db.prepare("SELECT * FROM notice_events WHERE case_reference = ? AND version = ? AND type LIKE 'local-validation-%' ORDER BY id DESC LIMIT 1").get(reference, version);
}

function contextOptions(db: DatabaseSync, selected: unknown): string {
  const contexts = noticeContexts(db);
  return `<option value="missing"${selected === "missing" || !Object.hasOwn(contexts, String(selected)) ? " selected" : ""}>Missing (inconclusive)</option>
    ${Object.entries(contexts).map(([id, context]) => `<option value="${escape(id)}"${selected === id ? " selected" : ""}>${escape(context.label)}</option>`).join("")}`;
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
  const context = (id: unknown) => `validation context ${id && id !== "missing" ? String(id) : "not supplied"}`;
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
  tenders: TenderWorkspaceProvider,
): Promise<boolean> {
  const route = /^\/campaign\/tender-workspaces(?:\/([A-Z0-9-]+)\/(export|release))?$/.exec(url.pathname);
  if (!route) return false;
  if (inTender) { sendJson(res, 400, { status: "manage-tender-workspaces-from-the-shared-workspace" }); return true; }
  const operator = hasTenderWorkspacePermission(db, user, "manage");
  const collector = hasTenderWorkspacePermission(db, user, "export");
  if (route[2] === "release") {
    // Short-lived scenario workspaces are released after their image is exported, so the shared checkpoint stays small.
    if (req.method !== "POST" || !operator) { sendJson(res, 403, { status: "denied" }); return true; }
    const released = tenders.release(db, route[1]);
    sendJson(res, released ? 200 : 404, { status: released ? "released" : "unknown-tender-workspace", workspace_id: route[1] });
    return true;
  }
  if (route[1]) {
    if (req.method !== "GET" || !collector) { sendJson(res, 403, { status: "denied" }); return true; }
    const image = await tenders.export(db, route[1]);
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
    else sendJson(res, 200, { synthetic_only: true, workspaces: tenders.list(db) });
    return true;
  }
  if (req.method !== "POST" || !operator) { sendJson(res, 403, { status: "denied" }); return true; }
  const id = (await form(req)).get("workspace_id") ?? "";
  const status = await tenders.create(db, id, user!);
  sendJson(res, status === "created" ? 201 : status === "invalid" ? 400 : 409, { status, workspace_id: id });
  return true;
}

/** Member cases of the dataset (indexed or named by a register record) whose content has moved to their own partition. */
function reportingMembersMoved(db: DatabaseSync, datasetId: string): string[] {
  if (!mapsAnyCase(db)) return [];
  const members = [
    ...db.prepare("SELECT case_reference FROM reporting_dataset_cases WHERE dataset_id = ?").all(datasetId).map((row) => String(row.case_reference)),
    ...sourceRegisterCases(db, datasetId),
  ];
  const mapped = db.prepare("SELECT 1 FROM case_partition_map WHERE case_reference = ?");
  return [...new Set(members)].sort().filter((reference) => mapped.get(reference));
}

function reportingSelection(
  db: DatabaseSync, user: string, permission: ReportingPermission, datasetId: string | null, reference: string | null, audit: boolean,
) {
  if (!reportingPermission(db, user, permission) || (audit && !reportingPermission(db, user, "reporting-audit")))
    return { status: 403 as const };
  const dataset = datasetId === null ? null : db.prepare("SELECT id, source_kind, description, recorded_at FROM reporting_datasets WHERE id = ?").get(datasetId);
  if (datasetId !== null && !dataset) return { status: 404 as const };
  const rows = dataset
    ? db.prepare("SELECT case_reference AS reference FROM reporting_dataset_cases WHERE dataset_id = ? ORDER BY case_reference").all(datasetId!)
    : db.prepare("SELECT reference FROM cases ORDER BY reference").all();
  const unavailableRows = dataset
    ? db.prepare(`SELECT item_reference, workflow, unit_type, reason, recorded_at FROM reporting_dataset_unavailable_items
      WHERE dataset_id = ? ORDER BY item_reference`).all(datasetId!) : [];
  if (reference !== null && !rows.some((row) => row.reference === reference) &&
    !unavailableRows.some((row) => row.item_reference === reference)) return { status: 404 as const };
  const unavailableReferences = new Set(unavailableRows.map((row) => String(row.item_reference)));
  const permitted = (item: string) => reportingPermission(db, user, permission, item) &&
    (!audit || reportingPermission(db, user, "reporting-audit", item));
  const selected = rows.map((row) => String(row.reference)).filter((item) =>
    (reference === null || item === reference) && !unavailableReferences.has(item) && permitted(item));
  const unavailable = unavailableRows.filter((row) =>
    (reference === null || row.item_reference === reference) && permitted(String(row.item_reference)));
  if ((reference !== null || (dataset && (rows.length > 0 || unavailableRows.length > 0))) &&
    !selected.length && !unavailable.length) return { status: 403 as const };
  return { status: 200 as const, references: selected, unavailable, dataset };
}

// Buffers a mutating request's body once cases are partitioned, refuses any naming a moved case, and replays the bytes so
// handlers still read it with `for await`.
async function partitionedCaseInRequestBody(db: DatabaseSync, req: IncomingMessage): Promise<string | typeof UNPARSEABLE_BODY | undefined> {
  if (req.method === "GET" || req.method === "HEAD" || !mapsAnyCase(db)) return undefined;
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const body = Buffer.concat(chunks);
  Object.defineProperty(req, Symbol.asyncIterator, { configurable: true, value: async function* () { if (body.length) yield body; } });
  return partitionedCaseInBody(db, body, String(req.headers["content-type"] ?? ""));
}

async function handle(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, inference: InferenceClient, inTender: boolean, user: string | undefined,
  businessRegister?: BusinessRegisterAdapter, session?: Session,
  tenders: TenderWorkspaceProvider = imageTenderWorkspaces(initializeWorkspace),
  authorizedPartition?: string,
  authorizedSupplierOrganisation?: string,
  partitionedCreation = false,
  recipientOrganisations?: readonly string[],
  recordSupplierView?: (result: "allowed" | "denied", detail: string) => void,
  actorKinds?: Readonly<Record<string, string>>,
  agentPartition?: AgentPartitionScope,
): Promise<void> {
  if (authorizedPartition !== undefined && !agentPartition) {
    throw new Error("Missing shared agent pause check for authorized case partition");
  }
  const url = new URL(req.url ?? "/", "http://localhost");
  const permissions = session ? humanPermissions(session) : user ? workspacePrincipal(db, user) : undefined;
  const assigned = (reference: string) => !!session &&
    (authorizedPartition === undefined ? hasCaseAssignment(db, session, reference) : reference === authorizedPartition);
  const mayView = session
    ? (identity: string, reference: string) => identity === session.principal && !!permissions?.view && assigned(reference)
    : (identity: string, reference: string) => mayViewWorkspaceCase(db, identity, reference);
  const partitionAccess = session && authorizedPartition ? {
    caseReference: authorizedPartition, principal: session.principal, role: session.role,
    supplierOrganisation: authorizedSupplierOrganisation, recipientOrganisations, recordView: recordSupplierView, actorKinds,
  } : undefined;
  // A case moved into its own partition leaves only a stub here; refuse it until a route is integrated with its partition.
  const reportingRead = req.method === "GET" && /^\/reporting\/(?:business-case|outcomes|kpis|views)(?:\/|$)/.test(url.pathname);
  const partitioned = (reportingRead ? undefined : partitionedCaseIn(db, url)) ?? await partitionedCaseInRequestBody(db, req);
  if (partitioned === UNPARSEABLE_BODY) return sendJson(res, 400, { status: "case-partition-body-unparseable" });
  if (partitioned) return sendJson(res, 409, { status: "case-partition-not-routed", case_reference: partitioned });
  if (await handleTenderWorkspaces(db, req, res, url, user, inTender, tenders)) return;
  if (handleGatewayClients(db, req, res, url, user)) return;
  if (user) recordGatewayCall(db, req, url, user);
  if (await handleQualification(db, req, res, user, url.pathname)) return;
  if (await handleRegisterInput(db, req, res, url, user ?? "",
    (reference) => !!user && reportingPermission(db, user, "reporting-register-writer", reference))) return;
  const businessCaseRoute = /^\/reporting\/business-case(?:\/((?!audit(?:\/|$))[A-Za-z0-9._-]+))?(\/audit)?$/.exec(url.pathname);
  const outcomeRoute = /^\/reporting\/outcomes(\/audit)?$/.exec(url.pathname);
  const kpiRoute = /^\/reporting\/kpis(?:\/([A-Za-z0-9._-]+))?$/.exec(url.pathname);
  const reportView = /^\/reporting\/views\/(kpis|outcomes|business-case)\/([A-Za-z0-9._-]+)\/(kpi-view|audit-export)$/.exec(url.pathname);
  if (businessCaseRoute || outcomeRoute || kpiRoute || reportView) {
    if (!user) return send(res, 401, page("Denied", "A mock identity is required."));
    if (req.method !== "GET") return send(res, 405, page("Method not allowed", "Read only."));
    const asOf = url.searchParams.get("as_of") ?? new Date().toISOString();
    if (!isKpiTimestamp(asOf) || Date.parse(asOf) > Date.now()) {
      return send(res, 400, page("Invalid request", "A non-future offset-qualified as_of timestamp is required."));
    }
    if (url.searchParams.getAll("case").length > 1) return send(res, 400, page("Invalid request", "Select at most one case."));
    const audit = !!businessCaseRoute?.[2] || !!outcomeRoute?.[1] || reportView?.[3] === "audit-export";
    const permission: ReportingPermission = businessCaseRoute || reportView?.[1] === "business-case" ? "reporting-business-case"
      : outcomeRoute || reportView?.[1] === "outcomes" ? "reporting-outcomes" : "reporting-kpis";
    const datasetId = businessCaseRoute?.[1] ?? kpiRoute?.[1] ?? reportView?.[2] ?? null;
    const registerKind = datasetId ? sourceRegisterKind(db, datasetId) : null;
    // Shared holds no register content for a case moved to its own partition, so a report over it would silently undercount.
    // Non-register datasets are refused by the selection check below.
    const moved = registerKind && datasetId ? reportingMembersMoved(db, datasetId) : [];
    if (moved.length) {
      // Only a caller entitled to a moved case learns its reference; anyone else gets the ordinary denial.
      const disclosed = moved.find((reference) => reportingPermission(db, user, permission, reference) &&
        (!audit || reportingPermission(db, user, "reporting-audit", reference)));
      if (!disclosed) return send(res, 403, page("Denied", "No reporting assignment for this scope."));
      return sendJson(res, 409, { status: "case-partition-not-routed", case_reference: disclosed });
    }
    if (registerKind && (!reportView || reportView[1] === "kpis")) {
      return send(res, 404, page("Not found", "The reporting dataset is not configured."));
    }
    if (reportView && registerKind) {
      if (registerKind !== reportView[1]) return send(res, 404, page("Not found", "The reporting dataset is not configured."));
      const cases = sourceRegisterCases(db, reportView[2]);
      const allowed = (grant: ReportingPermission) => reportingPermission(db, user, grant, "*") &&
        cases.every((reference) => reportingPermission(db, user, grant, reference));
      if (!allowed(permission) || (audit && !allowed("reporting-audit"))) {
        return send(res, 403, page("Denied", "No reporting assignment for this scope."));
      }
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ report: reportView[1], surface: reportView[3], scope: "reporting-source-register",
        dataset: reportView[2], asOf, evidence: sourceRegisterReport(db, reportView[2], asOf, audit) }));
      return;
    }
    const selection = reportingSelection(db, user, permission, datasetId, url.searchParams.get("case"), audit);
    if (selection.status !== 200) return send(res, selection.status, page(selection.status === 403 ? "Denied" : "Not found",
      selection.status === 403 ? "No reporting assignment for this scope." : "The reporting dataset or case is not configured."));
    if (selection.references.some((reference) => casePartitionOf(db, reference))) {
      return sendJson(res, 409, { status: "case-partition-not-routed" });
    }
    const evidence = workspaceReportingEvidence(db, selection.references, asOf);
    const selectionBasis = "current-authorized-case-membership";
    const datasetCoverage = selection.dataset ? {
      configuredItems: selection.references.length + selection.unavailable.length,
      includedCases: evidence.units.length,
      unavailableItems: selection.unavailable,
      withoutCaseEvidenceAtAsOf: selection.references.length - evidence.units.length,
      status: selection.unavailable.length || evidence.units.length !== selection.references.length
        ? "incomplete" : "complete-for-authorized-configured-items",
      note: "Coverage describes the current authorized dataset selection, not the complete procurement population.",
    } : undefined;
    const provenanceNote = (evidence.profile === "synthetic-or-test"
      ? "Synthetic/test workspace; seeded exercise observations use simulated dates and are not live operational reports. " : "") +
      "Case selection uses current configuration; as_of applies to recorded evidence, not historical permissions or dataset membership.";
    let result: unknown;
    if (reportView) {
      const views = reportingViews(db, reportView[1] as ReportingViewKind, asOf, selection.references);
      result = { report: reportView[1], surface: reportView[3], scope: "workspace-product-records", profile: evidence.profile,
        dataset: selection.dataset, datasetCoverage, selectionBasis, provenanceNote, asOf,
        evidence: views[reportView[3] as "kpi-view" | "audit-export"] };
    } else if (businessCaseRoute) {
      const { provenance, ...report } = calculateBusinessCase(evidence);
      result = audit ? { ...report, dataset: selection.dataset, datasetCoverage, selectionBasis, provenanceNote, provenance }
        : { ...report, dataset: selection.dataset, datasetCoverage, selectionBasis, provenanceNote };
    } else if (outcomeRoute) {
      const { provenance, ...report } = calculateOutcomes(evidence);
      result = audit ? { ...report, selectionBasis, provenanceNote, provenance } : { ...report, selectionBasis, provenanceNote };
    } else {
      result = { ...calculateKpis(evidence.units.map((unit) => unit.kpi), asOf),
        scope: "workspace-product-records", profile: evidence.profile, dataset: selection.dataset, datasetCoverage,
        selectionBasis, provenanceNote,
        limitations: ["Case creation and simulated award signatures are product observations, not proof of legal contract completion.",
          "Publication applicability and response-population completeness are unknown unless recorded.",
          "Case selection uses current permissions and dataset membership, not their historical state."] };
    }
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(result));
    return;
  }
  if (req.method === "GET" && url.pathname === "/") {
    const entrypoints = db.prepare("SELECT role, identity FROM workspace_entrypoints ORDER BY role").all();
    send(res, 200, page("Synthetic officer workspace", `<p>Select a fictional identity:</p>
      <p><a href="/workspace">Hangete ülevaatekeskus / Procurement review centre</a></p>
      ${entrypoints.map((entry) => `<p><a href="/login?identity=${encodeURIComponent(String(entry.identity))}">${escape(entry.role)}</a></p>`).join("")}
      <p>These identities do not establish real identity or authority.</p>`));
    return;
  }
  if (req.method === "GET" && url.pathname === "/login") {
    const identity = url.searchParams.get("identity") ?? "";
    const accessIdentity = knownAccessIdentity(db, identity);
    const configured = workspacePrincipal(db, identity);
    if ((!configured || !configured.rawMockToken) && !accessIdentity) return send(res, 403, page("Denied", "Unknown mock identity"));
    const token = accessIdentity ? randomBytes(32).toString("base64url") : identity;
    if (accessIdentity) mockTokens.set(token, identity);
    const workspace = url.searchParams.get("workspace") === "1";
    const location = workspace && configured?.landing?.startsWith("/workspace/") ? configured.landing
      : accessIdentity && !configured?.rawMockToken ? "/access"
        : configured?.landing?.startsWith("/workspace") ? "/cases" : configured?.landing ?? "/cases";
    res.writeHead(303, { location, "set-cookie": `mock_session=${token}; HttpOnly; SameSite=Strict; Path=/` });
    res.end();
    return;
  }
  if (await handleWorkspace(db, req, res, url, user ?? "", permissions, mayView, !session, partitionAccess)) return;
  if (!user) return send(res, 403, page("Denied", "A mock identity is required."));
  if (await handleReviewApplications(db, req, res, url, user, (reference) =>
    (!!permissions?.edit && mayView(user, reference)) ||
      (!session && req.method === "GET" && reportingPermission(db, user, "reporting-records", reference)))) return;
  if (handleA2AXRoadAudit(db, req, res, url, (caseId) => session
    ? session.role === "Procurement.Auditor" && assigned(caseId)
    : workspaceCasePermission(db, user, caseId, "audit"))) return;
  if (await handleEvidenceDelivery(db, req, res, url, user, partitionAccess)) return;
  if (await handleAuditAgent(db, req, res, url, user, (identity, reference) => {
    if (session) {
      const caseAssigned = identity === session.principal && assigned(reference);
      return {
        read: caseAssigned && (permissions?.view === true || session.role === "Procurement.Auditor"),
        approve: caseAssigned && permissions?.approve === true,
      };
    }
    return {
      read: workspaceCasePermission(db, identity, reference, "audit") || mayView(identity, reference),
      approve: !!workspacePrincipal(db, identity)?.approve && mayView(identity, reference),
    };
  }, inference, agentPartition)) return;
  if (handleGatewayLog(db, req, res, url, user)) return;
  if (handleLimitsReview(db, req, res, url, user, session && authorizedPartition
    ? (reference) => reference === authorizedPartition && session.role === "Procurement.Reviewer" : undefined)) return;
  if (await handleEffort(db, req, res, url, user, { officer: !!permissions?.edit,
    mayViewCase: (reference) => mayView(user, reference),
    reader: (reference) => !session && reportingPermission(db, user, "reporting-records", reference) }, session && authorizedPartition ? {
      caseReference: authorizedPartition, officer: session.role === "Procurement.Officer",
      supplierOrganisation: authorizedSupplierOrganisation,
    } : undefined)) return;
  const contextReference = /^\/measurement\/cases\/([A-Z0-9-]+)\/context$/.exec(url.pathname)?.[1];
  if (await handleProductData(db, req, res, url, user, { buyerOfficer: !!permissions?.create &&
      (!contextReference || mayView(user, contextReference)),
    reader: !session && !!contextReference && reportingPermission(db, user, "reporting-records", contextReference) }, businessRegister, session
    ? (reference) => permissions?.view === true && assigned(reference)
    : undefined, partitionAccess)) return;
  if (await handleLimits(db, req, res, url, user, session && authorizedPartition
    ? (reference, action) => reference === authorizedPartition && (
      action === "manage-limits" ? session.role === "Procurement.Officer" :
        action === "audit-limits" ? session.role === "Procurement.Auditor" :
          session.role === "Supplier.Representative" && !!authorizedSupplierOrganisation)
    : undefined, partitionAccess)) return;
  if (await handleOperations(db, req, res, url, user) || res.headersSent) return;
  if (await handleTransparency(db, req, res, url, user, partitionAccess)) return;
  if (handleAccessAudit(db, req, res, url, user)) return;
  if (await handleAccess(db, req, res, url, user)) return;
  if (await handleSupplierObservations(db, req, res, url, user, partitionAccess)) return;
  if (await handleRecoveryProbe(db, req, res, url, user)) return;
  if (await handleRecoverySimulation(db, req, res, url, user)) return;
  if (await handleOffers(db, req, res, url, user, partitionAccess)) return;
  if (await handleReviews(db, req, res, url, user, inference, partitionAccess, agentPartition)) return;
  // An Entra session is a real person; mock identities run the synthetic persona workflow.
  if (await handleAward(db, req, res, url, user, inference, partitionAccess, agentPartition, !!session)) return;
  if (await handleBuyerClarification(db, req, res, url, user, inference, partitionAccess, agentPartition)) return;
  if (await handleClarifications(db, req, res, url, user, partitionAccess)) return;
  if (await handleBuyerNegotiation(db, req, res, url, user, inference, partitionAccess, agentPartition)) return;
  if (await handleNegotiation(db, req, res, url, user, partitionAccess)) return;
  if (await handleEscalations(db, req, res, url, user, partitionAccess)) return;
  if (!permissions) return send(res, 403, page("Denied", "No officer workspace access."));
  if (session?.role === "Procurement.Auditor" && req.method === "GET" && url.pathname === "/audit/cases") {
    const cases = db.prepare(`SELECT case_reference FROM auth_case_assignments
      WHERE principal = ? AND role = ? AND status = 'active' ORDER BY case_reference`).all(session.principal, session.role);
    return send(res, 200, page("Assigned case evidence", `<ul>${cases.map((item) =>
      `<li><a href="/audit/cases/${encodeURIComponent(String(item.case_reference))}">${escape(item.case_reference)}</a></li>`).join("")}</ul>`));
  }
  if (req.method === "GET" && url.pathname === "/supplier/notices") {
    const grants = db.prepare(`SELECT case_reference, permission FROM workspace_case_permissions
      WHERE identity = ? AND permission IN ('notice', 'limits') AND status = 'active' ORDER BY case_reference`).all(user);
    if (!grants.length) return send(res, 403, page("Denied", "No supplier assignment."));
    const notices = grants.filter((grant) => grant.permission === "notice").flatMap((grant) =>
      db.prepare("SELECT case_reference, title FROM notices WHERE published = 1 AND case_reference = ?").all(String(grant.case_reference)));
    return send(res, 200, page("Synthetic platform notices", `<p>Not official publication or legal assurance.</p>
      ${grants.filter((grant) => grant.permission === "limits").map((grant) =>
        `<p><a href="/supplier/limits/${encodeURIComponent(String(grant.case_reference))}">View published case limits</a></p>`).join("")}
      <ul>${notices.map((n) => `<li>${escape(n.case_reference)}: ${escape(n.title)} (platform-published)</li>`).join("")}</ul>`));
  }
  const auditMatch = /^\/audit\/cases\/([A-Z0-9-]+)$/.exec(url.pathname);
  if (req.method === "GET" && auditMatch) {
    const reference = auditMatch[1];
    if (session ? session.role !== "Procurement.Auditor" || !assigned(reference)
      : !workspaceCasePermission(db, user, reference, "audit")) return send(res, 403, page("Denied", "No audit assignment for this case."));
    const item = db.prepare("SELECT * FROM cases WHERE reference = ?").get(reference);
    const version = current(db, reference);
    if (!item) return send(res, 404, page("Not found", "Case not found."));
    const versions = db.prepare("SELECT * FROM versions WHERE case_reference = ? ORDER BY number").all(reference);
    const approval = version && db.prepare("SELECT * FROM approvals WHERE version_id = ?").get(String(version.id));
    const approvalHistory = db.prepare(`SELECT approvals.* FROM approvals JOIN versions ON versions.id = approvals.version_id
      WHERE versions.case_reference = ? ORDER BY versions.number`).all(reference);
    const attempt = db.prepare("SELECT * FROM approval_attempts WHERE case_reference = ? ORDER BY id DESC LIMIT 1").get(reference);
    const governance = agentPartition && await agentPartition.governance(reference);
    const evidence = {
      case: { creation: { reference, actor_id: item.creator, authorized_at_action: !!item.authorized_at_action, created_at: item.created_at, need: item.need },
        agent_assignment: governance ? governance.assignment : agentAssignment(db, reference) ?? null,
        workflow_links: governance ? governance.workflowLinks : workflowLinks(db, reference) },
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
    if (wantsHtml(req.headers.accept, url)) return send(res, 200, page(`Audit evidence: ${reference}`, auditEvidenceHtml(reference, evidence)));
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(evidence));
    return;
  }
  if (!permissions.view) return send(res, 403, page("Denied", "No officer workspace access."));
  if (req.method === "GET" && url.pathname === "/cases") {
    const cases = db.prepare("SELECT reference FROM cases ORDER BY created_at DESC").all().filter((item) => mayView(user, String(item.reference)));
    const limitCases = db.prepare("SELECT case_reference FROM case_limit_configuration ORDER BY case_reference").all()
      .filter((item) => activeAssignment(db, user, String(item.case_reference), "manage-limits"));
    return send(res, 200, page("Cases", `<p>Signed in as ${escape(user)}</p>
      ${session && url.searchParams.get("assignment") === "pending" ? "<p>Case created and assigned to you.</p>" : ""}
      <p><a href="/workspace/officer">Hangete ülevaatekeskus / Procurement review centre</a></p>
      <ul>${cases.map((item) => `<li><a href="/cases/${encodeURIComponent(String(item.reference))}">${escape(item.reference)}</a></li>`).join("")}</ul>
      ${permissions.edit ? `<h2>Case limits</h2><ul>${limitCases.map((item) => `<li><a href="/cases/${encodeURIComponent(String(item.case_reference))}/limits">${escape(item.case_reference)}</a></li>`).join("")}</ul>
        <h2>Negotiation</h2><ul>${negotiationCaseReferences(db, user).map((reference) => `<li><a href="/cases/${reference}/negotiation">${reference}</a></li>`).join("")}</ul>` : ""}
      ${permissions.create ? `<h2>Create a synthetic case</h2><form method="post" action="/cases">
      <label>Reference <input name="reference" required></label>
      <label>Need <input name="need" required></label>
      <input type="hidden" name="draft_mode" value="model">
      ${partitionedCreation ? `<input type="hidden" name="agent_mode" value="off">
      <p>Agents off: model-driven and randomised creation are unavailable in case-ledger mode.</p>` :
      `<label>Agent mode <select name="agent_mode"><option value="assisted">Agent-assisted</option><option value="off">Agents off</option>
      <option value="randomised">Randomised 50/50</option></select></label>`}
      <label>Assignment reason <input name="assignment_reason" maxlength="500" required></label>
      <label>Quantity${partitionedCreation ? "" : " for agents-off or randomised assignment"}
      <input name="quantity" type="number" min="1"${partitionedCreation ? " required" : ""}></label>
      <label>Validation context <select name="context">${contextOptions(db, "missing")}</select></label>
      <label>Procedure <select name="procedure_type"><option value="">Derive from validation context, if known</option>
      ${caseProcedureTypes.map((type) => `<option value="${escape(type)}">${escape(type)}</option>`).join("")}</select></label>
      <label>Competition <select name="competition_method"><option value="unknown">Derive if known</option>
      <option value="competitive">Competitive</option><option value="direct">Direct</option></select></label>
      <button>Create case</button></form>` : ""}
      ${permissions.role === "Procurement.Reviewer"
        ? '<p><a href="/escalations">Shared reviewer queue</a></p>' : ""}`));
  }
  if (req.method === "POST" && url.pathname === "/cases") {
    if (!permissions.create) return send(res, 403, page("Denied", "No permission to create a case."));
    if (casePartitionsRequired(db)) return send(res, 409, page("Conflict", "Cases must be created in their own case partition."));
    const values = await form(req);
    const input = parseCaseCreation(db, values);
    if (!input) {
      return send(res, 400, page("Invalid input", "Check the reference, need, assignment reason, quantity and validation context."));
    }
    const { reference, requestedMode, modelRequested, validationContext } = input;
    if (db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(reference)) return send(res, 409, page("Conflict", "Case already exists."));
    const createdAt = new Date().toISOString();
    const productContext = caseProductContext(db, reference, user, values, noticeContext(db, validationContext), createdAt);
    if (!productContext) return send(res, 400, page("Invalid input", "Procedure, competition or buyer context conflicts with the selected facts."));
    const agentMode = requestedMode === "randomised" ? (crypto.randomInt(2) === 0 ? "off" : "assisted") : requestedMode ?? "assisted";
    const modelDriven = modelRequested && agentMode !== "off";
    db.exec("BEGIN IMMEDIATE");
    try {
      writeCaseCreation(db, input, user, productContext, agentMode, createdAt);
      if (session) recordCaseOwner(db, session, reference, createdAt);
      else db.prepare("INSERT INTO escalation_role_assignments VALUES (?, ?, 'procurement-officer', 'active')").run(user, reference);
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
    if (!permissions.edit || !mayView(user, reference)) return send(res, 403, page("Denied", "No permission to link work to this case."));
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
    if (await effectiveAgentRestriction(db, reference, agentPartition)) {
      return send(res, 409, page("Agents off", "Agent actions are unavailable for this case."));
    }
    return handleRequirementAgent(db, req, res, {
      caseReference: reference, user, canEdit: permissions.edit, canApprove: permissions.approve,
      inference, casePartition: agentPartition,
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
    const restriction = agentPartition ? await effectiveAgentRestriction(db, match[1], agentPartition)
      : agentsOff(db, match[1]) ? "agents-off" : null;
    const award = db.prepare("SELECT officer FROM review_tender_configuration WHERE tender_id = ?").get(match[1]);
    return send(res, 200, page(String(item.reference), `<p>Need: ${escape(item.need)}</p>
      ${restriction === "agents-off" ? "<p>Agents off; requirements are prepared by the officer.</p>" :
        restriction ? "<p>Agent actions are unavailable until a governing assignment is recorded.</p>" :
        `<p><a href="/cases/${match[1]}/requirements-agent">Requirement Structuring agent proposals</a></p>`}
      ${award?.officer === user && activeAssignment(db, user, match[1], "manage-award")
        ? `<p><a href="/officer/cases/${encodeURIComponent(match[1])}/award/portal">Synthetic award workspace</a></p>` : ""}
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
      <label>Validation context <select name="context">${contextOptions(db, notice?.context ?? "missing")}</select></label>
      <button>Save notice draft</button></form>` : ""}
      ${notice && !notice.published && permissions.edit ? `<form method="post" action="/cases/${match[1]}/notice/validate"><input type="hidden" name="version" value="${escape(notice.version)}"><button>Run local eForms validation</button></form>` : ""}
      ${notice && !notice.published && permissions.approve ? `<form method="post" action="/cases/${match[1]}/notice/publish"><input type="hidden" name="version" value="${escape(notice.version)}"><button>Approve synthetic platform publication</button></form>` : ""}
      ${renderEscalationPanel(db, user, match[1], partitionAccess)}`));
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
      if (title.length > 200 || (context !== "missing" && !noticeContext(db, context))) return send(res, 400, page("Invalid input", "Invalid synthetic notice."));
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
      }, String(notice.context), { context: noticeContext(db, String(notice.context)) });
      noticeEvent(db, reference, Number(notice.version), `local-validation-${result}`, user, { ...details, requirements_version: notice.requirements_version });
    } else {
      const validation = noticeValidation(db, reference, Number(notice.version));
      const passed = validation?.type === "local-validation-pass" ? JSON.parse(String(validation.details)) as Partial<NoticeValidation> : null;
      // A pass recorded before the SDK was executed (the earlier fixture validator) does not permit publication.
      const currentContext = noticeContext(db, String(notice.context));
      if (!passed || passed.validator_version !== "notice-validator-2" || passed.sdk_executed !== true ||
        !currentContext || passed.context_sha256 !== noticeContextHash(currentContext) ||
        notice.requirements_version !== requirements.id || !isApproved(db, requirements.id)) {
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
          requirementVersionId(db, reference, number), reference, number, quantity, user, String(version.id), new Date().toISOString());
        if (structured) db.prepare("INSERT INTO structured_requirements VALUES (?, ?, ?, ?)").run(
          requirementVersionId(db, reference, number), description, structured.uncertainties_json, structured.run_id);
        if (manual) db.prepare("INSERT INTO manual_requirement_descriptions VALUES (?, ?)").run(requirementVersionId(db, reference, number), description);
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
  // Where tender workspaces live; defaults to images inside the shared workspace.
  tenderWorkspaces?: TenderWorkspaceProvider;
  casePartitions?: CasePartitionProvider;
  caseLedgerPartitions?: CasePartitions;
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

// Only the exact synthetic health-flow reads (and their drill routes), made as the flow's own fixture identity, may be
// served from a read-only snapshot. Any other request carrying the probe header is served and committed as usual.
const HEALTH_PROBE_READS = new Map(Object.entries(SYNTHETIC_HEALTH_FLOWS).flatMap(([name, flow]) => [
  [flow.path, `Bearer ${flow.identity}`], [`/health-probe-fault/${name}`, `Bearer ${flow.identity}`],
]));

export function healthProbeRead(req: IncomingMessage): boolean {
  if (req.method !== "GET" || req.headers[READ_ONLY_PROBE_HEADER] !== "read-only" ||
    req.headers[TENDER_WORKSPACE_HEADER] !== undefined || req.url === undefined) return false;
  const identity = HEALTH_PROBE_READS.get(req.url);
  return identity !== undefined && req.headers.authorization === identity;
}

/**
 * Where an awake scale-to-zero replica reads its own flows (set only there; elsewhere the scheduled job reads them).
 * The probes use mock fixture identities, so they need a mock listener: the harness when one is bound, else the main
 * listener in mock mode. Without one they are skipped and reported, never run against Entra sign-in as false failures.
 */
export function selfProbeTarget(input: { enabled: boolean; accessKey?: string; auth: string; mainPort: number; harnessPort?: number }):
  { target: string } | { skipped: "no-access-key" | "no-mock-listener" } | undefined {
  if (!input.enabled) return undefined;
  if (!input.accessKey) return { skipped: "no-access-key" };
  if (input.harnessPort !== undefined) return { target: `http://127.0.0.1:${input.harnessPort}` };
  if (input.auth === "mock") return { target: `http://127.0.0.1:${input.mainPort}` };
  return { skipped: "no-mock-listener" };
}

/** The client for a request routed to `store`: its model calls are journaled as located there. */
function inferenceIn(inference: InferenceClient, store: JournalStoreLocator): InferenceClient {
  const journal = inference.callJournal;
  if (!journal) return inference;
  return { binding: inference.binding, callJournal: bindJournalToStore(journal, store), complete: (request) => inference.complete(request) };
}

export function createOfficerServer(
  store: WorkspaceStore, inference: InferenceClient = createInferenceClientFromEnv(), options: OfficerServerOptions = {},
) {
  const auth = options.auth ?? authConfig;
  const tenders = options.tenderWorkspaces ?? imageTenderWorkspaces(initializeWorkspace);
  if (options.syntheticHarness) {
    resolveRuntimeMode(process.env);
    if (auth.kind !== "mock" || process.env.NODE_ENV === "production" ||
        (runtimeMode.kind === "private-deployment" && options.keyRequired === false)) {
      throw new Error("The fixture gateway requires a synthetic-only mock harness with the deployment access key");
    }
  }
  if (auth.kind === "entra") {
    return createEntraServer(store, inference, auth, options.keyRequired ?? false, options.businessRegister,
      options.casePartitions, options.caseLedgerPartitions);
  }
  return gatewayBoundary(createServer((req, res) => observeRequest(req, res, () => {
    if (refuseProductGateway(req, res, options.syntheticHarness)) return;
    if (guardFrontDoorOrigin(frontDoorOrigin, req, res) || guardRequest(runtimeMode, req, res, options.keyRequired ?? true)) return;
    const tender = req.headers[TENDER_WORKSPACE_HEADER];
    const target = tender === undefined ? store : tenders.store(store, String(tender));
    const routed = inferenceIn(inference, tender === undefined
      ? { kind: "shared" } : { kind: "tender-partition", workspaceId: String(tender) });
    let user: string | undefined;
    const serve = healthProbeRead(req) ? serveReadOnlyRequest : serveStoredRequest;
    serve(target, req, res, (database, response) => {
      user = actor(database, req);
      return handle(database, req, response, routed, tender !== undefined, user, options.businessRegister, undefined, tenders);
    }, gatewayExchangeRecorder(req, () => user)).catch((error: unknown) => {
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
  businessRegister?: BusinessRegisterAdapter, casePartitions?: CasePartitionProvider, caseLedgerPartitions?: CasePartitions) {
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
    renderJsonForBrowsers(req, res, url);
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
    // Register reports over partitioned cases: the reader's grants on every member case are checked in shared, each
    // partition is read outside shared, and shared is re-checked before anything is released.
    const servePartitionedRegisterReport = async (kind: "outcomes" | "business-case", datasetId: string,
      surface: "kpi-view" | "audit-export") => {
      const audit = surface === "audit-export";
      const permission: ReportingPermission = kind === "business-case" ? "reporting-business-case" : "reporting-outcomes";
      const asOf = url.searchParams.get("as_of") ?? new Date().toISOString();
      const reader = (database: DatabaseSync) => {
        const session = resolveSession(database, req, config, principalDirectory);
        return session && session.role !== "Supplier.Representative" ? session : undefined;
      };
      const answer = async (status: number, body: string | object) => {
        const text = typeof body === "string" ? body : JSON.stringify(body);
        if (recordAnswer) await store.run((database) => recordAnswer(database, { status, body: Buffer.from(text) }));
        return typeof body === "string" ? send(res, status, text) : sendJson(res, status, body);
      };
      const denied = () => answer(403, page("Denied", "No reporting assignment for this scope."));
      const start = await store.run((database) => {
        const session = resolveSession(database, req, config, principalDirectory);
        user = session?.principal;
        if (privacyAudit) {
          applyPrivacyRetention(database, privacyAudit);
          privacyAttempt = beginPrivacyAccess(database, privacyAudit, req, session);
        }
        return { principal: reader(database)?.principal, registerKind: sourceRegisterKind(database, datasetId) };
      });
      const principal = start.principal;
      if (!principal) return denied();
      if (!isKpiTimestamp(asOf) || Date.parse(asOf) > Date.now()) {
        return answer(400, page("Invalid request", "A non-future offset-qualified as_of timestamp is required."));
      }
      // Other reporting datasets have no partition-aware read, so they stay denied rather than undercounting.
      if (!start.registerKind) return denied();
      if (start.registerKind !== kind) return answer(404, page("Not found", "The reporting dataset is not configured."));
      // Re-resolved at the fence too, so a signed-out or replaced session releases nothing.
      const authorize = (database: DatabaseSync, references: string[]) => {
        if (reader(database)?.principal !== principal) return false;
        const allowed = (grant: ReportingPermission) => reportingPermission(database, principal, grant, "*") &&
          references.every((reference) => reportingPermission(database, principal, grant, reference));
        return allowed(permission) && (!audit || allowed("reporting-audit"));
      };
      try {
        const report = await partitionedSourceRegisterReport(store, casePartitions!, datasetId, asOf, audit, authorize);
        if (report.status === "denied") return denied();
        if (report.status === "not-found" || report.header.kind !== kind) {
          return answer(404, page("Not found", "The reporting dataset is not configured."));
        }
        return answer(200, { report: kind, surface, scope: "reporting-source-register", dataset: datasetId, asOf,
          cases: report.cases, evidence: report.evidence });
      } catch (error) {
        if (error instanceof PartitionedReportRefused) {
          return answer(409, { status: "case-partition-not-routed", reason: error.reason,
            ...(error.caseReference ? { case_reference: error.caseReference } : {}) });
        }
        if (error instanceof UnknownCasePartition || error instanceof IncompleteCasePartition) {
          return answer(409, { status: "case-partition-not-routed" });
        }
        throw error;
      }
    };
    (async () => {
      // The code exchange and token checks run before the store is entered, so no request waits on Entra.
      const outcome = url.pathname === "/auth/callback" && req.method === "GET" ? await oidc.completeSignIn(req, url) : undefined;
      const partitionEscalationAction = req.method === "POST"
        ? /^\/escalations\/([A-Z0-9-]+)-(?:ESC-[0-9]+|ESCALATION)\/(?:review|awaiting-information|decision)$/.exec(url.pathname)
        : null;
      const partitionRoute = req.method === "GET" ? /^\/(?:cases|workspace\/officer|audit\/cases)\/([A-Z0-9-]+)$/.exec(url.pathname) ??
        /^\/measurement\/cases\/([A-Z0-9-]+)\/context$/.exec(url.pathname) ??
        /^\/cases\/([A-Z0-9-]+)\/(?:requirements-agent|audit-agent|limits)$/.exec(url.pathname) ??
        /^\/cases\/([A-Za-z0-9-]+)\/(?:negotiation|negotiation-agent)$/.exec(url.pathname) ??
        /^\/negotiation\/([A-Za-z0-9-]+)$/.exec(url.pathname) ??
        /^\/audit\/negotiation\/([A-Za-z0-9-]+)$/.exec(url.pathname) ??
        /^\/audit\/correspondence\/([A-Za-z0-9-]+)\/[a-z0-9-]{1,80}$/.exec(url.pathname) ??
        /^\/officer\/cases\/([A-Za-z0-9-]+)\/reviews(?:\/window|\/agent\/[0-9a-f-]+)?$/.exec(url.pathname) ??
        /^\/officer\/cases\/([A-Za-z0-9-]+)\/award(?:\/portal|\/agent\/[0-9a-f-]+)?$/.exec(url.pathname) ??
        /^\/audit\/reviews\/([A-Za-z0-9-]+)$/.exec(url.pathname) ??
        /^\/audit\/awards\/([A-Za-z0-9-]+)$/.exec(url.pathname) ??
        /^\/audit\/transparency\/([A-Za-z0-9-]+)\/trace$/.exec(url.pathname) ??
        /^\/audit\/(?:offers|offer-history|a2a)\/([A-Za-z0-9-]+)$/.exec(url.pathname) ??
        /^\/gateway\/audit\/cases\/([A-Za-z0-9-]+)$/.exec(url.pathname) ??
        /^\/officer\/cases\/([A-Za-z0-9-]+)\/(?:offer-readiness|deadline-snapshot|offer-register)$/.exec(url.pathname) ??
        /^\/cases\/([A-Za-z0-9-]+)\/(?:clarifications|clarification-agent)$/.exec(url.pathname) ??
        /^\/workspace\/supplier\/([A-Z0-9-]+)\/[A-Za-z0-9-]+$/.exec(url.pathname) ??
        /^\/supplier\/cases\/([A-Za-z0-9-]+)\/(?:offers|sme|offer-history|record(?:\/download)?|timeline)$/.exec(url.pathname) ??
        /^\/supplier\/cases\/([A-Za-z0-9-]+)\/(?:negotiation|correspondence)$/.exec(url.pathname) ??
        /^\/supplier\/cases\/([A-Za-z0-9-]+)\/(?:questions|clarifications)$/.exec(url.pathname) ??
        /^\/audit\/clarifications\/([A-Za-z0-9-]+)$/.exec(url.pathname) ??
        /^\/officer\/cases\/([A-Za-z0-9-]+)\/limits-review$/.exec(url.pathname) ??
        /^\/(?:limits|supplier\/(?:cases|limits))\/([A-Za-z0-9-]+)$/.exec(url.pathname)
        : req.method === "POST" ? /^\/cases\/([A-Z0-9-]+)\/(?:edit|approve|notice\/(?:edit|validate|publish))$/.exec(url.pathname) ??
          /^\/cases\/([A-Z0-9-]+)\/audit-agent(?:\/[A-Za-z0-9-]+\/(?:decision|publish))?$/.exec(url.pathname) ??
          /^\/cases\/([A-Z0-9-]+)\/requirements-agent\/(?:propose|approve|reject|apply)$/.exec(url.pathname) ??
          /^\/cases\/([A-Za-z0-9-]+)\/(?:clarification-agent|negotiation-agent)$/.exec(url.pathname) ??
          /^\/cases\/([A-Z0-9-]+)\/(?:escalations|steps\/[a-z-]+\/complete)$/.exec(url.pathname) ??
          /^\/officer\/cases\/([A-Za-z0-9-]+)\/reviews\/(?:open|start|manual|agent(?:\/[0-9a-f-]+\/(?:decision|apply|qualification))?|[A-Za-z0-9-]+\/complete)$/.exec(url.pathname) ??
          /^\/officer\/cases\/([A-Za-z0-9-]+)\/award\/(?:assessment|comparison|inspect|decision|sign|close|agent(?:\/[0-9a-f-]+\/(?:decision|apply|qualification))?)$/.exec(url.pathname) ??
          /^\/negotiation\/([A-Za-z0-9-]+)\/(?:procedure|context|envelope|positions|close)$/.exec(url.pathname) ??
          /^\/cases\/([A-Za-z0-9-]+)\/(?:clarifications|clarification-clearances)$/.exec(url.pathname) ??
          /^\/supplier\/cases\/([A-Za-z0-9-]+)\/questions$/.exec(url.pathname) ??
          /^\/workspace\/supplier\/([A-Z0-9-]+)\/[A-Za-z0-9-]+\/(?:sign|submit)$/.exec(url.pathname) ??
          /^\/supplier\/cases\/([A-Za-z0-9-]+)\/(?:offers|sme)$/.exec(url.pathname) ??
          /^\/limits\/([A-Za-z0-9-]+)\/(?:publish|amendments|actions)$/.exec(url.pathname) ??
          partitionEscalationAction : null;
      const reviewWrite = !!casePartitions && req.method === "POST" &&
        /^\/review-applications(?:\/(?:coverage|[0-9a-f-]{36}))?$/.test(url.pathname);
      const effortWrite = !!casePartitions && req.method === "POST" &&
        ["/measurement/effort", "/measurement/observed-effort"].includes(url.pathname);
      const effortRead = !!casePartitions && req.method === "GET" && url.pathname === "/measurement/effort";
      const evidenceWrite = !!casePartitions && req.method === "POST" && url.pathname === "/evidence-delivery/requests";
      const evidenceRead = !!casePartitions && req.method === "GET" && url.pathname === "/evidence-delivery/requests";
      const evidenceRequest = casePartitions
        ? /^\/evidence-delivery\/requests\/([0-9a-f-]{36})(?:\/(packages|delivery|audit))?$/.exec(url.pathname) : null;
      const evidencePackage = casePartitions
        ? /^\/evidence-delivery\/packages\/([0-9a-f-]{36})\/(decision|export)$/.exec(url.pathname) : null;
      const evidenceLookup = !!(evidenceRequest || evidencePackage);
      const evidenceList = evidenceRead && !url.searchParams.get("case");
      const submittedCase = reviewWrite || effortWrite || evidenceWrite ? (await routingForm(req)).get("case") ?? "" : undefined;
      const submittedReference = reviewWrite ? submittedCase?.trim() : submittedCase;
      const partitionReference = partitionRoute?.[1] ??
        (req.method === "GET" && (effortRead || evidenceRead || ["/review-applications", "/review-applications/page"].includes(url.pathname))
          ? url.searchParams.get("case") ?? undefined : submittedReference);
      const officerQueue = req.method === "GET" && url.pathname === "/workspace/officer";
      const escalationQueue = req.method === "GET" && url.pathname === "/escalations";
      const supplierQueue = req.method === "GET" && url.pathname === "/workspace/supplier";
      const supplierOfferList = req.method === "GET" && url.pathname === "/supplier/tenders/offers";
      const offerObservation = req.method === "GET" && (
        /^\/audit\/offer-history\/[A-Za-z0-9-]+$/.test(url.pathname) ||
        /^\/gateway\/audit\/cases\/[A-Za-z0-9-]+$/.test(url.pathname) ||
        /^\/officer\/cases\/[A-Za-z0-9-]+\/offer-register$/.test(url.pathname) ||
        /^\/supplier\/cases\/[A-Za-z0-9-]+\/offer-history$/.test(url.pathname));
      if (casePartitions && (partitionReference || officerQueue || escalationQueue || reviewWrite || effortWrite || effortRead ||
        evidenceWrite || evidenceRead || evidenceLookup || supplierQueue || supplierOfferList)) {
        let reference = partitionReference;
        const access = await store.run((database) => {
          const session = resolveSession(database, req, config, principalDirectory);
          user = session?.principal;
          if (privacyAudit) {
            applyPrivacyRetention(database, privacyAudit);
            privacyAttempt = beginPrivacyAccess(database, privacyAudit, req, session);
          }
          const supplier = session?.role === "Supplier.Representative"
            ? supplierIdentity(database, session.principal) : undefined;
          const evidenceRoleAllowed = !!session && (evidenceRequest
            ? !evidenceRequest[2] ? req.method === "GET" && ["Procurement.Officer", "Procurement.Reviewer", "Procurement.Auditor"].includes(session.role)
              : evidenceRequest[2] === "audit" ? req.method === "GET" && session.role === "Procurement.Auditor"
              : req.method === "POST" && session.role === "Procurement.Officer"
            : !!evidencePackage && (evidencePackage[2] === "decision" ? req.method === "POST" && session.role === "Procurement.Reviewer"
              : req.method === "GET" && ["Procurement.Officer", "Procurement.Reviewer"].includes(session.role)));
          const routeAllowed = !!session && (partitionEscalationAction
            ? session.role === "Procurement.Reviewer" && hasCaseAssignment(database, session, partitionEscalationAction[1])
            : evidenceLookup ? evidenceRoleAllowed : humanRouteAllowed(database, req, url, session));
          const allowed = !!session && routeAllowed &&
            (!(reviewWrite || effortWrite || evidenceWrite) || hasCaseAssignment(database, session, submittedReference ?? "")) &&
            (session.role !== "Supplier.Representative" ||
              (!!supplier && (supplierQueue || supplierOfferList ||
                authorization(database, session.principal, reference ?? "", "view-case") === "allowed")));
          const assignedReferences = (officerQueue || escalationQueue || evidenceList || evidenceLookup || supplierQueue || supplierOfferList) && session && allowed
            ? database.prepare(`SELECT case_reference FROM auth_case_assignments
              WHERE principal = ? AND role = ? AND status = 'active'`).all(session.principal, session.role)
              .map((row) => String(row.case_reference))
            : [];
          const references = session && (supplierQueue || supplierOfferList)
            ? assignedReferences.filter((item) => authorization(database, session.principal, item, "view-case") === "allowed")
            : assignedReferences;
          const membershipSnapshot = session?.role === "Procurement.Officer" && req.method === "POST" &&
            (/^\/cases\/[A-Za-z0-9-]+\/(?:clarifications|clarification-agent|negotiation-agent)$/.test(url.pathname) ||
              /^\/negotiation\/[A-Za-z0-9-]+\/positions$/.test(url.pathname) || evidenceWrite) ||
            session?.role === "Procurement.Auditor" && req.method === "GET" &&
              (/^\/audit\/correspondence\/[A-Za-z0-9-]+\/[a-z0-9-]{1,80}$/.test(url.pathname) ||
                /^\/audit\/transparency\/[A-Za-z0-9-]+\/trace$/.test(url.pathname)) || offerObservation;
          const recipientOrganisations = allowed && membershipSnapshot
            ? database.prepare("SELECT supplier_org FROM offer_supplier_memberships WHERE tender_id = ? ORDER BY supplier_org")
              .all(reference ?? "").map((row) => String(row.supplier_org)) : undefined;
          const actorKinds = allowed && offerObservation
            ? Object.fromEntries(database.prepare("SELECT identity, kind FROM access_people").all()
              .map((row) => [String(row.identity), String(row.kind)])) : undefined;
          return { session, allowed, references, supplierOrganisation: supplier?.organisation, recipientOrganisations,
            actorKinds, supplierSme: supplierQueue && supplier ? supplierSme(database, supplier.organisation).status : undefined };
        });
        const supplierViews: { reference: string; result: "allowed" | "denied"; detail: string }[] = [];
        const recordSupplierView = (result: "allowed" | "denied", detail: string) => {
          if (!reference) throw new Error("Missing supplier offer-view case");
          supplierViews.push({ reference, result, detail });
        };
        let auditAttempted = false;
        const finishAudit = async (status: number) => {
          auditAttempted = true;
          if (privacyAttempt !== undefined || (status < 400 && supplierViews.length)) await store.run((database) => {
            if (status < 400 && supplierViews.length) {
              if (!access.session || !access.supplierOrganisation) throw new Error("Missing shared supplier audit context");
              for (const view of supplierViews) recordOfferView(database, access.session.principal, access.supplierOrganisation,
                view.reference, view.result, view.detail);
            }
            if (privacyAttempt !== undefined) finishPrivacyAccess(database, privacyAttempt, status);
          });
        };
        try {
          if (!access.session) {
            await finishAudit(303);
            res.writeHead(303, { location: `/auth/login?returnTo=${encodeURIComponent(safeReturnTo(url.pathname + url.search))}`, "cache-control": "no-store" });
            res.end();
          } else if (!access.allowed) {
            await finishAudit(403);
            send(res, 403, page("Denied", "No assignment for this route or case."));
          } else if (supplierQueue || supplierOfferList) {
            const supplierOrganisation = access.supplierOrganisation;
            const supplierSession = access.session;
            if (!supplierOrganisation) throw new Error("Missing authorized supplier list context");
            const drafts: SupplierDraftEntry[] = [];
            const tenders: Record<string, unknown>[] = [];
            for (const assignedCase of access.references) {
              await casePartitions.store(store, assignedCase).run((database) => {
                if (supplierQueue) drafts.push(...caseSupplierDrafts(database, assignedCase, supplierOrganisation));
                else {
                  const evidence = caseSupplierEvidence(database, assignedCase, {
                    caseReference: assignedCase, principal: supplierSession.principal, role: supplierSession.role, supplierOrganisation,
                    recordView: (result, detail) => supplierViews.push({ reference: assignedCase, result, detail }),
                  });
                  if (evidence) tenders.push(evidence);
                }
              });
            }
            if (supplierQueue) {
              if (access.supplierSme === undefined) throw new Error("Missing supplier SME status");
              await finishAudit(200);
              renderSupplierQueue(req, res, drafts, access.supplierSme, false);
            } else {
              await finishAudit(200);
              sendJson(res, 200, { supplier_organisation: supplierOrganisation,
                tenders: tenders.sort((a, b) => String(a.case_id).localeCompare(String(b.case_id))) });
            }
          } else if (evidenceList) {
            const asOf = url.searchParams.get("as_of") ?? new Date().toISOString().slice(0, 10);
            if (!isEvidenceDate(asOf)) {
              await finishAudit(400);
              return sendJson(res, 400, { status: "invalid-as-of" });
            }
            const entries: ReturnType<typeof caseEvidenceRequests> = [];
            for (const assignedCase of access.references) {
              entries.push(...await casePartitions.store(store, assignedCase).run((database) =>
                caseEvidenceRequests(database, assignedCase, asOf)));
            }
            entries.sort((a, b) => a.registeredAt.localeCompare(b.registeredAt) || a.requestId.localeCompare(b.requestId));
            await finishAudit(200);
            sendJson(res, 200, { external_tenant_access: false, requests: entries.map((entry) => entry.view) });
          } else if (officerQueue) {
            const entries: OfficerQueueEntry[] = [];
            for (const assignedCase of access.references) {
              const entry = await casePartitions.store(store, assignedCase).run((database) => {
                if (!database.prepare("SELECT 1 FROM cases WHERE reference = ?").get(assignedCase)) {
                  throw new Error("Mapped case partition has no case row");
                }
                return officerQueueEntry(database, assignedCase);
              });
              if (entry) entries.push(entry);
            }
            await finishAudit(200);
            renderOfficerQueue(req, res, entries);
          } else if (escalationQueue) {
            const entries: EscalationQueueEntry[] = [];
            for (const assignedCase of access.references) {
              const found = await casePartitions.store(store, assignedCase).run((database) => {
                if (!database.prepare("SELECT 1 FROM cases WHERE reference = ?").get(assignedCase)) {
                  throw new Error("Mapped case partition has no case row");
                }
                return partitionedEscalationQueue(database, assignedCase);
              });
              entries.push(...found);
            }
            await finishAudit(200);
            renderPartitionedEscalationQueue(res, entries);
          } else {
            if (evidenceLookup) {
              const identifier = evidenceRequest ?? evidencePackage!;
              const kind = evidenceRequest ? "request" : "package";
              for (const assignedCase of access.references) {
                const found = await casePartitions.store(store, assignedCase).run((database) =>
                  caseHasEvidenceIdentifier(database, assignedCase, kind, identifier[1]));
                if (found) {
                  if (reference) throw new Error("Evidence identifier exists in multiple assigned cases");
                  reference = assignedCase;
                }
              }
              if (!reference) {
                await finishAudit(403);
                return send(res, 403, page("Denied", "No assignment for this route or case."));
              }
            }
            if (!reference) throw new Error("Missing case partition reference");
            const inSharedCase = <T>(caseReference: string, operation: (database: DatabaseSync) => T) => {
              if (caseReference !== reference) throw new Error("Agent check outside authorized case");
              return store.run((database) => {
                const entry = casePartitionOf(database, caseReference);
                if (!entry || entry.status !== "active") throw new UnknownCasePartition();
                if (entry.unassigned_tables.length) throw new IncompleteCasePartition(entry.unassigned_tables);
                return operation(database);
              });
            };
            const agentPartition: AgentPartitionScope = {
              governance: (caseReference) => inSharedCase(caseReference, (database) => {
                const assignment = agentAssignment(database, caseReference) ?? null;
                const restriction = governingCase(database, caseReference) !== caseReference || !assignment
                  ? "unlinked-workflow" : assignment.mode === "off" ? "agents-off" : null;
                return { assignment, restriction, workflowLinks: workflowLinks(database, caseReference) };
              }),
              sharedPaused: (agentId, caseReference) => inSharedCase(caseReference, (database) =>
                isAgentPaused(database, agentId, caseReference)),
            };
            if (effortRead || effortWrite) {
              if (!caseLedgerPartitions?.shred) {
                await finishAudit(503);
                return sendJson(res, 503, { status: "observed-effort-retention-unavailable" });
              }
              await applyCaseObservedEffortRetention(store, casePartitions, caseLedgerPartitions, reference);
            }
            const located = inferenceIn(inference, { kind: "case-partition", partitionId: casePartitionId(reference) });
            await serveStoredRequest(casePartitions.store(store, reference), req, res,
              (database, response) => handle(database, req, response,
                located, false, access.session!.principal,
                businessRegister, access.session, undefined, reference, access.supplierOrganisation, false, access.recipientOrganisations,
                recordSupplierView, access.actorKinds, agentPartition),
              recordGateway, undefined, (answer) => finishAudit(answer.status));
          }
        } catch (error) {
          const unavailable = error instanceof UnknownCasePartition || error instanceof IncompleteCasePartition;
          if (!auditAttempted) await finishAudit(unavailable ? 409 : 500);
          if (unavailable && !res.headersSent) return sendJson(res, 409, {
            status: "case-partition-not-routed", ...(reference ? { case_reference: reference } : {}),
          });
          throw error;
        }
        return;
      }
      const registerReport = req.method === "GET"
        ? /^\/reporting\/views\/(outcomes|business-case)\/([A-Za-z0-9._-]+)\/(kpi-view|audit-export)$/.exec(url.pathname) : null;
      if (casePartitions && registerReport) {
        return servePartitionedRegisterReport(registerReport[1] as "outcomes" | "business-case", registerReport[2],
          registerReport[3] as "kpi-view" | "audit-export");
      }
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
        if (casePartitions && req.method === "GET" && /^\/audit\/access\/cases\/[A-Za-z0-9-]+$/.test(url.pathname)) {
          if (await handleSupplierObservations(database, req, response, url, session.principal)) return;
        }
        if (casePartitions && req.method === "POST" && url.pathname === "/cases") {
          return createPartitionedCase(database, req, response, session, casePartitions);
        }
        if (casePartitions && !sharedCaseLedgerRoute(req, url)) {
          return sendJson(response, 409, { status: "case-partition-not-routed" });
        }
        return handle(database, req, response, inferenceIn(inference, { kind: "shared" }), false, user, businessRegister, session,
          undefined, undefined, undefined, !!casePartitions);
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
  if (storageMode === "azure-sql-case-ledger" && authConfig.kind === "entra") {
    throw new Error("Entra case-ledger HTTP integration is incomplete");
  }
  const harness = harnessPort();
  // Case-ledger mode keeps each registered tender in its own encrypted partition (synthetic-only).
  const caseLedger = storageMode === "azure-sql-case-ledger"
    ? await (await import("../storage/azure-sql-case-ledger.ts")).connectCaseLedgerWorkspaces(process.env, initializeWorkspace)
    : undefined;
  const store = caseLedger ? caseLedger.store : storageMode === "azure-sql-checkpoint"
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
  const casePartitions = caseLedger && casePartitionedCases(caseLedger.partitions);
  const retainObservedEffort = async () => {
    if (caseLedger) {
      await applyLedgerObservedEffortRetention(store, caseLedger.partitions, SHARED_CASE_PARTITION);
    } else {
      await store.run((database) => { applyObservedEffortRetention(database); });
    }
    if (casePartitions && caseLedger && authConfig.kind === "entra") {
      await applyPartitionedObservedEffortRetention(store, casePartitions, caseLedger.partitions);
    }
  };
  await retainObservedEffort();
  setInterval(() => {
    void retainObservedEffort()
      .catch(() => console.error(JSON.stringify({ event: "observed-effort.retention.failed" })));
  }, 60 * 60 * 1000).unref();
  const journalKeyExpiry = syntheticJournalKeyExpiry(process.env);
  const inferenceCallJournal = storageMode !== "sqlite"
    ? (await import("../storage/azure-sql-call-journal.ts")).sqlCallJournal(
      await (await import("../storage/azure-sql.ts")).connectSql(process.env), undefined, journalKeyExpiry)
    : sqliteCallJournal(process.env.CASE_DB === ":memory:" ? ":memory:" : `${process.env.CASE_DB ?? "cases.sqlite"}.calls.sqlite`,
      undefined, journalKeyExpiry);
  // Recovery routes each call by its sealed owning store, never by case reference. The server binds the journal to the
  // store each request is routed to (shared, a tender partition or a case partition), and one reconciler runs per store.
  const reconcileCalls = () => (caseLedger
    ? reconcileInferenceCallJournalByStore(store, inferenceCallJournal, {
      tender: (id) => caseLedger.tenderWorkspaces.store(store, id),
      casePartition: casePartitions ? (reference) => casePartitions.store(store, reference) : undefined,
    })
    : reconcileInferenceCallJournal(store, inferenceCallJournal).then(({ unrouted }) => [{ store: { kind: "shared" } as JournalStoreLocator, unrouted }]))
    .then((results) => {
      for (const { store: located, unrouted } of results) {
        if (unrouted) console.error(JSON.stringify({ event: "inference.journal.reconcile_unrouted", store: located.kind, calls: unrouted }));
      }
    })
    .catch(() => console.error(JSON.stringify({ event: "inference.journal.reconcile_failed" })));
  await reconcileCalls();
  const callReconciliation = setInterval(() => { void reconcileCalls(); }, 5 * 60 * 1000);
  callReconciliation.unref();
  // Unbound here: createOfficerServer binds it to the store each request is routed to.
  const inference = journaledInference(createInferenceClientFromEnv(), inferenceCallJournal);
  const server = createOfficerServer(store, inference, {
    tenderWorkspaces: caseLedger?.tenderWorkspaces,
    casePartitions,
    caseLedgerPartitions: caseLedger?.partitions,
  });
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
    : createOfficerServer(store, inference, {
      auth: { kind: "mock" }, keyRequired: true, syntheticHarness: true, tenderWorkspaces: caseLedger?.tenderWorkspaces,
    });
  const listening = (target: ReturnType<typeof createServer>) => {
    const address = target.address();
    if (!address || typeof address === "string") throw new Error("Server did not bind a TCP port");
    return address.port;
  };
  let stopSelfProbes: (() => void) | undefined;
  // Started only once every listener is bound, so the harness's resolved port (even an ephemeral one) is known.
  const startSelfProbes = (port: number, harnessPortValue?: number) => {
    const plan = selfProbeTarget({ enabled: process.env.HEALTH_PROBE_SELF_FLOWS === "true", accessKey: process.env.SYNTHETIC_ACCESS_KEY,
      auth: authConfig.kind, mainPort: port, harnessPort: harnessPortValue });
    if (!plan) return undefined;
    if ("skipped" in plan) {
      console.error(JSON.stringify({ event: "health.self_probe.skipped", reason: plan.skipped }));
      return `skipped:${plan.skipped}`;
    }
    const accessKey = process.env.SYNTHETIC_ACCESS_KEY!;
    void Promise.all([import("../monitoring/probe.ts"), import("../monitoring/telemetry.ts")]).then(([probe, telemetry]) => {
      stopSelfProbes = probe.startSelfFlowProbes({ environment: process.env.DEPLOYMENT_ENVIRONMENT ?? "", accessKey,
        target: plan.target, emit: (result) => telemetry.signal(...probe.probeSignal(result)) });
    });
    return plan.target;
  };
  server.listen(Number(process.env.PORT ?? 3000), runtimeMode.host, () => {
    startHeartbeat();
    const port = listening(server);
    const startXRoad = (harnessPortValue?: number) => {
      const report = () => {
        const selfProbes = startSelfProbes(port, harnessPortValue);
        console.log(JSON.stringify({ port, host: runtimeMode.host, auth: authConfig.kind,
          ...(harnessPortValue !== undefined ? { harness_port: harnessPortValue } : {}),
          ...(xroadServer ? { xroad_port: listening(xroadServer) } : {}),
          ...(selfProbes !== undefined ? { self_flow_probes: selfProbes } : {}) }));
      };
      if (xroadServer) xroadServer.listen(xroadPort!, runtimeMode.host, report);
      else report();
    };
    if (!harnessServer) return startXRoad();
    harnessServer.listen(harness, runtimeMode.host, () => startXRoad(listening(harnessServer)));
  });
  process.once("SIGTERM", () => {
    if (privacyRetention) clearInterval(privacyRetention);
    clearInterval(callReconciliation);
    stopSelfProbes?.();
    const listeners = [server, ...(harnessServer ? [harnessServer] : []), ...(xroadServer ? [xroadServer] : [])];
    void closeWorkspaceServers(store, listeners).then(() => inferenceCallJournal.close()).then(shutdownTelemetry).catch(() => {
      console.error(JSON.stringify({ event: "application.shutdown.failed" }));
      process.exitCode = 1;
    });
  });
}
