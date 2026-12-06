import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { initializeWorkspace } from "./initialize.ts";
import {
  createMemoryLedgerRepository, openLedgerWorkspace, snapshotChange, verifyChain, type LedgerRepository,
} from "./ledger-store.ts";

export type LedgerLoadOptions = {
  replicas: number;
  operationsPerReplica: number;
  // Share of writes that update one shared case, the worst case for the optimistic append.
  hotShare: number;
  readShare: number;
  maxAttempts: number;
  // Base of the exponential, fully jittered back-off between conflicted attempts (default 10 ms).
  backoffMs?: number;
  openRepository(): Promise<LedgerRepository>;
};

const percentile = (sorted: number[], p: number) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null;
const round = (value: number | null) => value === null ? null : Math.round(value * 10) / 10;

/**
 * Concurrent replicas each run a mix of case inserts, updates of one hot case and reads through the ledger store, and
 * retry a conflicted write the way the HTTP layer does. The run then checks that a fresh replica sees every committed
 * insert and the hot case's last committed value.
 */
export async function runLedgerLoadTest(options: LedgerLoadOptions) {
  const run = `LOAD-${Date.now().toString(36)}`;
  const hot = `${run}-HOT`;
  const stores = await Promise.all(Array.from({ length: options.replicas }, async () =>
    openLedgerWorkspace(await options.openRepository(), initializeWorkspace)));
  await stores[0].run((db) => db.prepare("INSERT INTO cases VALUES (?, 'hot', 'load-test', 1, ?)").run(hot, new Date().toISOString()));
  const latencies = { write: [] as number[], read: [] as number[] };
  let conflicts = 0;
  let failed = 0;
  let inserted = 0;
  const hotValues = new Set(["hot"]);
  const started = performance.now();
  await Promise.all(stores.map(async (store, replica) => {
    for (let i = 0; i < options.operationsPerReplica; i++) {
      const roll = (i * 7919 + replica * 104729) % 1000 / 1000;
      const begin = performance.now();
      if (roll < options.readShare) {
        await store.run((db) => db.prepare("SELECT COUNT(*) AS n FROM cases WHERE reference LIKE ?").get(`${run}-%`));
        latencies.read.push(performance.now() - begin);
        continue;
      }
      const isHot = roll < options.readShare + options.hotShare;
      const value = `r${replica}-o${i}`;
      for (let attempt = 1; ; attempt++) {
        try {
          await store.run((db) => {
            if (isHot) db.prepare("UPDATE cases SET need = ? WHERE reference = ?").run(value, hot);
            else db.prepare("INSERT INTO cases VALUES (?, 'load', 'load-test', 1, ?)").run(`${run}-${value}`, new Date().toISOString());
          });
          const end = performance.now();
          latencies.write.push(end - begin);
          if (isHot) hotValues.add(value);
          if (!isHot) inserted++;
          break;
        } catch (error) {
          if (!/Checkpoint conflict/.test((error as Error).message)) throw error;
          conflicts++;
          if (attempt >= options.maxAttempts) { failed++; break; }
          await new Promise((wait) => setTimeout(wait, Math.random() * (options.backoffMs ?? 10) * 2 ** (attempt - 1)));
        }
      }
    }
  }));
  const elapsed = performance.now() - started;
  const snapshot = (store: Awaited<ReturnType<typeof openLedgerWorkspace>>) => store.run((db) => ({
    inserted: Number((db.prepare("SELECT COUNT(*) AS n FROM cases WHERE reference LIKE ? AND reference <> ?").get(`${run}-%`, hot) as { n: number }).n),
    hot: String((db.prepare("SELECT need FROM cases WHERE reference = ?").get(hot) as { need: string }).need),
  }));
  const views = await Promise.all(stores.map(snapshot));
  await Promise.all(stores.map((store) => store.close()));
  const check = await openLedgerWorkspace(await options.openRepository(), initializeWorkspace);
  let observed: { inserted: number; hot: string };
  try { observed = await snapshot(check); } finally { await check.close(); }
  const writes = [...latencies.write].sort((a, b) => a - b);
  const reads = [...latencies.read].sort((a, b) => a - b);
  const attemptedWrites = writes.length + failed;
  return {
    run, replicas: options.replicas, operations: options.replicas * options.operationsPerReplica,
    elapsed_ms: Math.round(elapsed), operations_per_second: round((writes.length + reads.length) / (elapsed / 1000)),
    writes_committed: writes.length, writes_failed_after_retries: failed, conflicts,
    conflict_rate: attemptedWrites ? round(100 * conflicts / attemptedWrites) : null,
    write_ms: { p50: round(percentile(writes, 0.5)), p95: round(percentile(writes, 0.95)), max: round(writes.at(-1) ?? null) },
    read_ms: { p50: round(percentile(reads, 0.5)), p95: round(percentile(reads, 0.95)) },
    converged: observed.inserted === inserted && hotValues.has(observed.hot) &&
      views.every((view) => view.inserted === observed.inserted && view.hot === observed.hot),
    inserted_committed: inserted, inserted_observed: observed.inserted,
  };
}

/** A memory ledger seeded with an empty workspace, shared by every replica, with a simulated round trip. */
export async function memoryLoadTarget(latencyMs: number) {
  const repository = createMemoryLedgerRepository({ latencyMs });
  const db = new DatabaseSync(":memory:");
  initializeWorkspace(db);
  await repository.append(snapshotChange(db, "load-test-genesis"));
  db.close();
  return {
    repository,
    openRepository: async (): Promise<LedgerRepository> => ({ ...repository, close: async () => {} }),
    chain: () => verifyChain(repository.changes),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const number = (name: string, fallback: number) => {
    const value = Number(process.env[name] ?? fallback);
    if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a non-negative number`);
    return value;
  };
  const shape = {
    replicas: number("LOAD_REPLICAS", 4), operationsPerReplica: number("LOAD_OPERATIONS", 100),
    hotShare: number("LOAD_HOT_SHARE", 0.1), readShare: number("LOAD_READ_SHARE", 0.5), maxAttempts: number("LOAD_MAX_ATTEMPTS", 8),
    backoffMs: number("LOAD_BACKOFF_MS", 10),
  };
  if (process.env.LOAD_TARGET === "azure-sql-ledger") {
    // Writes synthetic cases into the system of record, so it runs only where an operator has said that is acceptable.
    if (process.env.ALLOW_LEDGER_LOAD_TEST !== "true") throw new Error("Explicit ALLOW_LEDGER_LOAD_TEST is required");
    const { connectLedgerRepository } = await import("./azure-sql-ledger.ts");
    const result = await runLedgerLoadTest({ ...shape, openRepository: () => connectLedgerRepository(process.env) });
    console.log(JSON.stringify({ target: "azure-sql-ledger", ...result }));
  } else {
    const latencyMs = number("LOAD_LATENCY_MS", 5);
    const target = await memoryLoadTarget(latencyMs);
    const result = await runLedgerLoadTest({ ...shape, openRepository: target.openRepository });
    console.log(JSON.stringify({ target: "memory", requested_round_trip_ms: latencyMs, ...result, chain: target.chain(), ...target.repository.stats() }));
  }
}
