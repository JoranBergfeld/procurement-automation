import type { DatabaseSync } from "node:sqlite";
import { negotiationRules } from "../../officer-workspace/negotiation-rules.ts";

export const deliveryRuleContext = {
  procedureStart: "2026-11-02", contractKind: "supplies", buyerType: "subcentral", estimatedValueEur: 85_000,
  tenderDeadline: "2026-11-17", calendar: { version: "synthetic-calendar-v1", holidays: [] },
  buyerRules: { version: "synthetic-buyer-v1", permitsNegotiation: true, allowedTerms: ["delivery-adjustment-units"],
    bounds: { "delivery-adjustment-units": { minimum: 90, maximum: 120 } } },
  publishedTerms: ["delivery-adjustment-units"],
  termDefinitions: { "delivery-adjustment-units": { kind: "commercial", unit: "units", label: "delivery adjustment" } },
};

// Called only by the existing synthetic workspace initializer; the rule engine itself seeds no cases or bindings.
export function seedNegotiationCases(db: DatabaseSync): void {
  const fixtures = [
    ["SYN-LIMIT-001", "auditor-limit-001"], ["SYN-LIMIT-002", "auditor-limit-002"],
    ["SYN-NEG-101", "auditor-negotiation"], ["SYN-NEG-102", "auditor-negotiation"], ["SYN-NEG-103", "auditor-negotiation"],
  ];
  for (const [reference, auditor] of fixtures) {
    db.prepare("INSERT OR IGNORE INTO cases VALUES (?, ?, ?, 1, ?)")
      .run(reference, "synthetic negotiation fixture", "system-negotiation-fixture", new Date().toISOString());
    for (const organisation of ["org-amber-pine", "org-silver-birch"]) {
      db.prepare("INSERT OR IGNORE INTO offer_supplier_memberships VALUES (?, ?)").run(reference, organisation);
    }
    for (const [identity, role] of [["officer-case-001", "officer"], [auditor, "auditor"]]) {
      db.prepare("INSERT OR IGNORE INTO negotiation_case_access VALUES (?, ?, ?)").run(reference, identity, role);
    }
    const alias = reference === "SYN-LIMIT-001" ? ["SIM-NEG-001", "SYS-001"] : ["SIM-NEG-002", "SYS-002"];
    db.prepare("INSERT OR IGNORE INTO negotiation_basis_aliases VALUES (?, ?, ?, ?)")
      .run(reference, ...alias, negotiationRules.version);
  }
}
