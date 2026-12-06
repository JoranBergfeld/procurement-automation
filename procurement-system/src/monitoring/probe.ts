// Synthetic health probes: a scheduled private Container Apps job that checks each health-model component and reads
// each core flow on the internal app. Every result is one content-free `component.probe` or `flow.probe` signal;
// the regional health model turns those signals into states. Probes only read: no case, offer or checkpoint changes.
import { lookup } from "node:dns/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type ProbeOutcome = "completed" | "failed" | "not-configured";
export type ProbeResult = { kind: "component" | "flow"; name: string; outcome: ProbeOutcome; reason: string; fault: boolean; durationMs: number };

export const COMPONENTS = ["container-app", "sql", "sql-failover-group", "key-vault", "evidence-registry", "x-road", "fabric-refresh", "foundry"] as const;
// One read-only route per flow, read as a fixture identity that may see it. A read proves the flow is served and its
// state is readable; it does not prove the flow's write path.
export const FLOWS: Record<string, { identity: string; path: string }> = {
  "create-approve": { identity: "officer-case-001", path: "/cases" },
  publish: { identity: "supplier-case-001", path: "/supplier/notices" },
  "submit-offer": { identity: "officer-case-001", path: "/officer/cases/SYN-VARIANTS-001/offer-readiness" },
  clarify: { identity: "officer-case-001", path: "/cases/SYN-LIMIT-001/clarifications" },
  negotiate: { identity: "officer-case-001", path: "/cases/SYN-LIMIT-001/negotiation" },
  evaluate: { identity: "officer-case-001", path: "/officer/cases/SYN-REVIEW-001/reviews/window" },
  award: { identity: "officer-case-001", path: "/officer/cases/SYN-REVIEW-001/award/portal" },
};
const ENTITIES = new Set<string>([...COMPONENTS, ...Object.keys(FLOWS)]);
// A reserved name (RFC 2606) never resolves, so a drilled component fails without sending any credential anywhere.
export const FAULT_HOST = "health-probe-fault.invalid";

export type SqlReader = (server?: string) => Promise<{ server: string; version: number }>;
export type ProbeOptions = {
  environment: string;
  /** Internal app base URL; flows are skipped (and not reported) without it. */
  target?: string;
  accessKey?: string;
  flows: boolean;
  /** Entity the drill breaks: a component or flow name. Test only. */
  fault?: string;
  sql?: SqlReader;
  geoPartners?: string[];
  vaultUri?: string;
  vaultSecret?: string;
  getVaultToken?: () => Promise<string>;
  registry?: string;
  registryRepository?: string;
  getRegistryToken?: () => Promise<string>;
  tenantId?: string;
  timeoutMs?: number;
  warmupSeconds?: number;
  failoverCatchUpMs?: number;
};

class ProbeFailure extends Error {}
const fail = (reason: string): never => { throw new ProbeFailure(reason); };
const loopback = (url: string) => /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(url);

export function checkProbeOptions(options: Pick<ProbeOptions, "environment" | "fault">): void {
  if (!options.fault) return;
  if (options.environment !== "test") throw new Error("Health probe faults are test-only");
  if (!ENTITIES.has(options.fault)) throw new Error("HEALTH_PROBE_FAULT must name a health-model component or flow");
}

export async function runProbes(options: ProbeOptions): Promise<ProbeResult[]> {
  checkProbeOptions(options);
  const timeoutMs = options.timeoutMs ?? 15_000;
  const results: ProbeResult[] = [];
  const timed = <T>(work: Promise<T>, ms = timeoutMs) => new Promise<T>((done, reject) => {
    const timer = setTimeout(() => reject(new ProbeFailure("timeout")), ms);
    work.then((value) => { clearTimeout(timer); done(value); }, (error) => { clearTimeout(timer); reject(error); });
  });

  async function record(kind: "component" | "flow", name: string, check: () => Promise<ProbeOutcome>) {
    const fault = options.fault === name;
    const started = Date.now();
    let outcome: ProbeOutcome;
    let reason = "ok";
    try {
      if (fault && kind === "component") {
        await timed(lookup(FAULT_HOST));
        fail("fault-host-resolved");
      }
      outcome = await check();
      if (outcome === "not-configured") reason = "not-configured";
    } catch (error) {
      outcome = "failed";
      // Only a coded reason: error messages may hold hostnames or business detail.
      reason = error instanceof ProbeFailure ? error.message : fault ? "fault-injected" : "error";
    }
    results.push({ kind, name, outcome, reason, fault, durationMs: Date.now() - started });
  }

  await record("component", "sql", async () => {
    if (!options.sql) return "not-configured";
    await timed(options.sql(), 45_000);
    return "completed";
  });

  await record("component", "sql-failover-group", async () => {
    const partners = options.geoPartners ?? [];
    if (!options.sql || partners.length === 0) return "not-configured";
    const primary = await timed(options.sql(), 45_000);
    const secondary = partners.find((partner) => partner !== primary.server);
    if (!partners.includes(primary.server) || !secondary) fail("primary-not-a-geo-partner");
    // Geo-replication is asynchronous: the secondary must be readable and reach the primary's version shortly.
    const deadline = Date.now() + (options.failoverCatchUpMs ?? 30_000);
    for (;;) {
      const read = await timed(options.sql!(`${secondary}.database.windows.net`), 45_000);
      if (read.version >= primary.version) return "completed";
      if (Date.now() >= deadline) fail("secondary-behind");
      await new Promise((r) => setTimeout(r, 2_000));
    }
  });

  await record("component", "key-vault", async () => {
    if (!options.vaultUri || !options.vaultSecret || !options.getVaultToken) return "not-configured";
    if (!loopback(options.vaultUri) && !/^https:\/\/[a-z0-9-]+\.vault\.azure\.net\/$/.test(options.vaultUri)) fail("invalid-vault-uri");
    // Version metadata only; the secret value is never requested.
    const url = `${options.vaultUri}secrets/${encodeURIComponent(options.vaultSecret)}/versions?maxresults=1&api-version=7.4`;
    const response = await timed(fetch(url, { headers: { authorization: `Bearer ${await timed(options.getVaultToken())}` }, signal: AbortSignal.timeout(timeoutMs) }));
    if (!response.ok) fail(`http-${response.status}`);
    return "completed";
  });

  await record("component", "evidence-registry", async () => {
    const { registry, registryRepository: repository } = options;
    if (!registry || !repository || !options.getRegistryToken) return "not-configured";
    const local = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(registry);
    if (!local && !/^[a-z0-9]+\.azurecr\.io$/.test(registry)) fail("invalid-registry");
    const base = `${local ? "http" : "https"}://${registry}`;
    const form = async (path: string, values: Record<string, string>) => {
      const response = await timed(fetch(base + path, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(values).toString(), signal: AbortSignal.timeout(timeoutMs) }));
      if (!response.ok) fail(`sign-in-http-${response.status}`);
      return await response.json() as Record<string, string>;
    };
    const exchange = await form("/oauth2/exchange", { grant_type: "access_token", service: registry,
      access_token: await timed(options.getRegistryToken()), ...(options.tenantId ? { tenant: options.tenantId } : {}) });
    // A pull-scoped token is enough to prove sign-in and reachability; nothing is listed, read or written.
    const access = await form("/oauth2/token", { grant_type: "refresh_token", service: registry,
      scope: `repository:${repository}:pull`, refresh_token: exchange.refresh_token });
    const response = await timed(fetch(`${base}/v2/`, { headers: { authorization: `Bearer ${access.access_token}` }, signal: AbortSignal.timeout(timeoutMs) }));
    if (!response.ok) fail(`http-${response.status}`);
    return "completed";
  });

  // Not deployed: the X-Road adapter is a local prototype and Fabric refresh is operator-run, not scheduled.
  await record("component", "x-road", async () => "not-configured");
  await record("component", "fabric-refresh", async () => "not-configured");
  // Foundry health comes from real model-call telemetry; a synthetic model call would cost tokens. It is reported only
  // when drilled, so a drill can prove the foundry signal path to the alert.
  if (options.fault === "foundry") await record("component", "foundry", async () => "completed");

  const probeApp = options.flows && options.target && options.accessKey;
  const warmupDeadline = Date.now() + (options.warmupSeconds ?? 120) * 1000;
  let warmed = false;
  // The app's own liveness. Like the flows, it is read only when flows are probed, so a scale-to-zero app isn't woken.
  if (probeApp || options.fault === "container-app") {
    await record("component", "container-app", async () => {
      if (!probeApp) return "not-configured";
      for (;;) {
        try {
          const response = await fetch(new URL("/healthz", options.target), { redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
          await response.arrayBuffer();
          if ([502, 503, 504].includes(response.status) && Date.now() < warmupDeadline) {
            await new Promise((r) => setTimeout(r, 1_000));
            continue;
          }
          if (response.status !== 200) fail(`http-${response.status}`);
          warmed = true;
          return "completed";
        } catch (error) {
          if (error instanceof ProbeFailure) throw error;
          if (Date.now() >= warmupDeadline) fail((error as Error).name === "TimeoutError" ? "timeout" : "unreachable");
          await new Promise((r) => setTimeout(r, 1_000));
        }
      }
    });
  }

  if (probeApp) {
    for (const [name, flow] of Object.entries(FLOWS)) {
      await record("flow", name, async () => {
        // A drilled flow reads a route that doesn't exist on the real app, so the app itself answers the failure.
        const path = options.fault === name ? `/health-probe-fault/${name}` : flow.path;
        for (;;) {
          try {
            const response = await fetch(new URL(path, options.target), { redirect: "manual", signal: AbortSignal.timeout(timeoutMs),
              headers: { "x-synthetic-access-key": options.accessKey!, authorization: `Bearer ${flow.identity}` } });
            await response.arrayBuffer();
            // A scale-to-zero app answers 502-504 while its first replica starts.
            if (!warmed && [502, 503, 504].includes(response.status) && Date.now() < warmupDeadline) {
              await new Promise((r) => setTimeout(r, 1_000));
              continue;
            }
            warmed = true;
            if (response.status !== 200) fail(`http-${response.status}`);
            return "completed";
          } catch (error) {
            if (error instanceof ProbeFailure) throw error;
            if (warmed || Date.now() >= warmupDeadline) fail((error as Error).name === "TimeoutError" ? "timeout" : "unreachable");
            await new Promise((r) => setTimeout(r, 1_000));
          }
        }
      });
    }
  }
  return results;
}

async function tokenProvider(clientId: string | undefined, scope: string): Promise<() => Promise<string>> {
  const { ManagedIdentityCredential } = await import("@azure/identity");
  const credential = new ManagedIdentityCredential({ clientId: clientId ?? "" });
  return async () => {
    const token = await credential.getToken(scope);
    if (!token?.token) throw new ProbeFailure("no-token");
    return token.token;
  };
}

/** Reads the checkpoint version and the answering server, as the runtime identity. */
export function sqlReader(env: NodeJS.ProcessEnv): SqlReader {
  return async (server) => {
    const { connectSql } = await import("../storage/azure-sql.ts");
    const pool = await connectSql(env, server);
    try {
      const result = await pool.request().query<{ name: string; version: number | null }>(
        "SELECT CAST(@@SERVERNAME AS nvarchar(128)) AS name, (SELECT version FROM procurement.[checkpoint] WHERE id = 1) AS version");
      const row = result.recordset[0];
      return { server: String(row?.name ?? "").toLowerCase(), version: Number(row?.version ?? 0) };
    } finally { await pool.close(); }
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = process.env;
  const rounds = Math.min(Math.max(Number(env.HEALTH_PROBE_ROUNDS ?? 1) || 1, 1), 3);
  checkProbeOptions({ environment: env.DEPLOYMENT_ENVIRONMENT ?? "", fault: env.HEALTH_PROBE_FAULT || undefined });
  const { initializeTelemetry, signal, flushTelemetry, shutdownTelemetry } = await import("./telemetry.ts");
  await initializeTelemetry();
  const { geoPartners } = await import("../storage/azure-sql.ts");
  const options: ProbeOptions = {
    environment: env.DEPLOYMENT_ENVIRONMENT ?? "",
    target: env.PROBE_TARGET_URL, accessKey: env.SYNTHETIC_ACCESS_KEY, flows: env.HEALTH_PROBE_FLOWS === "true",
    fault: env.HEALTH_PROBE_FAULT || undefined,
    sql: env.AZURE_SQL_SERVER ? sqlReader(env) : undefined, geoPartners: geoPartners(env),
    vaultUri: env.PROBE_VAULT_URI, vaultSecret: env.PROBE_VAULT_SECRET,
    getVaultToken: env.PROBE_VAULT_URI ? await tokenProvider(env.AZURE_CLIENT_ID, "https://vault.azure.net/.default") : undefined,
    registry: env.PROBE_REGISTRY, registryRepository: env.PROBE_REGISTRY_REPOSITORY, tenantId: env.AZURE_TENANT_ID,
    getRegistryToken: env.PROBE_REGISTRY ? await tokenProvider(env.PROBE_REGISTRY_CLIENT_ID, "https://management.azure.com/.default") : undefined,
  };
  const summary: Record<string, number> = { completed: 0, failed: 0, "not-configured": 0 };
  try {
    for (let round = 0; round < rounds; round++) {
      for (const result of await runProbes(options)) {
        signal(result.kind === "component" ? "component.probe" : "flow.probe", {
          [result.kind === "component" ? "component.name" : "flow.name"]: result.name,
          "probe.outcome": result.outcome, "probe.reason": result.reason, "probe.fault": result.fault, "probe.duration_ms": result.durationMs,
        });
        summary[result.outcome]++;
        console.log(JSON.stringify({ event: "health.probe", round, ...result }));
      }
    }
    await flushTelemetry();
    // A failed probe is a health signal, not a job failure; the health model and its alerts judge it.
    console.log(JSON.stringify({ event: "health.probe.completed", rounds, fault: options.fault ?? null, ...summary }));
  } finally { await shutdownTelemetry(); }
}
