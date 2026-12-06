// A write-ahead journal of government-agent model calls, kept outside the workspace transaction. A call is journaled
// durably before its request is sent, so a process that stops before the operation commits cannot lose the call:
// reconciliation later writes it into the workspace against its case.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { InferenceClient, ModelBinding, TokenUsage } from "./inference.ts";
import type { WorkspaceStore } from "../storage/workspace.ts";
import { recoverJournaledCall } from "./runtime.ts";

export type JournaledCallStart = {
  callId: string; runId: string; caseReference: string; agentId: string; agentVersion: string; model: ModelBinding; startedAt: string;
};
export type JournaledCallOutcome = {
  outcome: "answered" | "failed"; servedModel: string | null; usage: TokenUsage | null; completedAt: string;
};
export type JournaledCall = JournaledCallStart & { instance: string; outcome: JournaledCallOutcome | null };
export type JournalEvent = "started" | "answered" | "failed" | "reconciled";

export interface InferenceCallJournal {
  /** The process that journals calls. Its own unreconciled calls cannot still be in flight once its store is idle. */
  readonly instance: string;
  /** Must be durable when it resolves; the model is not called if it rejects. */
  begin(start: JournaledCallStart): Promise<void>;
  settle(callId: string, outcome: JournaledCallOutcome): Promise<void>;
  /** Started calls not yet confirmed in the workspace, oldest first. */
  open(limit: number): Promise<JournaledCall[]>;
  reconciled(callIds: string[]): Promise<void>;
  close(): Promise<void>;
}

export const PROCESS_INSTANCE = randomUUID();
const CALL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function journalCallId(callId: string): string {
  if (!CALL_ID.test(callId)) throw new Error("Journaled call IDs must be UUIDs");
  return callId;
}

// Rebuilds one call from its journal events: the started entry and, when it was settled, its outcome entry.
export function journaledCall(started: string, outcomeEvent: string | null, outcome: string | null): JournaledCall {
  const entry = JSON.parse(started) as JournaledCallStart & { instance: string };
  const settled = outcomeEvent && outcome ? JSON.parse(outcome) as Omit<JournaledCallOutcome, "outcome"> : null;
  return { ...entry, outcome: settled ? { ...settled, outcome: outcomeEvent as "answered" | "failed" } : null };
}

/** A local SQLite journal for single-process workspaces, flushed to disk before each call is made. */
export function sqliteCallJournal(path: string, instance = PROCESS_INSTANCE): InferenceCallJournal {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS inference_call_journal (
      call_id TEXT NOT NULL, event TEXT NOT NULL CHECK (event IN ('started', 'answered', 'failed', 'reconciled')),
      entry_json TEXT NOT NULL, recorded_at TEXT NOT NULL, PRIMARY KEY (call_id, event)
    );`);
  const write = (callId: string, event: JournalEvent, entry: unknown) => db.prepare(
    "INSERT OR IGNORE INTO inference_call_journal (call_id, event, entry_json, recorded_at) VALUES (?, ?, ?, ?)",
  ).run(journalCallId(callId), event, JSON.stringify(entry), new Date().toISOString());
  return {
    instance,
    async begin(start) { write(start.callId, "started", { ...start, instance }); },
    async settle(callId, { outcome, ...rest }) { write(callId, outcome, rest); },
    async open(limit) {
      return db.prepare(`SELECT s.entry_json AS started, o.event AS outcome_event, o.entry_json AS outcome
        FROM inference_call_journal s
        LEFT JOIN inference_call_journal o ON o.call_id = s.call_id AND o.event IN ('answered', 'failed')
        WHERE s.event = 'started' AND NOT EXISTS (SELECT 1 FROM inference_call_journal r WHERE r.call_id = s.call_id AND r.event = 'reconciled')
        ORDER BY s.recorded_at, s.call_id LIMIT ?`).all(limit)
        .map((row) => journaledCall(row.started as string, row.outcome_event as string | null, row.outcome as string | null));
    },
    async reconciled(callIds) { for (const callId of callIds) write(callId, "reconciled", {}); },
    async close() { db.close(); },
  };
}

/** Gives every agent run that uses this client a durable journal for its model calls. */
export function journaledInference(client: InferenceClient, journal: InferenceCallJournal): InferenceClient {
  return { binding: client.binding, callJournal: journal, complete: (request) => client.complete(request) };
}

export const RECONCILE_BATCH = 500;
// Longer than an agent run's own execution bound, so another replica's in-flight call is not taken as interrupted.
export const RECONCILE_STALE_AFTER_MS = 15 * 60 * 1000;

/**
 * Writes journaled calls that no committed operation recorded into the workspace, marked as recovered after a process
 * interruption, then marks them reconciled. A call this process started is reconciled as soon as the store is idle,
 * because the store serialises operations; another process's call waits until it is older than `staleAfterMs`.
 */
export async function reconcileInferenceCallJournal(
  store: WorkspaceStore, journal: InferenceCallJournal, options: { staleAfterMs?: number; now?: () => number; limit?: number } = {},
): Promise<{ recovered: number; confirmed: number; deferred: number }> {
  const staleAfterMs = options.staleAfterMs ?? RECONCILE_STALE_AFTER_MS;
  const now = options.now ?? Date.now;
  const outcome = await store.run(async (db) => {
    const done: string[] = [];
    let recovered = 0, deferred = 0;
    for (const call of await journal.open(options.limit ?? RECONCILE_BATCH)) {
      const current = now();
      if (call.instance !== journal.instance && current - Date.parse(call.startedAt) < staleAfterMs) { deferred++; continue; }
      if (recoverJournaledCall(db, call)) recovered++;
      done.push(call.callId);
    }
    return { done, recovered, deferred };
  });
  if (outcome.done.length) await journal.reconciled(outcome.done);
  return { recovered: outcome.recovered, confirmed: outcome.done.length - outcome.recovered, deferred: outcome.deferred };
}
