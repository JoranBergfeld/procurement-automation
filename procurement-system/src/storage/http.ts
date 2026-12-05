import { ServerResponse, type IncomingMessage, type OutgoingHttpHeaders, type OutgoingHttpHeader } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { WorkspaceStore } from "./workspace.ts";

class BufferedResponse extends ServerResponse {
  body = Buffer.alloc(0);
  ended = false;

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

export async function serveStoredRequest(
  store: WorkspaceStore, req: IncomingMessage, res: ServerResponse,
  handle: (db: DatabaseSync, response: ServerResponse) => Promise<void>,
): Promise<void> {
  const buffered = new BufferedResponse(req);
  await store.run(async (db) => {
    await handle(db, buffered);
    if (!buffered.ended) throw new Error("Handler did not complete its response");
  });
  res.writeHead(buffered.statusCode, buffered.getHeaders());
  res.end(buffered.body);
}
