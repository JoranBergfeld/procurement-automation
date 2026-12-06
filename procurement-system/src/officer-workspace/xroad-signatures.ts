import { createHash, sign, verify, type KeyObject } from "node:crypto";

export const SIGNATURE_TYPE = "application/vnd.procurement-a2a+jws";
export const MAX_SIGNATURE_AGE_SECONDS = 300;
const CLOCK_SKEW_SECONDS = 30;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const KEY_ID = /^[A-Za-z0-9._-]{1,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type JsonObject = Record<string, unknown>;

export class SignatureError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

export function object(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function decode(segment: string): Buffer {
  if (!BASE64URL.test(segment)) throw new SignatureError("malformed-envelope");
  const bytes = Buffer.from(segment, "base64url");
  if (bytes.toString("base64url") !== segment) throw new SignatureError("malformed-envelope");
  return bytes;
}

function json(bytes: Buffer): JsonObject {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) throw new SignatureError("malformed-envelope");
    throw error;
  }
  if (!object(value)) throw new SignatureError("malformed-envelope");
  return value;
}

export function envelopeKeyId(compact: string): string {
  const parts = compact.split(".");
  if (parts.length !== 3 || parts.some((part) => !part)) throw new SignatureError("unsigned-or-malformed");
  const header = json(decode(parts[0]));
  if (header.alg !== "EdDSA" || header.typ !== SIGNATURE_TYPE || typeof header.kid !== "string" ||
      !KEY_ID.test(header.kid) || Object.keys(header).some((key) => !["alg", "typ", "kid"].includes(key))) {
    throw new SignatureError("unsupported-signature");
  }
  return header.kid;
}

export function verifyEnvelope(compact: string, key: KeyObject): JsonObject {
  envelopeKeyId(compact);
  const [protectedHeader, payload, signature] = compact.split(".");
  const signatureBytes = decode(signature);
  const payloadBytes = decode(payload);
  if (signatureBytes.length !== 64 ||
      !verify(null, Buffer.from(`${protectedHeader}.${payload}`, "ascii"), key, signatureBytes)) {
    throw new SignatureError("invalid-signature");
  }
  return json(payloadBytes);
}

export function signEnvelope(claims: JsonObject, keyId: string, key: KeyObject): string {
  if (!KEY_ID.test(keyId) || key.asymmetricKeyType !== "ed25519") throw new Error("Invalid signing key");
  const header = Buffer.from(JSON.stringify({ alg: "EdDSA", typ: SIGNATURE_TYPE, kid: keyId })).toString("base64url");
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const input = `${header}.${payload}`;
  return `${input}.${sign(null, Buffer.from(input, "ascii"), key).toString("base64url")}`;
}

export function checkFreshness(claims: JsonObject, now = Math.floor(Date.now() / 1000)): void {
  const { jti, iat, exp } = claims;
  if (typeof jti !== "string" || !UUID.test(jti) || !Number.isSafeInteger(iat) || !Number.isSafeInteger(exp)) {
    throw new SignatureError("invalid-message-identity");
  }
  const issued = iat as number;
  const expires = exp as number;
  if (issued > now + CLOCK_SKEW_SECONDS || expires <= now - CLOCK_SKEW_SECONDS ||
      expires <= issued || expires - issued > MAX_SIGNATURE_AGE_SECONDS) {
    throw new SignatureError("expired-or-invalid-time");
  }
}

export function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
