import { createCipheriv, createDecipheriv, createHash, createPublicKey, randomBytes, verify, type JsonWebKey, type KeyObject } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { EntraConfig } from "./config.ts";

export const TRANSACTION_COOKIE = "__Host-procurement_auth_tx";
const TRANSACTION_SECONDS = 600;
const CLOCK_SKEW_SECONDS = 300;

type Discovery = { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string; end_session_endpoint?: string };
export type VerifiedSignIn = { oid: string; roles: string[]; mfa: boolean; returnTo: string };
export type SignInFailure = { failure: "transaction" | "provider-error" | "exchange" | "token"; reason: string };

export function cookieValue(req: IncomingMessage, name: string): string | undefined {
  for (const part of req.headers.cookie?.split(";") ?? []) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
}

// Only same-origin absolute paths survive, so the sign-in flow cannot become an open redirect.
export function safeReturnTo(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\") || /[\u0000-\u001f\\]/.test(value)) return "/";
  if (value.startsWith("/auth/")) return "/";
  return value.slice(0, 500);
}

const base64url = (value: Buffer) => value.toString("base64url");

export class EntraOidc {
  readonly config: EntraConfig;
  #discovery?: Promise<Discovery>;
  #keys = new Map<string, KeyObject>();
  #keysFetchedAt = 0;
  // Transactions are encrypted with a per-process key: a restart only aborts sign-ins that are in flight.
  #transactionKey = randomBytes(32);
  #assertion?: () => Promise<string>;

  constructor(config: EntraConfig) {
    this.config = config;
  }

  get redirectUri() { return `${this.config.publicBaseUrl}/auth/callback`; }

  discovery(): Promise<Discovery> {
    this.#discovery ??= (async () => {
      const response = await fetch(`${this.config.authority}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error(`OpenID discovery failed with ${response.status}`);
      const document = await response.json() as Discovery;
      for (const field of ["issuer", "authorization_endpoint", "token_endpoint", "jwks_uri"] as const) {
        if (typeof document[field] !== "string") throw new Error(`OpenID discovery lacks ${field}`);
      }
      return document;
    })().catch((error: unknown) => { this.#discovery = undefined; throw error; });
    return this.#discovery;
  }

  async startSignIn(res: ServerResponse, returnTo: string): Promise<void> {
    const discovery = await this.discovery();
    const state = base64url(randomBytes(32));
    const nonce = base64url(randomBytes(32));
    const verifier = base64url(randomBytes(48));
    const sealed = this.#seal({ s: state, n: nonce, v: verifier, r: safeReturnTo(returnTo), e: Date.now() + TRANSACTION_SECONDS * 1000 });
    const target = new URL(discovery.authorization_endpoint);
    for (const [name, value] of Object.entries({
      client_id: this.config.clientId, response_type: "code", redirect_uri: this.redirectUri, response_mode: "query",
      scope: "openid profile", state, nonce, code_challenge: base64url(createHash("sha256").update(verifier).digest()),
      code_challenge_method: "S256", prompt: "select_account",
    })) target.searchParams.set(name, value);
    res.writeHead(302, {
      location: target.toString(), "cache-control": "no-store",
      "set-cookie": `${TRANSACTION_COOKIE}=${sealed}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=${TRANSACTION_SECONDS}`,
    });
    res.end();
  }

  async completeSignIn(req: IncomingMessage, url: URL): Promise<VerifiedSignIn | SignInFailure> {
    const transaction = this.#open(cookieValue(req, TRANSACTION_COOKIE));
    if (!transaction || transaction.e < Date.now() || url.searchParams.get("state") !== transaction.s) {
      return { failure: "transaction", reason: "missing, expired or mismatched sign-in transaction" };
    }
    if (url.searchParams.has("error")) return { failure: "provider-error", reason: String(url.searchParams.get("error")).slice(0, 80) };
    const code = url.searchParams.get("code");
    if (!code) return { failure: "transaction", reason: "authorization code missing" };
    let idToken: string;
    try {
      idToken = await this.#exchange(code, transaction.v);
    } catch (error) {
      return { failure: "exchange", reason: error instanceof Error ? error.message.slice(0, 120) : "code exchange failed" };
    }
    try {
      const claims = await this.verifyIdToken(idToken, transaction.n);
      const amr = Array.isArray(claims.amr) ? claims.amr : [];
      return {
        oid: String(claims.oid).toLowerCase(),
        roles: Array.isArray(claims.roles) ? claims.roles.filter((role): role is string => typeof role === "string") : [],
        mfa: amr.includes("mfa"),
        returnTo: transaction.r,
      };
    } catch (error) {
      return { failure: "token", reason: error instanceof Error ? error.message.slice(0, 120) : "token rejected" };
    }
  }

  async verifyIdToken(token: string, nonce: string): Promise<Record<string, unknown>> {
    const parts = token.split(".");
    if (parts.length !== 3) throw new Error("malformed token");
    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as { alg?: string; kid?: string };
    if (header.alg !== "RS256" || typeof header.kid !== "string") throw new Error("unsupported token algorithm");
    const key = await this.#key(header.kid);
    if (!verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], "base64url"))) {
      throw new Error("invalid token signature");
    }
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as Record<string, unknown>;
    const discovery = await this.discovery();
    const now = Math.floor(Date.now() / 1000);
    if (claims.iss !== discovery.issuer) throw new Error("unexpected issuer");
    if (claims.aud !== this.config.clientId) throw new Error("unexpected audience");
    if (String(claims.tid ?? "").toLowerCase() !== this.config.tenantId) throw new Error("unexpected tenant");
    if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_SECONDS < now) throw new Error("token expired");
    if (typeof claims.nbf === "number" && claims.nbf - CLOCK_SKEW_SECONDS > now) throw new Error("token not yet valid");
    if (typeof claims.iat !== "number" || claims.iat - CLOCK_SKEW_SECONDS > now) throw new Error("token issued in the future");
    if (claims.nonce !== nonce) throw new Error("nonce mismatch");
    if (typeof claims.oid !== "string" || !claims.oid) throw new Error("object id missing");
    return claims;
  }

  async #key(kid: string): Promise<KeyObject> {
    const known = this.#keys.get(kid);
    if (known) return known;
    // Refresh at most once a minute so unknown key ids cannot be used to hammer the key endpoint.
    if (Date.now() - this.#keysFetchedAt > 60_000) {
      this.#keysFetchedAt = Date.now();
      const response = await fetch((await this.discovery()).jwks_uri, { signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error("signing keys unavailable");
      const { keys } = await response.json() as { keys?: (JsonWebKey & { kid?: string; use?: string })[] };
      this.#keys = new Map((keys ?? []).filter((jwk) => jwk.kty === "RSA" && typeof jwk.kid === "string" && (!jwk.use || jwk.use === "sig"))
        .map((jwk) => [jwk.kid!, createPublicKey({ key: jwk, format: "jwk" })]));
    }
    const key = this.#keys.get(kid);
    if (!key) throw new Error("unknown signing key");
    return key;
  }

  async #exchange(code: string, verifier: string): Promise<string> {
    const body = new URLSearchParams({
      client_id: this.config.clientId, grant_type: "authorization_code", code, redirect_uri: this.redirectUri,
      code_verifier: verifier, scope: "openid profile",
    });
    if (this.config.credential.kind === "client-secret") body.set("client_secret", this.config.credential.secret);
    else {
      body.set("client_assertion_type", "urn:ietf:params:oauth:client-assertion-type:jwt-bearer");
      body.set("client_assertion", await this.#managedIdentityAssertion());
    }
    const response = await fetch((await this.discovery()).token_endpoint, {
      method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded" }, signal: AbortSignal.timeout(10_000),
    });
    const result = await response.json().catch(() => ({})) as { id_token?: unknown; error?: unknown };
    if (!response.ok || typeof result.id_token !== "string") {
      throw new Error(`token endpoint refused the code (${typeof result.error === "string" ? result.error.slice(0, 60) : response.status})`);
    }
    return result.id_token;
  }

  // The runtime managed identity is the app registration's federated credential; no client secret exists in deployments.
  async #managedIdentityAssertion(): Promise<string> {
    if (this.config.credential.kind !== "managed-identity-assertion") throw new Error("no managed identity configured");
    if (!this.#assertion) {
      const { ManagedIdentityCredential } = await import("@azure/identity");
      const credential = new ManagedIdentityCredential({ clientId: this.config.credential.managedIdentityClientId });
      this.#assertion = async () => {
        const token = await credential.getToken("api://AzureADTokenExchange/.default");
        if (!token?.token) throw new Error("managed identity assertion unavailable");
        return token.token;
      };
    }
    return this.#assertion();
  }

  #seal(value: object): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#transactionKey, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    return base64url(Buffer.concat([iv, cipher.getAuthTag(), data]));
  }

  #open(value: string | undefined): { s: string; n: string; v: string; r: string; e: number } | undefined {
    if (!value) return undefined;
    try {
      const raw = Buffer.from(value, "base64url");
      const decipher = createDecipheriv("aes-256-gcm", this.#transactionKey, raw.subarray(0, 12));
      decipher.setAuthTag(raw.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8"));
    } catch {
      return undefined;
    }
  }
}
