import { ServerResponse, type IncomingMessage, type OutgoingHttpHeaders, type OutgoingHttpHeader } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { CheckpointCommit, SecondaryConfirmation, WorkspaceStore } from "./workspace.ts";

type Continuation = (db: DatabaseSync, confirmation: SecondaryConfirmation, response: ServerResponse) => void | Promise<void>;

class BufferedResponse extends ServerResponse {
  body = Buffer.alloc(0);
  ended = false;
  deferred?: { timeoutMs: number; resolve: Continuation };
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
export function deferUntilSecondaryConfirmation(res: ServerResponse, timeoutMs: number, resolve: Continuation): boolean {
  if (!(res instanceof BufferedResponse)) return false;
  res.deferred = { timeoutMs, resolve };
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
): Promise<void> {
  const commit = <T>(operation: (db: DatabaseSync) => Promise<T>) => store.commit
    ? store.commit(operation)
    : store.run(operation).then((output) => ({ output, commit: undefined as CheckpointCommit | undefined }));
  let buffered = new BufferedResponse(req);
  let committed = (await commit(async (db) => {
    await handle(db, buffered);
    if (!buffered.ended && !buffered.deferred) throw new Error("Handler did not complete its response");
  })).commit;
  if (buffered.deferred) {
    const { timeoutMs, resolve } = buffered.deferred;
    const confirmation = await confirm(store, committed, timeoutMs);
    for (let attempt = 1; ; attempt++) {
      // The action is already committed; only its outcome is being recorded, so a stale-writer conflict is retried.
      const response = new BufferedResponse(req);
      try {
        committed = (await commit(async (db) => {
          await resolve(db, confirmation, response);
          if (!response.ended) throw new Error("Handler did not complete its response");
        })).commit;
        buffered = response;
        break;
      } catch (error) {
        if (attempt >= RESOLUTION_ATTEMPTS || !/Checkpoint conflict/.test(String((error as Error)?.message))) throw error;
      }
    }
  }
  if (buffered.gate) {
    const confirmation = await confirm(store, committed, buffered.gate.timeoutMs);
    if (!confirmation.confirmed) {
      res.writeHead(503, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(buffered.gate.withheld));
      return;
    }
  }
  res.writeHead(buffered.statusCode, buffered.getHeaders());
  res.end(buffered.body);
}
