import type { DatabaseSync } from "node:sqlite";
import { ENTRA_ROLES, type EntraRole } from "../identity/config.ts";

export type WorkspacePrincipal = {
  create: boolean; edit: boolean; approve: boolean; view: boolean; viewAll: boolean;
  rawMockToken: boolean; role: EntraRole | undefined; landing: string | undefined;
};

export function initWorkspacePrincipals(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workspace_mock_principals (
      identity TEXT PRIMARY KEY, can_create INTEGER NOT NULL, can_edit INTEGER NOT NULL,
      can_approve INTEGER NOT NULL, can_view INTEGER NOT NULL, view_all INTEGER NOT NULL,
      raw_mock_token INTEGER NOT NULL, entra_role TEXT, landing TEXT,
      status TEXT NOT NULL CHECK (status IN ('active', 'revoked'))
    );
    CREATE TABLE IF NOT EXISTS workspace_case_permissions (
      identity TEXT NOT NULL, case_reference TEXT NOT NULL, permission TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
      PRIMARY KEY (identity, case_reference, permission)
    );
    CREATE TABLE IF NOT EXISTS workspace_entrypoints (
      role TEXT PRIMARY KEY, identity TEXT NOT NULL, display_name TEXT
    );
  `);
  const entrypointColumns = db.prepare("PRAGMA table_info(workspace_entrypoints)").all();
  if (!entrypointColumns.some((column) => column.name === "display_name")) {
    db.exec("ALTER TABLE workspace_entrypoints ADD COLUMN display_name TEXT");
  }
}

export function workspacePrincipal(db: DatabaseSync, identity: string): WorkspacePrincipal | undefined {
  const row = db.prepare("SELECT * FROM workspace_mock_principals WHERE identity = ? AND status = 'active'").get(identity);
  if (!row) return undefined;
  return {
    create: !!row.can_create, edit: !!row.can_edit, approve: !!row.can_approve, view: !!row.can_view,
    viewAll: !!row.view_all, rawMockToken: !!row.raw_mock_token,
    role: ENTRA_ROLES.find((role) => role === row.entra_role),
    landing: typeof row.landing === "string" ? row.landing : undefined,
  };
}

export function workspaceCasePermission(db: DatabaseSync, identity: string, reference: string, permission: string): boolean {
  return !!db.prepare(`SELECT 1 FROM workspace_case_permissions
    WHERE identity = ? AND case_reference = ? AND permission = ? AND status = 'active'`).get(identity, reference, permission);
}

export function mayViewWorkspaceCase(db: DatabaseSync, identity: string, reference: string): boolean {
  const principal = workspacePrincipal(db, identity);
  return !!principal?.view && (principal.viewAll || workspaceCasePermission(db, identity, reference, "view") ||
    !!db.prepare("SELECT 1 FROM cases WHERE reference = ? AND creator = ?").get(reference, identity));
}
