import { ServerResponse, type IncomingMessage, type OutgoingHttpHeaders, type OutgoingHttpHeader } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { CheckpointCommit, SecondaryConfirmation, WorkspaceStore } from "./workspace.ts";

type Continuation = (db: DatabaseSync, confirmation: SecondaryConfirmation, response: ServerResponse) => void | Promise<void>;

/**
 * A synthetic exercise schedule for one deferred request. It can only postpone the start of the real secondary
 * confirmation, and so delay or fail the request; it can never confirm anything. `during` runs at its offset while
 * the confirmation is held.
 */
export type ConfirmationHold = { holdMs: number; during?: { afterMs: number; run: (db: DatabaseSync) => void | Promise<void> }[] };

class BufferedResponse extends ServerResponse {
  body = Buffer.alloc(0);
  ended = false;
  deferred?: { timeoutMs: number; resolve: Continuation; hold?: ConfirmationHold };
  gate?: { timeoutMs: number; withheld: unknown };

  override writeHead(status: number, reasonOrHeaders?: string | OutgoingHttpHeaders | OutgoingHttpHeader[], headers?: OutgoingHttpHeaders | OutgoingHttpHeader[]): this {
    const values = typeof reasonOrHeaders === "string" ? headers : reasonOrHeaders;
    if (Array.isArray(values)) throw new Error("Raw response headers are unsupported");
    for (const [name, value] of Object.entries(values ?? {})) {
      if (value !== undefined) this.setHeader(name, value);
    }
    return typeof reasonOrHeaders === "string" ? super.writeHead(status, reasonOrHeaders) : super.writeHead(status);
  }

  override write(): boolean {
    throw new Error("Streaming is unsupported by checkpoint storage");
  }

  override end(chunk?: unknown, encodingOrCallback?: BufferEncoding | (() => void), callback?: () => void): this {
    if (this.ended) throw new Error("Response already ended");
    if (typeof chunk === "string") this.body = Buffer.from(chunk, typeof encodingOrCallback === "string" ? encodingOrCallback : "utf8");
    else if (chunk instanceof Uint8Array) this.body = Buffer.from(chunk);
    else if (chunk !== undefined && typeof chunk !== "function") throw new Error("Unsupported response body");
    this.ended = true;
    if (typeof chunk === "function") chunk();
    if (typeof encodingOrCallback === "function") encodingOrCallback();
    callback?.();
    return this;
  }
}

/**
 * Leaves the response open until the geo-secondary has been asked to confirm this request's commit. The
 * continuation then decides the outcome in a second commit. Returns false when this response is not served
 * through the durable boundary, so the caller must fail closed.
 */
export function deferUntilSecondaryConfirmation(res: ServerResponse, timeoutMs: number, resolve: Continuation, hold?: ConfirmationHold): boolean {
  if (!(res instanceof BufferedResponse)) return false;
  res.deferred = { timeoutMs, resolve, ...(hold && hold.holdMs > 0 ? { hold } : {}) };
  return true;
}

/**
 * Releases this response only once the geo-secondary holds the commit it was computed from; otherwise the
 * caller receives `withheld` with 503. Returns false when the response is not served through the durable boundary.
 */
export function releaseAfterSecondaryConfirmation(res: ServerResponse, timeoutMs: number, withheld: unknown): boolean {
  if (!(res instanceof BufferedResponse)) return false;
  res.gate = { timeoutMs, withheld };
  return true;
}

const RESOLUTION_ATTEMPTS = 3;

/**
 * Requests to a health-probe read send this header (value `read-only`). The header alone selects nothing: the server
 * honours it only for the exact synthetic health-flow reads (see `healthProbeRead` in the officer workspace).
 */
export const READ_ONLY_PROBE_HEADER = "x-health-probe";

/**
 * Serves a health-probe read without a checkpoint commit. It fails closed: a handler that writes (including any audit
 * record) throws on the read-only database, and answers that need recording, deferral or a confirmation gate are
 * refused, so the probe reports a failure rather than dropping a required write. A checkpoint committed during the
 * read refuses the answer, as a commit's compare-and-swap would.
 */
export async function serveReadOnlyRequest(
  store: WorkspaceStore, req: IncomingMessage, res: ServerResponse,
  handle: (db: DatabaseSync, response: ServerResponse) => Promise<void>,
  recordAnswer?: AnswerRecorder,
): Promise<void> {
  if (!store.read) return serveStoredRequest(store, req, res, handle, recordAnswer);
  if (recordAnswer) throw new Error("A recorded exchange cannot be served read-only");
  for (let attempt = 1; ; attempt++) {
    const buffered = new BufferedResponse(req);
    try {
      await store.read(async (db) => {
        await handle(db, buffered);
        if (buffered.deferred || buffered.gate) throw new Error("A deferred or gated answer cannot be served read-only");
        if (!buffered.ended) throw new Error("Handler did not complete its response");
      });
    } catch (error) {
      if (attempt < RESOLUTION_ATTEMPTS && /Checkpoint conflict/.test(String((error as Error)?.message))) continue;
      throw error;
    }
    res.writeHead(buffered.statusCode, buffered.getHeaders());
    res.end(buffered.body);
    return;
  }
}

/** Records the answer a request is about to be sent, in the last commit made before it is sent. */
export type AnswerRecorder = (db: DatabaseSync, answer: { status: number; body: Buffer }) => void;

export type BufferedAnswer = { status: number; headers: OutgoingHttpHeaders; body: Buffer };
export type AnswerFinalizer = (db: DatabaseSync, answer: BufferedAnswer) => BufferedAnswer;

async function confirm(store: WorkspaceStore, commit: CheckpointCommit | undefined, timeoutMs: number): Promise<SecondaryConfirmation> {
  const started = Date.now();
  const unconfirmed = (failure: string): SecondaryConfirmation => ({
    confirmed: false, method: "none", checkpoint_version: commit?.version ?? null, checkpoint_sha256: commit?.sha256 ?? null,
    primary_committed_at: commit?.committedAt ?? null, primary_server: null, secondary_server: null, secondary_version: null,
    secondary_observed_at: null, confirmed_at: null, elapsed_ms: Date.now() - started, timeout_ms: timeoutMs, failure,
  });
  if (!commit || !store.confirmOnSecondary) return unconfirmed("geo-secondary-confirmation-unavailable");
  try {
    return await store.confirmOnSecondary(commit, timeoutMs);
  } catch (error) {
    console.error(error);
    return unconfirmed("geo-secondary-confirmation-error");
  }
}

export async function serveStoredRequest(
  store: WorkspaceStore, req: IncomingMessage, res: ServerResponse,
  handle: (db: DatabaseSync, response: ServerResponse) => Promise<void>,
  recordAnswer?: AnswerRecorder,
  finalizeAnswer?: AnswerFinalizer,
  beforeSend?: (answer: BufferedAnswer) => Promise<void>,
): Promise<void> {
  const commit = <T>(operation: (db: DatabaseSync) => Promise<T>) => store.commit
    ? store.commit(operation)
    : store.run(operation).then((output) => ({ output, commit: undefined as CheckpointCommit | undefined }));
  let buffered = new BufferedResponse(req);
  let committed = (await commit(async (db) => {
    await handle(db, buffered);
    if (!buffered.ended && !buffered.deferred) throw new Error("Handler did not complete its response");
    // A deferred request has no answer yet, and a gated one may still be withheld; neither is recorded here.
    if (!buffered.deferred && !buffered.gate) recordAnswer?.(db, { status: buffered.statusCode, body: buffered.body });
  })).commit;
  if (buffered.deferred) {
    const { timeoutMs, resolve, hold } = buffered.deferred;
    let confirmation: SecondaryConfirmation;
    if (!hold) {
      confirmation = await confirm(store, committed, timeoutMs);
    } else {
      // The fence itself stays real; only its start is postponed. Held past the timeout the action has already
      // failed, and what the secondary holds afterwards is recorded as a late confirmation.
      const started = Date.now();
      const until = (offset: number) => new Promise((done) => setTimeout(done, Math.max(offset - (Date.now() - started), 0)));
      const held = Math.min(hold.holdMs, timeoutMs);
      for (const point of [...(hold.during ?? [])].sort((a, b) => a.afterMs - b.afterMs).filter((p) => p.afterMs < held)) {
        await until(point.afterMs);
        try { await commit(async (db) => { await point.run(db); }); } catch (error) { console.error(error); }
      }
      await until(held);
      if (hold.holdMs < timeoutMs) {
        const observed = await confirm(store, committed, timeoutMs - hold.holdMs);
        confirmation = { ...observed, elapsed_ms: Date.now() - started, timeout_ms: timeoutMs, held_ms: hold.holdMs };
      } else {
        const late = await confirm(store, committed, timeoutMs);
        confirmation = {
          ...late, confirmed: false, confirmed_at: null, elapsed_ms: timeoutMs, timeout_ms: timeoutMs, held_ms: hold.holdMs,
          failure: "confirmation-not-started-within-timeout-under-exercise-schedule", late_confirmation: late,
        };
      }
    }
    for (let attempt = 1; ; attempt++) {
      // The action is already committed; only its outcome is being recorded, so a stale-writer conflict is retried.
      const response = new BufferedResponse(req);
      try {
        committed = (await commit(async (db) => {
          await resolve(db, confirmation, response);
          if (!response.ended) throw new Error("Handler did not complete its response");
          if (!response.gate) recordAnswer?.(db, { status: response.statusCode, body: response.body });
        })).commit;
        buffered = response;
        break;
      } catch (error) {
        if (attempt >= RESOLUTION_ATTEMPTS || !/Checkpoint conflict/.test(String((error as Error)?.message))) throw error;
      }
    }
  }
  let answer: BufferedAnswer = { status: buffered.statusCode, headers: buffered.getHeaders(), body: buffered.body };
  if (buffered.gate) {
    const confirmation = await confirm(store, committed, buffered.gate.timeoutMs);
    if (!confirmation.confirmed) {
      answer = { status: 503, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
        body: Buffer.from(JSON.stringify(buffered.gate.withheld)) };
    }
    if (recordAnswer) {
      // Whether the answer is released or withheld is known only now, so it is recorded in a commit of its own
      // before it is sent. That commit is a record of the exchange, not an acknowledgement, and is not confirmed.
      for (let attempt = 1; ; attempt++) {
        try {
          await commit(async (db) => { recordAnswer(db, answer); });
          break;
        } catch (error) {
          if (attempt >= RESOLUTION_ATTEMPTS || !/Checkpoint conflict/.test(String((error as Error)?.message))) throw error;
        }
      }
    }
  }
  if (finalizeAnswer) {
    for (let attempt = 1; ; attempt++) {
      try {
        answer = (await commit(async (db) => finalizeAnswer(db, answer))).output;
        break;
      } catch (error) {
        if (attempt >= RESOLUTION_ATTEMPTS || !/Checkpoint conflict/.test(String((error as Error)?.message))) throw error;
      }
    }
  }
  if (beforeSend) await beforeSend(answer);
  res.writeHead(answer.status, answer.headers);
  res.end(answer.body);
}
