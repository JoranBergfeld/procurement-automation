import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

export const PRIVATE_DEPLOYMENT_MODE = "internal-container-apps";

export type RuntimeMode =
  | { kind: "loopback"; host: "127.0.0.1" }
  | {
    kind: "private-deployment";
    host: "0.0.0.0";
    accessKey: string;
    release: { environment: string; image: string; agent_version: string };
  };

// Non-loopback binding is allowed only for the internal Container Apps deployment,
// and only with every synthetic-only control set. Mock identities stay impersonable there only behind the access key.
export function resolveRuntimeMode(env: NodeJS.ProcessEnv): RuntimeMode {
  const dataMode = env.DATA_HANDLING_MODE ?? "synthetic-only";
  if (dataMode !== "synthetic-only") {
    throw new Error(dataMode === "real-data"
      ? "Refusing data handling mode: real-data case isolation and records retention are not implemented"
      : "Refusing data handling mode: expected synthetic-only or real-data");
  }
  if (env.SYNTHETIC_ONLY !== undefined && env.SYNTHETIC_ONLY !== "true") {
    throw new Error("Refusing data handling mode: SYNTHETIC_ONLY must be true when set");
  }
  if (env.REAL_RIA_CONNECTION !== undefined && env.REAL_RIA_CONNECTION !== "false") {
    throw new Error("Refusing data handling mode: REAL_RIA_CONNECTION must be false when set");
  }
  const requested = env.SYNTHETIC_PRIVATE_DEPLOYMENT;
  if (requested === undefined || requested === "") return { kind: "loopback", host: "127.0.0.1" };
  const problems: string[] = [];
  if (requested !== PRIVATE_DEPLOYMENT_MODE) problems.push(`SYNTHETIC_PRIVATE_DEPLOYMENT must be ${PRIVATE_DEPLOYMENT_MODE}`);
  if (env.SYNTHETIC_ONLY !== "true") problems.push("SYNTHETIC_ONLY must be true");
  if (env.REAL_RIA_CONNECTION !== "false") problems.push("REAL_RIA_CONNECTION must be false");
  const accessKey = env.SYNTHETIC_ACCESS_KEY ?? "";
  if (accessKey.length < 32) problems.push("SYNTHETIC_ACCESS_KEY must be at least 32 characters");
  for (const name of ["DEPLOYMENT_ENVIRONMENT", "RELEASE_IMAGE", "AGENT_VERSION"]) {
    if (!env[name]) problems.push(`${name} is required`);
  }
  if (env.RELEASE_IMAGE && !/@sha256:[0-9a-f]{64}$/.test(env.RELEASE_IMAGE)) problems.push("RELEASE_IMAGE must be a digest reference");
  if (problems.length) throw new Error(`Refusing private deployment mode: ${problems.join("; ")}`);
  return {
    kind: "private-deployment",
    host: "0.0.0.0",
    accessKey,
    release: {
      environment: env.DEPLOYMENT_ENVIRONMENT!,
      image: env.RELEASE_IMAGE!,
      agent_version: env.AGENT_VERSION!,
    },
  };
}

function keyMatches(expected: string, supplied: string | string[] | undefined) {
  if (typeof supplied !== "string") return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Returns true when the request was fully handled by the guard. The Entra sign-in listener passes keyRequired false:
// people authenticate there with Entra, while the release endpoint and the mock-identity harness keep the access key.
export function guardRequest(mode: RuntimeMode, req: IncomingMessage, res: ServerResponse, keyRequired = true) {
  const path = new URL(req.url ?? "/", "http://synthetic.invalid").pathname;
  if (path === "/healthz") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "ok", synthetic_only: true }));
    return true;
  }
  if (mode.kind === "loopback") return false;
  const keyed = keyMatches(mode.accessKey, req.headers["x-synthetic-access-key"]);
  if (!keyed && (keyRequired || path === "/deployment/release")) {
    res.writeHead(401, { "content-type": "text/plain" });
    res.end("Synthetic access key required.");
    return true;
  }
  if (path === "/deployment/release") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ...mode.release, synthetic_only: true, self_reported: true }));
    return true;
  }
  return false;
}
