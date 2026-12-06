import { createPrivateKey, createPublicKey, randomUUID, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type ServerOptions } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isAbsolute } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { TLSSocket } from "node:tls";
import { serveStoredRequest, type BufferedAnswer } from "../storage/http.ts";
import type { WorkspaceStore } from "../storage/workspace.ts";
import { supplierIdentity, xroadAuthorization } from "./access.ts";
import { commonFor, recordQuestion } from "./clarifications.ts";
import { messagesFor } from "./negotiation.ts";
import { completeOfferAction, recordOfferAction } from "./offers.ts";
import {
  checkFreshness, envelopeKeyId, object, sha256, SignatureError, signEnvelope, verifyEnvelope, type JsonObject,
} from "./xroad-signatures.ts";

const PROFILE = "https://github.com/JoranBergfeld/procurement-automation/blob/main/procurement-system/docs/a2a-xroad-profile.md";
const ID_PART = /^[A-Za-z0-9._-]{1,128}$/;
const AGENT = /^[a-z0-9][a-z0-9-]{0,79}$/;
const CASE = /^[A-Za-z0-9-]{1,80}$/;
const MAX_BODY_BYTES = 64 * 1024;
const RESPONSE_SUBJECT = "procurement-buyer-agent";

type ClientKey = {
  keyId: string;
  clientId: string;
  agentId: string;
  organisation: string;
  publicKey: KeyObject;
  publicPem: string;
};

export type XRoadAdapterConfig = {
  serviceId: string;
  interfaceUrl: string;
  tls: ServerOptions;
  providerFingerprint: string;
  signingKeyId: string;
  signingKey: KeyObject;
  signingPublicKey: KeyObject;
  signingPublicPem: string;
  clients: Map<string, ClientKey>;
  syntheticConfirmation: boolean;
};

type RequestContext = {
  client: ClientKey;
  nonce: string;
  caseId: string;
  action: string;
  permission: string;
};

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value) throw new Error(`Missing or invalid X-Road configuration: ${name}`);
  return value;
}

function file(value: unknown, name: string): string {
  const path = requiredString(value, name);
  if (!isAbsolute(path)) throw new Error(`X-Road configuration ${name} must be an absolute path`);
  return readFileSync(path, "utf8");
}

function identifier(value: string, lengths: number[]): boolean {
  const parts = value.split("/");
  return lengths.includes(parts.length) && parts.every((part) => ID_PART.test(part));
}

/** Configuration contains paths, never key material; it is loaded only when the adapter is explicitly enabled. */
export function loadXRoadAdapterConfig(path: string, loopback: boolean): XRoadAdapterConfig {
  if (!loopback) throw new Error("The X-Road adapter is restricted to local synthetic testing");
  if (!isAbsolute(path)) throw new Error("XROAD_ADAPTER_CONFIG must be an absolute path");
  const input: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!object(input) || !object(input.tls) || !object(input.signing) || !Array.isArray(input.clients)) {
    throw new Error("Invalid X-Road adapter configuration");
  }
  const serviceId = requiredString(input.serviceId, "serviceId");
  if (!identifier(serviceId, [5])) throw new Error("Invalid X-Road service identifier");
  const interfaceUrl = requiredString(input.interfaceUrl, "interfaceUrl");
  const url = new URL(interfaceUrl);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("The X-Road interface URL must be HTTPS without credentials, query or fragment");
  }
  const signingKeyId = requiredString(input.signing.keyId, "signing.keyId");
  if (!ID_PART.test(signingKeyId)) throw new Error("Invalid X-Road signing key identifier");
  const signingKey = createPrivateKey(file(input.signing.privateKeyFile, "signing.privateKeyFile"));
  if (signingKey.asymmetricKeyType !== "ed25519") throw new Error("The application signing key must be Ed25519");
  const signingPublicKey = createPublicKey(signingKey);
  const signingPublicPem = signingPublicKey.export({ type: "spki", format: "pem" }).toString();
  const providerFingerprint = requiredString(input.tls.providerFingerprintSha256, "tls.providerFingerprintSha256")
    .replaceAll(":", "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providerFingerprint)) throw new Error("Invalid Security Server certificate fingerprint");

  const clients = new Map<string, ClientKey>();
  for (const entry of input.clients) {
    if (!object(entry)) throw new Error("Invalid supplier signing-key configuration");
    const keyId = requiredString(entry.keyId, "clients.keyId");
    const clientId = requiredString(entry.clientId, "clients.clientId");
    const agentId = requiredString(entry.agentId, "clients.agentId");
    const organisation = requiredString(entry.organisation, "clients.organisation");
    if (!ID_PART.test(keyId) || !identifier(clientId, [3, 4]) || !AGENT.test(agentId) ||
        !AGENT.test(organisation) || clients.has(keyId)) {
      throw new Error("Invalid or duplicate supplier signing-key configuration");
    }
    const publicKey = createPublicKey(file(entry.publicKeyFile, "clients.publicKeyFile"));
    if (publicKey.asymmetricKeyType !== "ed25519") throw new Error("Supplier signing keys must be Ed25519");
    const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    clients.set(keyId, { keyId, clientId, agentId, organisation, publicKey, publicPem });
  }
  if (!clients.size) throw new Error("At least one supplier signing key is required");
  if (input.syntheticConfirmation !== undefined && typeof input.syntheticConfirmation !== "boolean") {
    throw new Error("syntheticConfirmation must be a boolean");
  }
  const syntheticConfirmation = input.syntheticConfirmation === true;
  if (syntheticConfirmation && (!loopback || process.env.WORKSPACE_STORAGE === "azure-sql-checkpoint" ||
      process.env.NODE_ENV === "production")) {
    throw new Error("Simulated confirmation is restricted to local synthetic SQLite");
  }
  return {
    serviceId, interfaceUrl, providerFingerprint, signingKeyId, signingKey, signingPublicKey, signingPublicPem,
    clients, syntheticConfirmation,
    tls: {
      key: file(input.tls.keyFile, "tls.keyFile"),
      cert: file(input.tls.certFile, "tls.certFile"),
      ca: file(input.tls.clientCaFile, "tls.clientCaFile"),
      requestCert: true,
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
    },
  };
}

export function initA2AXRoad(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS a2a_signed_messages (
      id INTEGER PRIMARY KEY, direction TEXT NOT NULL, case_id TEXT, client_id TEXT, agent_id TEXT,
      key_id TEXT, message_id TEXT, message_sha256 TEXT NOT NULL, signed_message TEXT NOT NULL,
      public_key_pem TEXT, verification TEXT NOT NULL, http_status INTEGER, recorded_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS a2a_received_ids (
      client_id TEXT NOT NULL, agent_id TEXT NOT NULL, message_id TEXT NOT NULL,
      PRIMARY KEY (client_id, agent_id, message_id)
    );
    CREATE TABLE IF NOT EXISTS a2a_tasks (
      task_id TEXT NOT NULL, client_id TEXT NOT NULL, agent_id TEXT NOT NULL,
      organisation TEXT NOT NULL, case_id TEXT NOT NULL, permission TEXT NOT NULL, task_json TEXT NOT NULL,
      PRIMARY KEY (client_id, agent_id, task_id)
    );
  `);
}

function singleHeader(req: IncomingMessage, name: string): string | undefined {
  const values: string[] = [];
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if (req.rawHeaders[i].toLowerCase() === name) values.push(req.rawHeaders[i + 1]);
  }
  return values.length === 1 && values[0].length <= 512 ? values[0] : undefined;
}

function fromProvider(req: IncomingMessage, fingerprint: string): boolean {
  if (!(req.socket instanceof TLSSocket) || !req.socket.authorized) return false;
  const certificate = req.socket.getPeerCertificate();
  return typeof certificate.fingerprint256 === "string" &&
    certificate.fingerprint256.replaceAll(":", "").toLowerCase() === fingerprint;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += bytes.length;
    if (length > MAX_BODY_BYTES) throw new SignatureError("request-too-large");
    chunks.push(bytes);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } catch (error) {
    if (error instanceof TypeError) throw new SignatureError("malformed-envelope");
    throw error;
  }
}

function recordMessage(db: DatabaseSync, data: {
  direction: "in" | "out"; caseId?: string; clientId?: string; agentId?: string; keyId?: string;
  messageId?: string; compact: string; publicPem?: string; verification: string; status?: number;
}): void {
  db.prepare(`INSERT INTO a2a_signed_messages
    (direction, case_id, client_id, agent_id, key_id, message_id, message_sha256, signed_message,
     public_key_pem, verification, http_status, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(data.direction, data.caseId ?? null, data.clientId ?? null, data.agentId ?? null, data.keyId ?? null,
      data.messageId ?? null, sha256(data.compact), data.compact, data.publicPem ?? null, data.verification,
      data.status ?? null, new Date().toISOString());
}

function json(res: ServerResponse, status: number, body: JsonObject): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function rpcError(res: ServerResponse, status: number, id: string | null, code: number, message: string): void {
  json(res, status, { jsonrpc: "2.0", id, error: { code, message } });
}

function agentCard(config: XRoadAdapterConfig): JsonObject {
  return {
    name: "Procurement buyer agent",
    description: "Synthetic clarification, offer and negotiation exchange through a signed X-Road adaptation.",
    version: "1.0.0",
    supportedInterfaces: [{ url: config.interfaceUrl, protocolBinding: PROFILE, protocolVersion: "1.0" }],
    capabilities: { streaming: false, pushNotifications: false, extendedAgentCard: true,
      extensions: [{ uri: PROFILE, description: "Signed synchronous X-Road profile", required: true }] },
    defaultInputModes: ["application/json"],
    defaultOutputModes: ["application/json"],
    skills: [
      { id: "clarification", name: "Clarifications", description: "Ask and read reviewed clarifications", tags: ["procurement"] },
      { id: "offer", name: "Offers", description: "Submit an authorised offer version", tags: ["procurement"] },
      { id: "negotiation", name: "Negotiation", description: "Read approved positions and revise offers", tags: ["procurement"] },
    ],
  };
}

function task(context: RequestContext, result: JsonObject, status: number): JsonObject {
  const accepted = result.accepted !== false && result.status !== "blocked" && status < 400;
  return {
    id: context.nonce,
    contextId: `${context.caseId}:${context.client.organisation}`,
    status: { state: accepted ? "TASK_STATE_COMPLETED" : "TASK_STATE_REJECTED", timestamp: new Date().toISOString() },
    artifacts: [{ artifactId: randomUUID(), parts: [{ data: result, mediaType: "application/json" }] }],
  };
}

function saveTask(db: DatabaseSync, context: RequestContext, value: JsonObject): void {
  db.prepare(`INSERT OR IGNORE INTO a2a_tasks
    (task_id, client_id, agent_id, organisation, case_id, permission, task_json) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(context.nonce, context.client.clientId, context.client.agentId, context.client.organisation,
      context.caseId, context.permission, JSON.stringify(value));
}

function canAccessCase(db: DatabaseSync, client: ClientKey, caseId: string, permission: string): boolean {
  const person = supplierIdentity(db, client.agentId);
  return person?.organisation === client.organisation &&
    xroadAuthorization(db, client.agentId, caseId, client.organisation, permission) &&
    !!db.prepare("SELECT 1 FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
      .get(caseId, client.organisation);
}

function requestCase(db: DatabaseSync, rpc: JsonObject, client?: ClientKey): string | undefined {
  if (client && rpc.method === "GetTask" && object(rpc.params) && typeof rpc.params.id === "string") {
    const row = db.prepare(`SELECT case_id, permission FROM a2a_tasks
      WHERE task_id = ? AND client_id = ? AND agent_id = ? AND organisation = ?`)
      .get(rpc.params.id, client.clientId, client.agentId, client.organisation);
    if (row && canAccessCase(db, client, String(row.case_id), String(row.permission))) return String(row.case_id);
  }
  if (!object(rpc.params) || !object(rpc.params.message) || !Array.isArray(rpc.params.message.parts)) return undefined;
  const part = rpc.params.message.parts[0];
  return object(part) && object(part.data) && typeof part.data.caseId === "string" && CASE.test(part.data.caseId)
    ? part.data.caseId : undefined;
}

function sendTask(db: DatabaseSync, res: ServerResponse, context: RequestContext, status: number, result: JsonObject): void {
  const value = task(context, result, status);
  saveTask(db, context, value);
  json(res, status, { jsonrpc: "2.0", id: context.nonce, result: { task: value } });
}

function emptyArguments(value: JsonObject): boolean {
  return Object.keys(value).length === 0;
}

function offerValues(input: JsonObject): URLSearchParams | undefined {
  const { actionId, offerVersion, amountEur, evidenceIds, confidentialContent } = input;
  if (Object.keys(input).some((key) => !["actionId", "offerVersion", "amountEur", "evidenceIds", "confidentialContent"].includes(key))) return;
  if (typeof actionId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9-]{2,100}$/.test(actionId) ||
      typeof offerVersion !== "string" || !/^[A-Za-z0-9-]{1,100}$/.test(offerVersion) ||
      !Number.isSafeInteger(amountEur) || (amountEur as number) <= 0 ||
      typeof confidentialContent !== "string" || !confidentialContent || confidentialContent.length > 10_000 ||
      !Array.isArray(evidenceIds) || !evidenceIds.length || evidenceIds.length > 100 ||
      evidenceIds.some((id) => typeof id !== "string" || !/^[A-Za-z0-9-]{1,100}$/.test(id)) ||
      new Set(evidenceIds).size !== evidenceIds.length) return;
  return new URLSearchParams({
    action_id: actionId, offer_version: offerVersion, signed_version: offerVersion, amount_eur: String(amountEur),
    evidence_ids: evidenceIds.join(","), confidential_content: confidentialContent,
  });
}

function handleRpc(
  db: DatabaseSync, res: ServerResponse, config: XRoadAdapterConfig, client: ClientKey, nonce: string, rpc: JsonObject,
): RequestContext | undefined {
  const id = typeof rpc.id === "string" ? rpc.id : null;
  if (rpc.jsonrpc !== "2.0" || id !== nonce || typeof rpc.method !== "string" || !object(rpc.params) ||
      Object.keys(rpc).some((key) => !["jsonrpc", "id", "method", "params"].includes(key))) {
    rpcError(res, 400, id, -32600, "Invalid request");
    return;
  }
  if (rpc.method === "GetExtendedAgentCard") {
    if (!emptyArguments(rpc.params)) rpcError(res, 400, id, -32602, "Invalid parameters");
    else json(res, 200, { jsonrpc: "2.0", id, result: agentCard(config) });
    return;
  }
  if (rpc.method === "GetTask") {
    if (typeof rpc.params.id !== "string" || Object.keys(rpc.params).some((key) => key !== "id")) {
      rpcError(res, 400, id, -32602, "Invalid parameters");
      return;
    }
    const row = db.prepare(`SELECT * FROM a2a_tasks WHERE task_id = ? AND client_id = ? AND agent_id = ?
      AND organisation = ?`).get(rpc.params.id, client.clientId, client.agentId, client.organisation);
    if (!row || !canAccessCase(db, client, String(row.case_id), String(row.permission))) {
      rpcError(res, 404, id, -32001, "Task not found");
      return;
    }
    json(res, 200, { jsonrpc: "2.0", id, result: JSON.parse(String(row.task_json)) });
    return { client, nonce, caseId: String(row.case_id), action: "task.get", permission: String(row.permission) };
  }
  if (rpc.method !== "SendMessage") {
    rpcError(res, 400, id, -32601, "Method not supported by this profile");
    return;
  }
  const message = rpc.params.message;
  if (!object(message) || message.role !== "ROLE_USER" || message.messageId !== nonce ||
      !Array.isArray(message.parts) || message.parts.length !== 1 || !object(message.parts[0]) ||
      !object(message.parts[0].data) || message.parts[0].mediaType !== "application/json" ||
      Object.keys(message.parts[0]).some((key) => !["data", "mediaType"].includes(key)) ||
      Object.keys(message).some((key) => !["messageId", "role", "parts"].includes(key)) ||
      Object.keys(rpc.params).some((key) => key !== "message")) {
    rpcError(res, 400, id, -32602, "Invalid message");
    return;
  }
  const data = message.parts[0].data;
  if (typeof data.operation !== "string" || typeof data.caseId !== "string" || !CASE.test(data.caseId) ||
      !object(data.arguments) || Object.keys(data).some((key) => !["operation", "caseId", "arguments"].includes(key))) {
    rpcError(res, 400, id, -32602, "Invalid message data");
    return;
  }
  const permission = data.operation === "offer.submit" ? "submit-offer" : "view-case";
  const context: RequestContext = { client, nonce, caseId: data.caseId, action: data.operation, permission };
  if (!canAccessCase(db, client, data.caseId, permission)) {
    rpcError(res, 403, id, -32003, "Not authorised");
    return context;
  }
  const args = data.arguments;
  if (data.operation === "clarification.ask") {
    if (typeof args.text !== "string" || !args.text.trim() || args.text.trim().length > 2000 ||
        Object.keys(args).some((key) => key !== "text")) {
      rpcError(res, 400, id, -32602, "Invalid clarification");
      return context;
    }
    const result = recordQuestion(db, data.caseId, client.organisation, client.agentId, args.text.trim());
    sendTask(db, res, context, result.status, result.body);
  } else if (data.operation === "clarification.list" && emptyArguments(args)) {
    sendTask(db, res, context, 200, { clarifications: commonFor(db, data.caseId, client.organisation) });
  } else if (data.operation === "negotiation.list" && emptyArguments(args)) {
    sendTask(db, res, context, 200, { messages: messagesFor(db, data.caseId, client.organisation) });
  } else if (data.operation === "offer.submit") {
    const values = offerValues(args);
    if (!values) {
      rpcError(res, 400, id, -32602, "Invalid offer");
      return context;
    }
    const outcome = recordOfferAction(db, data.caseId, client.organisation, client.agentId, values,
      config.syntheticConfirmation ? "positive" : "", "jws-ed25519");
    completeOfferAction(db, res, outcome, (response, result) => {
      json(response, result.status, { jsonrpc: "2.0", id, result: { task: task(context, result.body, result.status) } });
    });
  } else {
    rpcError(res, 400, id, -32602, "Unsupported operation or arguments");
  }
  return context;
}

function signedAnswer(
  db: DatabaseSync, answer: BufferedAnswer, config: XRoadAdapterConfig, clientId: string, request: string,
  context: RequestContext | undefined,
): BufferedAnswer {
  let rpc: unknown = JSON.parse(answer.body.toString("utf8"));
  if (context?.action === "offer.submit" && answer.status === 503 && object(rpc) && rpc.status === "acknowledgement-withheld") {
    rpc = { jsonrpc: "2.0", id: context.nonce, result: { task: {
      ...task(context, rpc, 503),
      status: { state: "TASK_STATE_INPUT_REQUIRED", timestamp: new Date().toISOString() },
    } } };
  }
  if (context?.action === "offer.submit" && object(rpc) && object(rpc.result) && object(rpc.result.task)) {
    saveTask(db, context, rpc.result.task);
  }
  const now = Math.floor(Date.now() / 1000);
  const messageId = randomUUID();
  const claims: JsonObject = {
    iss: config.serviceId, sub: RESPONSE_SUBJECT, aud: clientId, jti: messageId,
    iat: now, exp: now + 300, a2aVersion: "1.0", requestSha256: sha256(request), httpStatus: answer.status, rpc,
  };
  const compact = signEnvelope(claims, config.signingKeyId, config.signingKey);
  verifyEnvelope(compact, config.signingPublicKey);
  recordMessage(db, { direction: "out", caseId: context?.caseId, clientId, agentId: RESPONSE_SUBJECT,
    keyId: config.signingKeyId, messageId, compact, publicPem: config.signingPublicPem,
    verification: "self-verified", status: answer.status });
  return { status: answer.status, headers: { "content-type": "application/jose", "cache-control": "no-store" },
    body: Buffer.from(compact, "utf8") };
}

export function createXRoadAdapterServer(store: WorkspaceStore, config: XRoadAdapterConfig) {
  const refuse = (res: ServerResponse, reason: string) => {
    console.error(JSON.stringify({ event: "xroad.transport.refused", reason }));
    res.destroy();
  };
  const server = createServer(config.tls, (req, res) => {
    if (!fromProvider(req, config.providerFingerprint)) {
      refuse(res, "untrusted-security-server");
      return;
    }
    const clientId = singleHeader(req, "x-road-client");
    const serviceId = singleHeader(req, "x-road-service");
    if (req.method !== "POST" || req.url !== "/rpc" || !clientId || !identifier(clientId, [3, 4]) ||
        serviceId !== config.serviceId || singleHeader(req, "a2a-version") !== "1.0" ||
        singleHeader(req, "content-type") !== "application/jose") {
      refuse(res, "invalid-service-request");
      return;
    }
    (async () => {
      const request = await readBody(req);
      let context: RequestContext | undefined;
      await serveStoredRequest(store, req, res, async (db, response) => {
        let client: ClientKey | undefined;
        let claims: JsonObject | undefined;
        let error: SignatureError | undefined;
        try {
          const keyId = envelopeKeyId(request);
          client = config.clients.get(keyId);
          if (!client) throw new SignatureError("unknown-signing-key");
          claims = verifyEnvelope(request, client.publicKey);
          checkFreshness(claims);
          if (claims.iss !== clientId || claims.iss !== client.clientId || claims.sub !== client.agentId ||
              claims.aud !== config.serviceId || claims.a2aVersion !== "1.0" || !object(claims.rpc)) {
            throw new SignatureError("identity-or-audience-mismatch");
          }
        } catch (caught) {
          if (!(caught instanceof SignatureError)) throw caught;
          error = caught;
        }

        db.exec("BEGIN IMMEDIATE");
        try {
          const nonce = typeof claims?.jti === "string" ? claims.jti : undefined;
          const caseId = claims && object(claims.rpc) ? requestCase(db, claims.rpc, error ? undefined : client) : undefined;
          if (!error && client && nonce && db.prepare(`SELECT 1 FROM a2a_received_ids
            WHERE client_id = ? AND agent_id = ? AND message_id = ?`).get(client.clientId, client.agentId, nonce)) {
            error = new SignatureError("replayed-message");
          }
          recordMessage(db, { direction: "in", caseId, clientId, agentId: client?.agentId, keyId: client?.keyId,
            messageId: nonce, compact: request, publicPem: client?.publicPem, verification: error?.reason ?? "verified" });
          if (error || !client || !claims || !nonce || !object(claims.rpc)) {
            rpcError(response, error?.reason === "replayed-message" ? 409 : 401, null, -32003, error?.reason ?? "invalid-signature");
          } else {
            db.prepare("INSERT INTO a2a_received_ids VALUES (?, ?, ?)").run(client.clientId, client.agentId, nonce);
            context = handleRpc(db, response, config, client, nonce, claims.rpc);
          }
          db.exec("COMMIT");
        } catch (caught) {
          db.exec("ROLLBACK");
          throw caught;
        }
      }, undefined, (db, answer) => signedAnswer(db, answer, config, clientId, request, context));
    })().catch((error: unknown) => {
      refuse(res, error instanceof SignatureError ? "invalid-request-body" : "application-failed");
    });
  });
  server.on("clientError", (_error, socket) => {
    console.error(JSON.stringify({ event: "xroad.transport.refused", reason: "http-parser-failed" }));
    socket.destroy();
  });
  server.on("checkContinue", (_req, res) => refuse(res, "unsupported-expectation"));
  server.on("checkExpectation", (_req, res) => refuse(res, "unsupported-expectation"));
  return server;
}

export function handleA2AXRoadAudit(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, mayAudit: (caseId: string) => boolean,
): boolean {
  const match = /^\/audit\/a2a\/([A-Za-z0-9-]{1,80})$/.exec(url.pathname);
  if (!match) return false;
  if (req.method !== "GET" || !mayAudit(match[1])) {
    json(res, 403, { status: "denied" });
  } else {
    json(res, 200, {
      case_id: match[1], synthetic_only: true,
      messages: db.prepare(`SELECT direction, client_id, agent_id, key_id, message_id, message_sha256,
        signed_message, public_key_pem, verification, http_status, recorded_at
        FROM a2a_signed_messages WHERE case_id = ? ORDER BY id`).all(match[1]),
    });
  }
  return true;
}
