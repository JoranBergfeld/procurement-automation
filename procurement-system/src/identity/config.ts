export const ENTRA_ROLES = [
  "Platform.Administrator", "Institution.Administrator", "Supplier.Representative",
  "Procurement.Officer", "Procurement.Staff", "Procurement.Reviewer", "Procurement.Auditor",
] as const;
export type EntraRole = typeof ENTRA_ROLES[number];
export const PRIVILEGED_ROLES: readonly EntraRole[] = ["Platform.Administrator", "Institution.Administrator"];

export type EntraCredential =
  | { kind: "managed-identity-assertion"; managedIdentityClientId: string }
  | { kind: "client-secret"; secret: string };

export type AuthConfig =
  | { kind: "mock" }
  | {
    kind: "entra";
    tenantId: string;
    clientId: string;
    authority: string;
    publicBaseUrl: string;
    credential: EntraCredential;
    bootstrapPlatformAdminOid?: string;
    privilegedMfa: "require-amr" | "tenant-policy";
    sessionMaxAgeSeconds: number;
    sessionIdleSeconds: number;
  };
export type EntraConfig = Extract<AuthConfig, { kind: "entra" }>;

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isGuid = (value: string) => GUID.test(value);

function secureOrLoopback(value: string, allowLoopbackHttp: boolean): URL | undefined {
  try {
    const url = new URL(value);
    if (url.protocol === "https:") return url;
    if (allowLoopbackHttp && url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return url;
  } catch { /* reported by the caller */ }
  return undefined;
}

// Entra mode fails closed: any missing or unsafe setting refuses startup rather than falling back to mock identities.
export function resolveAuthConfig(env: NodeJS.ProcessEnv, deployed: boolean): AuthConfig {
  const mode = env.AUTH_MODE ?? "mock";
  if (mode === "mock") {
    if (env.NODE_ENV === "production") throw new Error("Refusing mock identities in production: AUTH_MODE must be entra");
    return { kind: "mock" };
  }
  if (mode !== "entra") throw new Error("AUTH_MODE must be mock or entra");
  const problems: string[] = [];
  const tenantId = env.ENTRA_TENANT_ID ?? "";
  const clientId = env.ENTRA_CLIENT_ID ?? "";
  if (!isGuid(tenantId)) problems.push("ENTRA_TENANT_ID must be a tenant GUID");
  if (!isGuid(clientId)) problems.push("ENTRA_CLIENT_ID must be an application GUID");
  const loopbackAllowed = !deployed;
  const base = secureOrLoopback(env.PUBLIC_BASE_URL ?? "", loopbackAllowed);
  if (!base || base.pathname !== "/" || base.search || base.hash) problems.push("PUBLIC_BASE_URL must be an https origin");
  const authority = env.ENTRA_AUTHORITY ?? `https://login.microsoftonline.com/${tenantId}/v2.0`;
  if (!secureOrLoopback(authority, loopbackAllowed)) problems.push("ENTRA_AUTHORITY must use https");
  const miClientId = env.ENTRA_CLIENT_ASSERTION_MI_CLIENT_ID;
  const secret = env.ENTRA_CLIENT_SECRET;
  let credential: EntraCredential | undefined;
  if (miClientId && secret) problems.push("Configure either a managed identity assertion or a client secret, not both");
  else if (miClientId) {
    if (!isGuid(miClientId)) problems.push("ENTRA_CLIENT_ASSERTION_MI_CLIENT_ID must be a GUID");
    credential = { kind: "managed-identity-assertion", managedIdentityClientId: miClientId };
  } else if (secret) {
    if (deployed) problems.push("Deployed environments must use the managed identity assertion, not a client secret");
    credential = { kind: "client-secret", secret };
  } else problems.push("An Entra client credential is required");
  const bootstrap = env.ENTRA_BOOTSTRAP_PLATFORM_ADMIN_OID || undefined;
  if (bootstrap && !isGuid(bootstrap)) problems.push("ENTRA_BOOTSTRAP_PLATFORM_ADMIN_OID must be an object id");
  const privilegedMfa = env.ENTRA_PRIVILEGED_MFA ?? "require-amr";
  if (privilegedMfa !== "require-amr" && privilegedMfa !== "tenant-policy") problems.push("ENTRA_PRIVILEGED_MFA must be require-amr or tenant-policy");
  const seconds = (name: string, fallback: number, max: number) => {
    const value = Number(env[name] ?? fallback);
    if (!Number.isInteger(value) || value < 60 || value > max) problems.push(`${name} must be between 60 and ${max} seconds`);
    return value;
  };
  const sessionMaxAgeSeconds = seconds("SESSION_MAX_AGE_SECONDS", 8 * 3600, 12 * 3600);
  const sessionIdleSeconds = seconds("SESSION_IDLE_SECONDS", 30 * 60, 4 * 3600);
  if (problems.length) throw new Error(`Refusing Entra sign-in configuration: ${problems.join("; ")}`);
  return {
    kind: "entra", tenantId: tenantId.toLowerCase(), clientId: clientId.toLowerCase(), authority: authority.replace(/\/$/, ""),
    publicBaseUrl: base!.origin, credential: credential!, bootstrapPlatformAdminOid: bootstrap?.toLowerCase(),
    privilegedMfa: privilegedMfa as "require-amr" | "tenant-policy", sessionMaxAgeSeconds, sessionIdleSeconds,
  };
}
