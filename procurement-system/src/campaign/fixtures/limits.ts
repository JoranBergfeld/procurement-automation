import type { DatabaseSync } from "node:sqlite";

const policies = [
  {
    policy_version: "policy-limits-v3",
    policy_source: "synthetic-central-policy-fixture",
    effective_from: "2026-01-01",
    limits: { maximum_total_value_eur: 100000, maximum_negotiation_adjustment_eur: 20000 },
    prohibited_actions: [],
    indeterminate_actions: [],
  },
  {
    policy_version: "policy-limits-v7",
    policy_source: "synthetic-central-policy-fixture",
    effective_from: "2026-01-01",
    limits: { maximum_total_value_eur: 100000, maximum_negotiation_adjustment_eur: 20000 },
    prohibited_actions: ["change-published-award-criteria"],
    indeterminate_actions: ["apply-negotiation-envelope"],
  },
];

const cases = [
  { reference: "SYN-LIMIT-001", policy: "policy-limits-v3", need: "synthetic case-limit fixture",
    supplier: "supplier-case-001", supplierOrganisation: "org-amber-pine", auditor: "auditor-limit-001" },
  { reference: "SYN-LIMIT-002", policy: "policy-limits-v7", need: "synthetic policy-guardrail fixture",
    supplier: "supplier-case-002", supplierOrganisation: "org-silver-birch", auditor: "auditor-limit-002" },
];

export function seedLimits(db: DatabaseSync): void {
  const insertPolicy = db.prepare("INSERT OR IGNORE INTO system_limit_policies VALUES (?, ?, ?, ?, ?, ?)");
  for (const policy of policies) insertPolicy.run(
    policy.policy_version, policy.policy_source, policy.effective_from, JSON.stringify(policy.limits),
    JSON.stringify(policy.prohibited_actions), JSON.stringify(policy.indeterminate_actions));
  const insertCase = db.prepare("INSERT OR IGNORE INTO cases VALUES (?, ?, ?, 1, ?)");
  const configure = db.prepare("INSERT OR IGNORE INTO case_limit_configuration VALUES (?, ?)");
  const assign = db.prepare(`INSERT OR IGNORE INTO access_assignments
    (subject, organisation, case_id, action, status, granted_by) VALUES (?, ?, ?, ?, 'active', 'synthetic-seed')`);
  for (const entry of cases) {
    insertCase.run(entry.reference, entry.need, "system-limit-fixture", new Date().toISOString());
    configure.run(entry.reference, entry.policy);
    assign.run("officer-case-001", "synthetic-authority", entry.reference, "manage-limits");
    assign.run(entry.auditor, "synthetic-authority", entry.reference, "audit-limits");
    assign.run(entry.supplier, entry.supplierOrganisation, entry.reference, "view-limits");
  }
}
