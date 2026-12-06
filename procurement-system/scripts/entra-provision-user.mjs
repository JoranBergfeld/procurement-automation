#!/usr/bin/env node
// Runbook step: creates one member user of the tenant and assigns them one app role of an environment's
// sign-in registration. Needs the User Administrator role (or higher) to create the user and permission to
// assign app roles on the registration (its owner, or Cloud Application Administrator).
// Without --apply it only prints the plan. Run it interactively; never in CI or with output captured to a log.
//
//   node scripts/entra-provision-user.mjs --environment test --upn officer.a@<tenant-domain> \
//     --display-name "Synthetic officer A" --role Procurement.Officer [--apply]
//
// The temporary password is printed once, to the operator's terminal only, and must be changed at first sign-in.
// Afterwards a platform administrator binds the printed object id to a workspace principal in /admin/accounts.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ENVIRONMENTS, ROLES, az, roleId } from "./entra-app-registration.mjs";

export function provisioningPlan({ environment, upn, displayName, role }) {
  if (!ENVIRONMENTS[environment]) throw new Error(`environment must be one of ${Object.keys(ENVIRONMENTS).join(", ")}`);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(upn ?? "")) throw new Error("--upn must be a user principal name in a verified tenant domain");
  if (/#EXT#/i.test(upn)) throw new Error("guest accounts are out of scope: every account is a member user");
  if (!displayName?.trim()) throw new Error("--display-name is required");
  if (!ROLES.some(([value]) => value === role)) throw new Error(`--role must be one of ${ROLES.map(([value]) => value).join(", ")}`);
  return {
    environment, userPrincipalName: upn, displayName: displayName.trim(), userType: "Member",
    forceChangePasswordNextSignIn: true, application: `procurement-${environment}-sign-in`, role, appRoleId: roleId(role),
  };
}

export function temporaryPassword() {
  // 18 random bytes in base64url plus one character from each class Entra's complexity rule asks for.
  return `${randomBytes(18).toString("base64url")}Aa1!`;
}

function argument(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

async function main() {
  const plan = provisioningPlan({
    environment: argument("environment"), upn: argument("upn"), displayName: argument("display-name"), role: argument("role"),
  });
  if (!process.argv.includes("--apply")) {
    console.log(JSON.stringify({ mode: "plan", ...plan }, null, 2));
    return;
  }
  const appId = az(["ad", "app", "list", "--filter", `displayName eq '${plan.application}'`, "--query", "[0].appId"]);
  if (!appId) throw new Error(`run scripts/entra-app-registration.mjs --environment ${plan.environment} --apply first`);
  const servicePrincipal = az(["ad", "sp", "list", "--filter", `appId eq '${appId}'`, "--query", "[0].id"]);

  let user = az(["ad", "user", "list", "--filter", `userPrincipalName eq '${plan.userPrincipalName}'`, "--query", "[0].{id:id,userType:userType}"]);
  let password;
  if (!user) {
    password = temporaryPassword();
    user = az(["ad", "user", "create", "--display-name", plan.displayName, "--user-principal-name", plan.userPrincipalName,
      "--password", password, "--force-change-password-next-sign-in", "true", "--query", "{id:id,userType:userType}"]);
  } else if (user.userType && user.userType !== "Member") {
    throw new Error("the existing account is not a member user");
  }

  const assigned = az(["rest", "--method", "GET", "--url",
    `https://graph.microsoft.com/v1.0/servicePrincipals/${servicePrincipal}/appRoleAssignedTo?$filter=principalId eq ${user.id}`]);
  if (!assigned.value.some((assignment) => assignment.appRoleId === plan.appRoleId)) {
    const work = mkdtempSync(join(tmpdir(), "entra-user-"));
    try {
      const body = join(work, "assignment.json");
      writeFileSync(body, JSON.stringify({ principalId: user.id, resourceId: servicePrincipal, appRoleId: plan.appRoleId }));
      az(["rest", "--method", "POST", "--url", `https://graph.microsoft.com/v1.0/servicePrincipals/${servicePrincipal}/appRoleAssignedTo`,
        "--headers", "Content-Type=application/json", "--body", `@${body}`]);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
  console.log(JSON.stringify({ mode: "applied", environment: plan.environment, objectId: user.id, role: plan.role, created: Boolean(password) }, null, 2));
  if (password) process.stderr.write(`Temporary password (shown once; hand it over out of band): ${password}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
