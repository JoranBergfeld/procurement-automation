import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import { cell, wantsHtml } from "./audit-view.ts";
import { BASE_STYLE } from "./style.ts";

const esc = (value: unknown) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function title(pathname: string): string {
  const parts = pathname.split("/").filter(Boolean).filter((part) => !/^[0-9a-f-]{36}$/.test(part));
  const words = parts.map((part) => /^[A-Z0-9-]+$/.test(part) ? part : part.replace(/-/g, " "));
  const text = words.join(" · ") || "Workspace";
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function jsonPage(url: URL, status: number, data: unknown): string {
  const heading = status >= 400 ? "Not available" : title(url.pathname);
  const json = new URL(url.toString());
  json.searchParams.set("format", "json");
  const body = data && typeof data === "object" && !Array.isArray(data)
    ? Object.entries(data as Record<string, unknown>).map(([key, value]) =>
      `<h2>${esc(key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()))}</h2>${cell(value, 1)}`).join("")
    : cell(data, 1);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">${BASE_STYLE}<title>${esc(heading)}</title></head>
  <body><header><strong>Synthetic procurement workspace</strong> — synthetic data only; not a real procurement<a href="/" style="float:right;font-weight:600">Home</a></header>
  <main><p><a href="/">← Home</a> · <a href="${esc(json.pathname + json.search)}">Download (JSON)</a></p>
  <h1>${esc(heading)}</h1>${body}</main></body></html>`;
}

// Browsers navigating to a JSON endpoint get a readable page; API clients and ?format=json keep the JSON contract.
export function renderJsonForBrowsers(req: IncomingMessage, res: ServerResponse, url: URL): void {
  if (req.method !== "GET" || !wantsHtml(req.headers.accept, url)) return;
  const writeHead = res.writeHead.bind(res) as (status: number, headers?: OutgoingHttpHeaders) => ServerResponse;
  const end = res.end.bind(res) as (chunk?: unknown) => ServerResponse;
  let pending: { status: number; headers?: OutgoingHttpHeaders } | undefined;
  res.writeHead = ((status: number, reasonOrHeaders?: unknown, headers?: unknown) => {
    pending = { status, headers: (typeof reasonOrHeaders === "string" ? headers : reasonOrHeaders) as OutgoingHttpHeaders | undefined };
    return res;
  }) as typeof res.writeHead;
  res.end = ((chunk?: unknown) => {
    const status = pending?.status ?? res.statusCode;
    const headers = { ...(pending?.headers ?? {}) } as OutgoingHttpHeaders;
    const type = String(headers["content-type"] ?? res.getHeader("content-type") ?? "");
    const download = headers["content-disposition"] ?? res.getHeader("content-disposition");
    if (type.includes("application/json") && !download && chunk !== undefined && typeof chunk !== "function") {
      try {
        const data = JSON.parse(Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk));
        const html = Buffer.from(jsonPage(url, status, data));
        for (const key of Object.keys(headers)) if (key.toLowerCase() === "content-length") delete headers[key];
        res.removeHeader("content-length");
        writeHead(status, { ...headers, "content-type": "text/html; charset=utf-8", "content-length": html.length });
        return end(html);
      } catch { /* not JSON after all; pass through */ }
    }
    if (pending) writeHead(pending.status, pending.headers);
    return end(chunk);
  }) as typeof res.end;
}
