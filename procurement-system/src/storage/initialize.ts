import type { DatabaseSync } from "node:sqlite";
import { initAccess } from "../officer-workspace/access.ts";
import { seedAccess } from "../campaign/fixtures/access.ts";
import { seedAccessAudit } from "../campaign/fixtures/access-audit.ts";
import { initEscalations } from "../officer-workspace/escalation.ts";
import { seedEscalations } from "../campaign/fixtures/escalations.ts";
import { initLimits } from "../officer-workspace/limits.ts";
import { seedLimits } from "../campaign/fixtures/limits.ts";
import { seedLimitsReview } from "../campaign/fixtures/limits-review.ts";
import { initOffers } from "../officer-workspace/offers.ts";
import { seedOfferAccess, seedOfferExerciseAssignments, seedOffers } from "../campaign/fixtures/offers.ts";
import { initSupplierObservations } from "../officer-workspace/supplier-observations.ts";
import { seedOfferRegisterAccess, seedSupplierObservations } from "../campaign/fixtures/supplier-observations.ts";
import { initReviews } from "../officer-workspace/reviews.ts";
import { initAward } from "../officer-workspace/award.ts";
import { seedReviewTenders } from "../campaign/fixtures/review-tenders.ts";
import { initClarifications } from "../officer-workspace/clarifications.ts";
import { initTransparency } from "../officer-workspace/transparency.ts";
import { seedTransparency, seedTransparencyRecords } from "../campaign/fixtures/transparency.ts";
import { initOperations } from "../officer-workspace/operations.ts";
import { seedOperations, seedOperationsAssignments } from "../campaign/fixtures/operations.ts";
import { initWorkspace } from "../officer-workspace/workspace.ts";
import { initWorkspacePrincipals } from "../officer-workspace/principals.ts";
import { seedGatewayAuditAssignments, seedWorkspacePrincipals } from "../campaign/fixtures/workspace-principals.ts";
import { initQualification } from "../officer-workspace/qualification.ts";
import { seedQualificationAssignments } from "../campaign/fixtures/qualification.ts";
import { initAgentRuntime } from "../agent-runtime/runtime.ts";
import { initRequirements } from "../officer-workspace/requirements.ts";
import { initNoticeContexts } from "../officer-workspace/notice-validation.ts";
import { seedNoticeContexts } from "../campaign/fixtures/notice-contexts.ts";
import { initGatewayClients } from "../officer-workspace/gateway-clients.ts";
import { initNegotiation } from "../officer-workspace/negotiation.ts";
import { initEvidenceDelivery } from "../officer-workspace/evidence-delivery.ts";
import { seedEvidenceDelivery } from "../campaign/fixtures/evidence-delivery.ts";
import { initReviewApplications } from "../officer-workspace/review-applications.ts";
import { initEffort } from "../officer-workspace/effort.ts";
import { seedCampaignNeedCaseEffortAccess, seedReporting, seedReportingMeasurementFacts, seedReportingUnavailableItems } from "../campaign/fixtures/reporting.ts";
import { seedReportingSourceRegisters } from "../campaign/fixtures/reporting-registers.ts";
import { initSourceRegisters } from "../reporting/source-registers.ts";
import { initTenderWorkspaces } from "./tender-workspaces.ts";
import { initRecoverySimulation } from "../officer-workspace/recovery-simulation.ts";
import { initRecoveryProbe } from "../officer-workspace/recovery-probe.ts";
import { seedRecoveryProbe } from "../campaign/fixtures/recovery.ts";
import { initGatewayLog } from "../officer-workspace/gateway-log.ts";
import { initAuth } from "../identity/accounts.ts";
import { initPrivacyAudit } from "../identity/privacy-audit.ts";
import { initA2AXRoad } from "../officer-workspace/a2a-xroad.ts";
import { initProductData } from "../officer-workspace/product-data.ts";
import { initAgentAssignments } from "../officer-workspace/agent-assignment.ts";
import { seedNegotiationCases } from "../campaign/fixtures/negotiation.ts";
import { initCasePartitionMap } from "./case-partition-map.ts";
import { installCasePartitionGuards } from "./case-split.ts";

export type WorkspaceInitialization = {
  /** False permanently suppresses synthetic seeds in a schema-only case partition. */
  fixtures?: boolean;
};

function seedOnce(db: DatabaseSync, version: string, seed: (database: DatabaseSync) => void): void {
  if (db.prepare("SELECT 1 FROM synthetic_seed_migrations WHERE version = ?").get(version)) return;
  db.exec("SAVEPOINT synthetic_seed_migration");
  try {
    seed(db);
    db.prepare("INSERT INTO synthetic_seed_migrations VALUES (?, ?)").run(version, new Date().toISOString());
    db.exec("RELEASE synthetic_seed_migration");
  } catch (error) {
    db.exec("ROLLBACK TO synthetic_seed_migration; RELEASE synthetic_seed_migration");
    throw error;
  }
}

export type WorkspaceProfile = "empty" | "synthetic" | "test";

export function workspaceProfile(env: NodeJS.ProcessEnv = process.env): WorkspaceProfile {
  const profile = env.WORKSPACE_PROFILE ?? "empty";
  if (profile !== "empty" && profile !== "synthetic" && profile !== "test") {
    throw new Error("WORKSPACE_PROFILE must be empty, synthetic or test");
  }
  return profile;
}

function recordWorkspaceProfile(db: DatabaseSync, profile: WorkspaceProfile): void {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
    .map((row) => String(row.name));
  const recorded = tables.includes("workspace_data_profile")
    ? db.prepare("SELECT profile FROM workspace_data_profile WHERE id = 1").get() : undefined;
  if (recorded && recorded.profile !== "empty" && recorded.profile !== "synthetic") {
    throw new Error("Invalid recorded workspace profile");
  }
  const seeded = tables.includes("synthetic_seed_migrations") &&
    !!db.prepare("SELECT 1 FROM synthetic_seed_migrations LIMIT 1").get();
  if (profile === "empty" && (recorded?.profile === "synthetic" || seeded)) {
    throw new Error("A workspace containing synthetic seeds requires the synthetic or test profile");
  }
  if (profile === "empty" && !recorded) {
    for (const table of tables.filter((name) => name !== "workspace_data_profile")) {
      if (db.prepare(`SELECT 1 FROM "${table.replaceAll('"', '""')}" LIMIT 1`).get()) {
        throw new Error("An unclassified populated workspace requires explicit profile selection");
      }
    }
  }
  db.exec(`CREATE TABLE IF NOT EXISTS workspace_data_profile (
    id INTEGER PRIMARY KEY CHECK (id = 1), profile TEXT NOT NULL CHECK (profile IN ('empty', 'synthetic'))
  )`);
  db.prepare(`INSERT INTO workspace_data_profile VALUES (1, ?)
    ON CONFLICT(id) DO UPDATE SET profile = excluded.profile`).run(profile === "empty" ? "empty" : "synthetic");
}

export function initializeWorkspace(
  db: DatabaseSync, selection: WorkspaceProfile | WorkspaceInitialization = workspaceProfile(),
): void {
  const requested = typeof selection === "string" ? selection : workspaceProfile();
  if (requested !== "empty" && requested !== "synthetic" && requested !== "test") {
    throw new Error("Unknown workspace profile");
  }
  const suppressed = typeof selection !== "string" && selection.fixtures === false ||
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'workspace_seed_policy'").get() &&
      !!db.prepare("SELECT 1 FROM workspace_seed_policy WHERE id = 1 AND fixtures = 'disabled'").get();
  const profile = suppressed ? "empty" : requested;
  recordWorkspaceProfile(db, profile);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS workspace_seed_policy (
      id INTEGER PRIMARY KEY CHECK (id = 1), fixtures TEXT NOT NULL CHECK (fixtures = 'disabled')
    );
    CREATE TABLE IF NOT EXISTS synthetic_seed_migrations (
      version TEXT PRIMARY KEY, applied_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cases (
      reference TEXT PRIMARY KEY, need TEXT NOT NULL, creator TEXT NOT NULL,
      authorized_at_action INTEGER NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS case_creation_receipts (
      case_reference TEXT PRIMARY KEY REFERENCES cases(reference),
      request_sha256 TEXT NOT NULL, context_sha256 TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS versions (
      id TEXT PRIMARY KEY, case_reference TEXT NOT NULL REFERENCES cases(reference),
      number INTEGER NOT NULL, quantity INTEGER NOT NULL, author TEXT NOT NULL,
      supersedes TEXT REFERENCES versions(id), created_at TEXT NOT NULL,
      UNIQUE(case_reference, number)
    );
    CREATE TABLE IF NOT EXISTS approvals (
      version_id TEXT PRIMARY KEY REFERENCES versions(id), actor TEXT NOT NULL,
      actor_type TEXT NOT NULL, authorized_at_action INTEGER NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS approval_attempts (
      id INTEGER PRIMARY KEY, case_reference TEXT NOT NULL REFERENCES cases(reference),
      version_id TEXT NOT NULL, actor TEXT NOT NULL, authorized INTEGER NOT NULL,
      result TEXT NOT NULL, before_status TEXT NOT NULL, before_approved INTEGER NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS notices (
      case_reference TEXT PRIMARY KEY REFERENCES cases(reference),
      version INTEGER NOT NULL, title TEXT NOT NULL, context TEXT NOT NULL,
      requirements_version TEXT NOT NULL, published INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS notice_events (
      id INTEGER PRIMARY KEY, case_reference TEXT NOT NULL REFERENCES cases(reference),
      version INTEGER NOT NULL, type TEXT NOT NULL, actor TEXT NOT NULL,
      details TEXT NOT NULL, created_at TEXT NOT NULL
    );
  `);
  if (suppressed) db.prepare("INSERT OR IGNORE INTO workspace_seed_policy VALUES (1, 'disabled')").run();
  initAgentAssignments(db);
  initAccess(db);
  initEscalations(db);
  initLimits(db);
  initOffers(db);
  initSupplierObservations(db);
  initReviews(db);
  initAward(db);
  initClarifications(db);
  initTransparency(db);
  initOperations(db);
  initWorkspace(db);
  initWorkspacePrincipals(db);
  initQualification(db);
  initAgentRuntime(db);
  initRequirements(db);
  initNoticeContexts(db);
  initGatewayClients(db);
  initNegotiation(db);
  initEvidenceDelivery(db);
  initReviewApplications(db);
  initEffort(db);
  initSourceRegisters(db);
  initTenderWorkspaces(db);
  initRecoverySimulation(db);
  initRecoveryProbe(db);
  initGatewayLog(db);
  initAuth(db);
  initPrivacyAudit(db);
  initA2AXRoad(db);
  initProductData(db);
  initCasePartitionMap(db);
  installCasePartitionGuards(db);
  if (profile === "empty") return;
  seedOnce(db, "access-v1", seedAccess);
  seedOnce(db, "workspace-principals-v1", seedWorkspacePrincipals);
  seedOnce(db, "gateway-audit-assignments-v1", seedGatewayAuditAssignments);
  seedOnce(db, "qualification-assignments-v1", seedQualificationAssignments);
  seedOnce(db, "notice-contexts-v1", seedNoticeContexts);
  seedOnce(db, "access-audit-v1", seedAccessAudit);
  seedOnce(db, "escalations-v1", seedEscalations);
  seedOnce(db, "limits-v1", seedLimits);
  seedOnce(db, "limits-review-v1", seedLimitsReview);
  seedOnce(db, "offers-v1", seedOffers);
  seedOnce(db, "offer-access-v1", seedOfferAccess);
  seedOnce(db, "offer-exercise-assignments-v1", seedOfferExerciseAssignments);
  seedOnce(db, "supplier-observations-v1", seedSupplierObservations);
  seedOnce(db, "offer-register-access-v1", seedOfferRegisterAccess);
  seedOnce(db, "review-tenders-v1", seedReviewTenders);
  seedOnce(db, "evidence-delivery-v1", seedEvidenceDelivery);
  seedOnce(db, "transparency-v1", seedTransparency);
  seedOnce(db, "transparency-records-v1", seedTransparencyRecords);
  seedOnce(db, "operations-v1", seedOperations);
  seedOnce(db, "operations-assignments-v1", seedOperationsAssignments);
  seedOnce(db, "recovery-probe-v1", seedRecoveryProbe);
  seedOnce(db, "negotiation-v1", seedNegotiationCases);
  seedOnce(db, "reporting-v1", seedReporting);
  seedOnce(db, "reporting-unavailable-v1", seedReportingUnavailableItems);
  seedOnce(db, "campaign-need-case-effort-access-v1", seedCampaignNeedCaseEffortAccess);
  seedOnce(db, "reporting-measurement-facts-v1", seedReportingMeasurementFacts);
  seedOnce(db, "reporting-source-registers-v1", seedReportingSourceRegisters);
}
