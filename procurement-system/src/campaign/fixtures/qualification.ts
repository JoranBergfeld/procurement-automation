import type { DatabaseSync } from "node:sqlite";

export function seedQualificationAssignments(db: DatabaseSync): void {
  const insert = db.prepare("INSERT OR IGNORE INTO qualification_assignments VALUES (?, ?, 'active')");
  for (const [identity, actions] of [
    ["programme-owner", ["read", "decide"]],
    ["assurance-owner", ["read", "create"]],
    ["ops-admin-001", ["read", "override"]],
  ] as const) {
    for (const action of actions) insert.run(identity, action);
  }
}
