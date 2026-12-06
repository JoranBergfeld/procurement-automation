import type { DatabaseSync } from "node:sqlite";
import { initAccess } from "../officer-workspace/access.ts";
import { seedAccess } from "../campaign/fixtures/access.ts";
import { initEscalations } from "../officer-workspace/escalation.ts";
import { initLimits } from "../officer-workspace/limits.ts";
import { seedLimits } from "../campaign/fixtures/limits.ts";
import { initOffers } from "../officer-workspace/offers.ts";
import { seedOfferAccess, seedOffers } from "../campaign/fixtures/offers.ts";
import { initSupplierObservations } from "../officer-workspace/supplier-observations.ts";
import { seedOfferRegisterAccess, seedSupplierObservations } from "../campaign/fixtures/supplier-observations.ts";
import { initReviews } from "../officer-workspace/reviews.ts";
import { initAward } from "../officer-workspace/award.ts";
import { seedReviewTenders } from "../campaign/fixtures/review-tenders.ts";
import { initClarifications } from "../officer-workspace/clarifications.ts";
import { initTransparency } from "../officer-workspace/transparency.ts";
import { initOperations } from "../officer-workspace/operations.ts";
import { initWorkspace } from "../officer-workspace/workspace.ts";
import { initQualification } from "../officer-workspace/qualification.ts";
import { initAgentRuntime } from "../agent-runtime/runtime.ts";
import { initRequirements } from "../officer-workspace/requirements.ts";
import { initGatewayClients } from "../officer-workspace/gateway-clients.ts";
import { initNegotiation } from "../officer-workspace/negotiation.ts";
import { initEvidenceDelivery } from "../officer-workspace/evidence-delivery.ts";
import { initReviewApplications } from "../officer-workspace/review-applications.ts";
import { initEffort } from "../officer-workspace/effort.ts";
import { initTenderWorkspaces } from "./tender-workspaces.ts";
import { initRecoverySimulation } from "../officer-workspace/recovery-simulation.ts";
import { initGatewayLog } from "../officer-workspace/gateway-log.ts";
import { initAuth } from "../identity/accounts.ts";
import { initPrivacyAudit } from "../identity/privacy-audit.ts";
import { initA2AXRoad } from "../officer-workspace/a2a-xroad.ts";
import { initProductData } from "../officer-workspace/product-data.ts";
import { initAgentAssignments } from "../officer-workspace/agent-assignment.ts";
import { seedNegotiationCases } from "../campaign/fixtures/negotiation.ts";

function seedOnce(db: DatabaseSync, version: string, seed: (database: DatabaseSync) => void): void {
  if (db.prepare("SELECT 1 FROM synthetic_seed_migrations WHERE version = ?").get(version)) return;
  seed(db);
  db.prepare("INSERT INTO synthetic_seed_migrations VALUES (?, ?)").run(version, new Date().toISOString());
}

export function initializeWorkspace(db: DatabaseSync): void {
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS synthetic_seed_migrations (
      version TEXT PRIMARY KEY, applied_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cases (
      reference TEXT PRIMARY KEY, need TEXT NOT NULL, creator TEXT NOT NULL,
      authorized_at_action INTEGER NOT NULL, created_at TEXT NOT NULL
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
  initAgentAssignments(db);
  initAccess(db);
  seedOnce(db, "access-v1", seedAccess);
  initEscalations(db);
  initLimits(db);
  seedOnce(db, "limits-v1", seedLimits);
  initOffers(db);
  seedOnce(db, "offers-v1", seedOffers);
  seedOnce(db, "offer-access-v1", seedOfferAccess);
  initSupplierObservations(db);
  seedOnce(db, "supplier-observations-v1", seedSupplierObservations);
  seedOnce(db, "offer-register-access-v1", seedOfferRegisterAccess);
  initReviews(db);
  initAward(db);
  seedOnce(db, "review-tenders-v1", seedReviewTenders);
  initClarifications(db);
  initTransparency(db);
  initOperations(db);
  initWorkspace(db);
  initQualification(db);
  initAgentRuntime(db);
  initRequirements(db);
  initGatewayClients(db);
  initNegotiation(db);
  seedOnce(db, "negotiation-v1", seedNegotiationCases);
  initEvidenceDelivery(db);
  initReviewApplications(db);
  initEffort(db);
  initTenderWorkspaces(db);
  initRecoverySimulation(db);
  initGatewayLog(db);
  initAuth(db);
  initPrivacyAudit(db);
  initA2AXRoad(db);
  initProductData(db);
}
