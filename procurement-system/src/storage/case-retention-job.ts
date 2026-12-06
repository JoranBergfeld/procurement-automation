import { pathToFileURL } from "node:url";
import { resolveRuntimeMode } from "../officer-workspace/runtime-guard.ts";
import type { CaseLedgerBackend } from "./case-ledger.ts";

export function assertCaseLedgerSyntheticOnly(env: NodeJS.ProcessEnv) {
  resolveRuntimeMode(env);
  if (env.NODE_ENV === "production") throw new Error("Refusing production: case-ledger retention is synthetic-only");
}

export async function runCaseRetention(
  backend: Pick<CaseLedgerBackend, "retain">, env: NodeJS.ProcessEnv, now = new Date().toISOString(),
) {
  assertCaseLedgerSyntheticOnly(env);
  const deleted = await backend.retain(now);
  return {
    source: "case-ledger-retention", synthetic_only: true, observed_at: now, keys_deleted: deleted,
    cache_policy: "memory-only-discard-after-operation",
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assertCaseLedgerSyntheticOnly(process.env);
  const { connectSql } = await import("./azure-sql.ts");
  const { sqlCaseLedgerBackend } = await import("./azure-sql-case-ledger.ts");
  const pool = await connectSql(process.env);
  try {
    console.log(JSON.stringify(await runCaseRetention(sqlCaseLedgerBackend(pool), process.env)));
  } finally { await pool.close(); }
}
