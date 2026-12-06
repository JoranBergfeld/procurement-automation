import type { DatabaseSync } from "node:sqlite";

export function seedSupplierObservations(db: DatabaseSync): void {
  const reader = db.prepare("INSERT OR IGNORE INTO access_people VALUES (?, ?, ?)");
  for (const [identity, organisation, kind] of [
    ["gateway-auditor-001", "synthetic-gateway-operations", "gateway-auditor"],
    ["auditor-supplier-access-001", "synthetic-audit", "auditor"],
    ["auditor-variants-001", "synthetic-audit", "auditor"],
    ["officer-offer-register-001", "synthetic-contracting-authority", "offer-register-reader"],
  ]) reader.run(identity, organisation, kind);
  const scope = db.prepare("INSERT OR IGNORE INTO offer_observation_scopes VALUES (?)");
  const assign = db.prepare(`INSERT OR IGNORE INTO access_assignments
    (subject, organisation, case_id, action, status, granted_by) VALUES (?, ?, ?, ?, 'active', 'synthetic-seed')`);
  for (const [reference, auditor, organisation] of [
    ["SYN-LIMIT-001", "auditor-limit-001", "synthetic-authority"],
    ["SYN-LIMIT-002", "auditor-limit-002", "synthetic-authority"],
    ["SYN-VARIANTS-001", "auditor-variants-001", "synthetic-audit"],
  ]) {
    scope.run(reference);
    assign.run(auditor, organisation, reference, "audit-offer-history");
  }
  for (const [subject, organisation, action] of [
    ["gateway-auditor-001", "synthetic-gateway-operations", "audit-gateway-reads"],
    ["auditor-supplier-access-001", "synthetic-audit", "audit-supplier-access"],
  ]) assign.run(subject, organisation, "*", action);
  db.prepare(`INSERT OR IGNORE INTO offer_versions (tender_id, supplier_org, offer_version, content, amount_eur, status, current)
    VALUES ('SYN-LIMIT-001', 'org-amber-pine', 'offer-A-match2-v1', 'MATCH002-OFFER-2E61', 50600, 'draft', 0)`).run();
  const evidence = db.prepare("INSERT OR IGNORE INTO offer_evidence VALUES (?, 'SYN-LIMIT-001', 'org-amber-pine', 'offer-A-match2-v1', ?, 1)");
  evidence.run("evidence-A-match2-spec", "Synthetic second matched-journey specification");
  evidence.run("evidence-A-match2-price", "Synthetic second matched-journey price");
}

export function seedOfferRegisterAccess(db: DatabaseSync): void {
  const assign = db.prepare(`INSERT OR IGNORE INTO access_assignments
    (subject, organisation, case_id, action, status, granted_by) VALUES (?, ?, ?, 'view-offer-register', 'active', 'synthetic-seed')`);
  for (const reference of ["SYN-LIMIT-001", "SYN-LIMIT-002", "SYN-VARIANTS-001"]) {
    assign.run("officer-offer-register-001", "synthetic-contracting-authority", reference);
    assign.run("officer-case-001", "synthetic-authority", reference);
  }
}
