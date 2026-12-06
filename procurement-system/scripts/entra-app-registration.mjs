#!/usr/bin/env node
// Creates or updates the single-tenant app registration one environment signs people in with.
// Idempotent. Without --apply it only prints the plan. Needs an account that may create app registrations
// (the default user setting) and read the environment's runtime managed identity.
//
//   node scripts/entra-app-registration.mjs --environment test [--public-base-url https://<front-door-host>] [--apply]
//
// The runtime managed identity signs the client assertion (federated credential), so no client secret is created.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adoptedSubscription, environmentResourceGroup } from "./environment-resources.mjs";

export const SUBSCRIPTION = adoptedSubscription();
export const ENVIRONMENTS = { test: "tst", qualification: "qual", "prod-sim": "psim" };

export const ROLES = [
  ["Platform.Administrator", "Platform administrator", "Binds accounts to roles and keeps the platform running. Sees no tender content."],
  ["Institution.Administrator", "Institution administrator", "Administers access for one contracting institution."],
  ["Supplier.Representative", "Bidding party", "Represents one supplier: reads notices and submits that supplier's offers."],
  ["Procurement.Officer", "Procurement officer", "Runs tenders for the officer's assigned cases."],
  ["Procurement.Staff", "Procurement staff", "Works on assigned cases without approval rights."],
  ["Procurement.Reviewer", "Procurement reviewer", "Reviews and returns escalations and approvals."],
  ["Procurement.Auditor", "Procurement auditor", "Reads evidence and reports; changes nothing."],
];

// Role ids are derived from the role value so every environment and every rerun uses the same id.
export function roleId(value) {
  const hash = createHash("sha1").update(`procurement-automation/app-role/${value}`).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function appRoles() {
  return ROLES.map(([value, displayName, description]) => ({
    allowedMemberTypes: ["User"], displayName, description, value, id: roleId(value), isEnabled: true,
  }));
}

export function registrationPlan({ environment, tenantId, publicBaseUrl, runtimePrincipalId }) {
  const abbreviation = ENVIRONMENTS[environment];
  if (!abbreviation) throw new Error(`environment must be one of ${Object.keys(ENVIRONMENTS).join(", ")}`);
  if (publicBaseUrl) {
    const url = new URL(publicBaseUrl);
    if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash) throw new Error("public base URL must be a bare https origin");
  }
  return {
    displayName: `procurement-${environment}-sign-in`,
    signInAudience: "AzureADMyOrg",
    redirectUris: publicBaseUrl ? [`${new URL(publicBaseUrl).origin}/auth/callback`] : [],
    idTokenIssuance: true,
    accessTokenIssuance: false,
    appRoles: appRoles(),
    servicePrincipal: { appRoleAssignmentRequired: true },
    runtimeIdentity: `id-procurement-${abbreviation}-runtime`,
    // The runtime identity lives in the owner-gated data scope (infrastructure/data.bicep).
    resourceGroup: `${environmentResourceGroup(environment, SUBSCRIPTION)}-data`,
    federatedCredential: {
      name: `runtime-${environment}`,
      issuer: `https://login.microsoftonline.com/${tenantId}/v2.0`,
      subject: runtimePrincipalId ?? "<runtime managed identity object id>",
      audiences: ["api://AzureADTokenExchange"],
      description: "The environment's runtime managed identity signs the sign-in client assertion.",
    },
  };
}

// Windows runs az through its .cmd shim, which needs a shell; arguments are quoted so filters with spaces stay whole.
// JSON payloads always go through files, so no argument ever carries a double quote.
export function az(args) {
  const windows = process.platform === "win32";
  const quoted = windows
    ? args.map((arg) => {
      if (/["%^&|<>]/.test(arg)) throw new Error("refusing an az argument with shell metacharacters; pass it through a file");
      return /\s|'/.test(arg) ? `"${arg}"` : arg;
    })
    : args;
  const out = execFileSync(windows ? "az.cmd" : "az", [...quoted, "--output", "json"], {
    encoding: "utf8", shell: windows, stdio: ["ignore", "pipe", "inherit"],
  });
  return out.trim() ? JSON.parse(out) : undefined;
}

function argument(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

async function main() {
  const environment = argument("environment");
  const publicBaseUrl = argument("public-base-url");
  const apply = process.argv.includes("--apply");
  const tenantId = az(["account", "show", "--query", "tenantId"]);
  const abbreviation = ENVIRONMENTS[environment];
  const runtimePrincipalId = abbreviation
    ? az(["identity", "show", "--subscription", SUBSCRIPTION, "--resource-group", `${environmentResourceGroup(environment, SUBSCRIPTION)}-data`, "--name", `id-procurement-${abbreviation}-runtime`, "--query", "principalId"])
    : undefined;
  const plan = registrationPlan({ environment, tenantId, publicBaseUrl, runtimePrincipalId });
  if (!apply) {
    console.log(JSON.stringify({ mode: "plan", ...plan }, null, 2));
    return;
  }

  const work = mkdtempSync(join(tmpdir(), "entra-app-"));
  try {
    const rolesFile = join(work, "roles.json");
    writeFileSync(rolesFile, JSON.stringify(plan.appRoles));
    const existing = az(["ad", "app", "list", "--filter", `displayName eq '${plan.displayName}'`, "--query", "[].appId"]);
    if (existing.length > 1) throw new Error(`more than one app registration is named ${plan.displayName}`);
    const common = ["--sign-in-audience", plan.signInAudience, "--enable-id-token-issuance", "true", "--enable-access-token-issuance", "false", "--app-roles", `@${rolesFile}`];
    const redirects = plan.redirectUris.length ? ["--web-redirect-uris", ...plan.redirectUris] : [];
    const appId = existing[0] ?? az(["ad", "app", "create", "--display-name", plan.displayName, ...common, ...redirects]).appId;
    if (existing[0]) az(["ad", "app", "update", "--id", appId, ...common, ...redirects]);

    const sp = az(["ad", "sp", "list", "--filter", `appId eq '${appId}'`, "--query", "[0].id"]) ?? az(["ad", "sp", "create", "--id", appId]).id;
    az(["ad", "sp", "update", "--id", sp, "--set", "appRoleAssignmentRequired=true"]);

    const credentials = az(["ad", "app", "federated-credential", "list", "--id", appId, "--query", "[].name"]);
    const credentialFile = join(work, "credential.json");
    writeFileSync(credentialFile, JSON.stringify(plan.federatedCredential));
    if (credentials.includes(plan.federatedCredential.name)) {
      az(["ad", "app", "federated-credential", "update", "--id", appId, "--federated-credential-id", plan.federatedCredential.name, "--parameters", `@${credentialFile}`]);
    } else {
      az(["ad", "app", "federated-credential", "create", "--id", appId, "--parameters", `@${credentialFile}`]);
    }
    console.log(JSON.stringify({
      mode: "applied", environment, appId, servicePrincipalObjectId: sp, redirectUris: plan.redirectUris,
      next: `azd env set PROCUREMENT_ENTRA_CLIENT_ID ${appId}`,
    }, null, 2));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
