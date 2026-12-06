import type { DatabaseSync } from "node:sqlite";
import { PLATFORM_ADMINS } from "../../identity/accounts.ts";

export function seedWorkspacePrincipals(db: DatabaseSync): void {
  const insert = db.prepare(`INSERT OR IGNORE INTO workspace_mock_principals
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`);
  const principal = (identity: string, options: {
    create?: boolean; edit?: boolean; approve?: boolean; view?: boolean; viewAll?: boolean;
    rawMockToken?: boolean; role?: string; landing?: string;
  } = {}) => insert.run(identity, Number(!!options.create), Number(!!options.edit), Number(!!options.approve),
    Number(!!options.view), Number(!!options.viewAll), Number(options.rawMockToken !== false), options.role ?? null, options.landing ?? null);

  principal("officer-case-001", { create: true, edit: true, approve: true, view: true, viewAll: true,
    role: "Procurement.Officer", landing: "/workspace/officer" });
  principal("staff-case-002", { view: true, role: "Procurement.Staff", landing: "/cases" });
  for (const identity of ["reviewer-esc-001", "reviewer-esc-002", "senior-reviewer-esc-001"]) {
    principal(identity, { view: true, viewAll: true, role: "Procurement.Reviewer", landing: "/workspace" });
  }
  for (const identity of ["supplier-case-001", "supplier-case-002"]) {
    principal(identity, { role: "Supplier.Representative", landing: "/supplier/notices" });
  }
  for (const identity of [
    "auditor-case-001", "auditor-case-002", "auditor-limit-001", "auditor-limit-002",
    "auditor-award-001", "auditor-esc-001", "auditor-esc-002", "gateway-log-auditor",
    "access-auditor-001", "access-auditor-002", "auditor-negotiation", "ops-auditor-001",
    "ops-auditor-002", "ops-trace-reader-001", "ops-trace-reader-002",
    "ops-kpi-reader-001", "ops-kpi-reader-002", "programme-owner", "assurance-owner",
    "gateway-route-auditor",
  ]) principal(identity, { role: "Procurement.Auditor", landing: "/workspace" });
  for (const identity of ["reviewer-trans-a", "reviewer-trans-t", "ops-reviewer-001"]) {
    principal(identity, { role: "Procurement.Reviewer", landing: "/workspace" });
  }
  for (const identity of [
    "disclosure-officer", "ops-admin-001", "ops-admin-002", "ops-unauthorised-001",
    "ops001-pause-administrator", "ops001-procurement-reviewer", "ops002-unauthorised-resolver",
    "ops-gateway-001", "ops-supplier-ops001-work-resume", "ops-supplier-ops001-work-cancel",
    "ops-supplier-ops002-paused-work", "offer-exercise-controller", "auditor-geo-001", "recovery-operator-002",
    "recovery-exercise-controller", "business-owner-002", "recovery-observer-002",
    "campaign-operator", "campaign-evidence-collector",
    "review-evidence-officer", "review-release-approver", "review-evidence-auditor",
  ]) principal(identity);
  for (const identity of PLATFORM_ADMINS) principal(identity, { role: "Platform.Administrator", landing: "/admin/accounts" });
  principal("reviewer-cedar", { rawMockToken: false, role: "Procurement.Reviewer", landing: "/access" });
  principal("supplier-amber-pine", { rawMockToken: false, role: "Supplier.Representative", landing: "/workspace/supplier" });

  const grant = db.prepare("INSERT OR IGNORE INTO workspace_case_permissions VALUES (?, ?, ?, 'active')");
  grant.run("staff-case-002", "CASE-002-SYNTHETIC", "view");
  for (const [identity, reference] of [
    ["auditor-case-001", "CASE-001-SYNTHETIC"], ["auditor-case-002", "CASE-002-SYNTHETIC"],
    ["auditor-limit-001", "SYN-LIMIT-001"], ["auditor-limit-002", "SYN-LIMIT-002"],
    ["auditor-award-001", "SYN-REVIEW-001"], ["auditor-esc-001", "SYN-ESC-001"],
    ["auditor-esc-002", "SYN-ESC-002"],
  ]) grant.run(identity, reference, "audit");
  for (const [identity, notice, limits] of [
    ["supplier-case-001", "CASE-001-SYNTHETIC", "SYN-LIMIT-001"],
    ["supplier-case-002", "CASE-002-SYNTHETIC", "SYN-LIMIT-002"],
  ]) {
    grant.run(identity, notice, "notice");
    grant.run(identity, limits, "limits");
  }
  const entrypoint = db.prepare("INSERT OR IGNORE INTO workspace_entrypoints (role, identity, display_name) VALUES (?, ?, ?)");
  entrypoint.run("officer", "officer-case-001", null);
  entrypoint.run("supplier", "supplier-amber-pine", "Amber Pine");
  const prefix = db.prepare("INSERT OR IGNORE INTO requirement_version_prefixes VALUES (?, ?)");
  prefix.run("CASE-001-SYNTHETIC", "CASE-001");
  prefix.run("CASE-002-SYNTHETIC", "CASE-002");
  const campaign = db.prepare("INSERT OR IGNORE INTO tender_workspace_assignments VALUES (?, ?, 'active')");
  campaign.run("campaign-operator", "manage");
  campaign.run("campaign-evidence-collector", "export");
}

export function seedGatewayAuditAssignments(db: DatabaseSync): void {
  const grant = db.prepare("INSERT OR IGNORE INTO gateway_audit_assignments VALUES (?, ?, ?, 'active')");
  grant.run("gateway-log-auditor", "*", "message-log");
  grant.run("gateway-route-auditor", "*", "client-routes");
}
