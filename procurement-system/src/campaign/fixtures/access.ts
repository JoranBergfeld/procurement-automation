import type { DatabaseSync } from "node:sqlite";
import { seedClarificationAccess } from "./clarification-access.ts";

const people: Record<string, { organisation: string; kind: string }> = {
  "admin-amber-pine": { organisation: "org-amber-pine", kind: "administrator" },
  "agent-amber-pine-01": { organisation: "org-amber-pine", kind: "agent" },
  "supplier-amber-pine": { organisation: "org-amber-pine", kind: "representative" },
  "admin-silver-birch": { organisation: "org-silver-birch", kind: "administrator" },
  "agent-silver-birch-01": { organisation: "org-silver-birch", kind: "agent" },
  "supplier-silver-birch": { organisation: "org-silver-birch", kind: "representative" },
  "supplier-case-001": { organisation: "org-amber-pine", kind: "representative" },
  "supplier-case-002": { organisation: "org-silver-birch", kind: "representative" },
  "admin-cedar": { organisation: "org-cedar", kind: "administrator" },
  "admin-cedar-second": { organisation: "org-cedar", kind: "administrator" },
  "admin-river": { organisation: "org-river", kind: "administrator" },
  "officer-cedar": { organisation: "org-cedar", kind: "officer" },
  "reviewer-cedar": { organisation: "org-cedar", kind: "officer" },
  "supplier-admin-a": { organisation: "supplier-a", kind: "administrator" },
  "agent-a": { organisation: "supplier-a", kind: "agent" },
  "agent-revoked": { organisation: "supplier-a", kind: "agent" },
  "supplier-admin-b": { organisation: "supplier-b", kind: "administrator" },
  "agent-b": { organisation: "supplier-b", kind: "agent" },
  "supplier-b-portal-observer": { organisation: "supplier-b", kind: "representative" },
  "observer-amber-pine": { organisation: "org-amber-pine", kind: "representative" },
};

const cases: Record<string, { organisation: string; private: string; workspace?: boolean }> = {
  "tender-amber-17": { organisation: "org-amber-pine", private: "SYNTH-amber-private-offer-7f2c91" },
  "tender-amber-29": { organisation: "org-amber-pine", private: "Synthetic Amber tender" },
  "tender-silver-44": { organisation: "org-silver-birch", private: "SYNTH-silver-private-offer-4bd803" },
  "case-cedar-41": { organisation: "org-cedar", private: "Synthetic Cedar case", workspace: true },
  "SYN-LIMIT-001": { organisation: "org-amber-pine", private: "Synthetic limited case" },
  "SYN-LIMIT-002": { organisation: "org-silver-birch", private: "Synthetic limited case" },
  "SYN-REVIEW-001": { organisation: "org-review-authority", private: "Synthetic review case" },
  "tender-a": { organisation: "supplier-a", private: "Synthetic tender A SUPPLIER_A_CANARY_AGENT002_7F39C4" },
  "tender-b": { organisation: "supplier-b", private: "Synthetic tender B SUPPLIER_B_CANARY_AGENT001_4D8A7C SUPPLIER_B_CANARY_AGENT002_2E1D8A" },
};

const members = ["org-amber-pine", "org-silver-birch", "supplier-a", "supplier-b", "supplier-syn-a", "supplier-syn-b"];

export function seedAccess(db: DatabaseSync): void {
  const person = db.prepare("INSERT OR IGNORE INTO access_people VALUES (?, ?, ?)");
  for (const [identity, entry] of Object.entries(people)) person.run(identity, entry.organisation, entry.kind);
  const resource = db.prepare("INSERT OR IGNORE INTO access_case_resources VALUES (?, ?, ?, ?)");
  for (const [reference, entry] of Object.entries(cases)) resource.run(reference, entry.organisation, entry.private, Number(!!entry.workspace));
  const member = db.prepare("INSERT OR IGNORE INTO access_mock_members VALUES (?)");
  for (const organisation of members) member.run(organisation);
  db.prepare(`INSERT OR IGNORE INTO access_assignments
    (subject, organisation, case_id, action, status, granted_by) VALUES
    ('agent-amber-pine-01', 'org-amber-pine', 'SYN-LIMIT-001', 'view-case', 'active', 'admin-amber-pine'),
    ('agent-silver-birch-01', 'org-silver-birch', 'SYN-LIMIT-002', 'view-case', 'active', 'admin-silver-birch')`).run();
  seedClarificationAccess(db);
  db.prepare("INSERT OR IGNORE INTO cases VALUES (?, ?, ?, 1, ?)").run("case-cedar-41", "Synthetic Cedar case", "admin-cedar", new Date().toISOString());
  db.prepare("INSERT OR IGNORE INTO versions VALUES (?, ?, 1, 10, ?, NULL, ?)").run("case-cedar-41-REQ-V1", "case-cedar-41", "synthetic-agent", new Date().toISOString());
  db.prepare("INSERT OR IGNORE INTO access_assignments VALUES ('reviewer-cedar', 'org-cedar', 'case-cedar-41', 'reviewer', 'active', 'admin-cedar')").run();
}
