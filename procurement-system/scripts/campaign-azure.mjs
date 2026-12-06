// Shared by the campaign workflow scripts. GitHub's OIDC assertion is short-lived, so a long campaign signs the
// Azure CLI in again with a fresh assertion before its tokens expire. No secret is stored or printed.
import { execFile, spawn } from "node:child_process";

const az = process.platform === "win32" ? "az.cmd" : "az";

export function run(command, args, options = {}) {
  return new Promise((resolve) => {
    execFile(command === "az" ? az : command, args, { maxBuffer: 32 * 1024 * 1024, shell: process.platform === "win32", ...options },
      (error, stdout, stderr) => resolve({ exitCode: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) }));
  });
}

async function signIn(env) {
  const url = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const token = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !token || !env.CAMPAIGN_OIDC_CLIENT_ID || !env.AZURE_TENANT_ID) return "not-applicable";
  const response = await fetch(`${url}&audience=${encodeURIComponent("api://AzureADTokenExchange")}`, { headers: { authorization: `bearer ${token}` } });
  if (!response.ok) return `oidc-token-request-failed-${response.status}`;
  const assertion = (await response.json()).value;
  const login = await run("az", ["login", "--service-principal", "--username", env.CAMPAIGN_OIDC_CLIENT_ID, "--tenant", env.AZURE_TENANT_ID,
    "--federated-token", assertion, "--allow-no-subscriptions", "--output", "none"]);
  if (login.exitCode !== 0) return "az-login-failed";
  // The assertion is only valid for minutes: obtain the inference and the registry-exchange token now, so a later
  // first use finds them cached.
  for (const resource of ["https://cognitiveservices.azure.com", "https://management.azure.com"]) {
    await run("az", ["account", "get-access-token", "--resource", resource, "--output", "none"]);
  }
  return "refreshed";
}

/** Signs in once with a fresh assertion, before a step that starts minutes after the workflow's own sign-in. */
export async function refreshAzureLogin(env = process.env) {
  const outcome = await signIn(env).catch(() => "failed");
  if (outcome !== "not-applicable") console.error(`azure sign-in ${outcome}`);
}

/** Returns a function that stops the refresh. Outside GitHub Actions it does nothing. */
export function keepAzureLoginFresh(env = process.env, minutes = 30) {
  const timer = setInterval(() => {
    signIn(env).then((outcome) => { if (outcome !== "not-applicable") console.error(`azure sign-in ${outcome}`); },
      () => console.error("azure sign-in refresh failed"));
  }, minutes * 60_000);
  timer.unref();
  return () => clearInterval(timer);
}

export function start(command, args, options) {
  return spawn(command, args, options);
}
