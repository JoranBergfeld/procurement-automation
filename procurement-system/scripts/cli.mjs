import { spawn } from "node:child_process";
import { parseArgs } from "node:util";

export function args(options) {
  return parseArgs({ options: { subscription: { type: "string" }, execute: { type: "boolean", default: false }, ...options }, allowPositionals: false }).values;
}

const quote = (a) => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);

// Real command runner. On Windows az is a .cmd shim, so it must run through the shell.
// `env` adds variables for this command only (data.bicepparam reads its phase and release scope from the environment).
export const runner = (command, commandArgs, env) =>
  new Promise((resolvePromise) => {
    const windows = process.platform === "win32";
    const child = spawn(windows ? [command, ...commandArgs].map(quote).join(" ") : command, windows ? [] : commandArgs, { shell: windows, env: env ? { ...process.env, ...env } : process.env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (exitCode) => resolvePromise({ exitCode: exitCode ?? 1, stdout, stderr }));
  });

// Confirms the explicit subscription without reading or changing the default account context.
export async function confirmSubscription(subscriptionId) {
  if (!/^[0-9a-f-]{36}$/.test(subscriptionId ?? "")) throw new Error("--subscription <subscription-id> is required");
  const result = await runner("az", ["account", "show", "--subscription", subscriptionId, "--query", "id", "--output", "tsv"]);
  if (result.exitCode !== 0 || result.stdout.trim() !== subscriptionId) throw new Error(`Subscription ${subscriptionId} is not accessible: ${result.stderr.trim()}`);
}

export const clock = () => new Date().toISOString();

export function fail(error) {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
}
