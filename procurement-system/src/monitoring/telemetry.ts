import type { Span, Attributes, Tracer } from "@opentelemetry/api";
import type { NodeTracerProvider, SpanExporter } from "@opentelemetry/sdk-trace-node";
import type { IncomingMessage, ServerResponse } from "node:http";

let otel: typeof import("@opentelemetry/api") | undefined;
let tracer: Tracer | undefined;
let provider: NodeTracerProvider | undefined;
let heartbeat: NodeJS.Timeout | undefined;

// No automatic HTTP, console, exception, database or generative-AI instrumentation:
// telemetry is constructed here from a closed operational vocabulary, never business payloads.
export async function configureTelemetry(exporter: SpanExporter, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  if (provider) throw new Error("Operational telemetry is already configured");
  if (env.MONITORING_DRILL === "true" && env.DEPLOYMENT_ENVIRONMENT !== "test") throw new Error("Monitoring drills are test-only");
  // The isolated seeded lane has only source and Node built-ins. Unconfigured execution must not load an SDK.
  otel = await import("@opentelemetry/api");
  const { NodeTracerProvider, BatchSpanProcessor } = await import("@opentelemetry/sdk-trace-node");
  const { resourceFromAttributes } = await import("@opentelemetry/resources");
  otel.diag.setLogger({
    error: () => console.error(JSON.stringify({ event: "monitoring.sdk.failed" })),
    warn: () => console.error(JSON.stringify({ event: "monitoring.sdk.warning" })),
    info: () => {}, debug: () => {}, verbose: () => {},
  });
  const observed: SpanExporter = {
    export(spans, callback) {
      exporter.export(spans, (result) => {
        if (result.code !== 0) console.error(JSON.stringify({ event: "monitoring.export.failed", retryBusinessOperation: false }));
        callback(result);
      });
    },
    shutdown: () => exporter.shutdown(),
  };
  provider = new NodeTracerProvider({
    resource: resourceFromAttributes({ "service.name": "procurement-workspace" }),
    spanProcessors: [new BatchSpanProcessor(observed, { maxQueueSize: 2048, scheduledDelayMillis: 5000 })],
  });
  provider.register();
  tracer = otel.trace.getTracer("procurement-operational", "1");
  drill = env.MONITORING_DRILL === "true";
  deployment = {
    environment: ["test", "qualification", "prod-sim"].includes(env.DEPLOYMENT_ENVIRONMENT ?? "") ? env.DEPLOYMENT_ENVIRONMENT! : "local",
    region: ["swedencentral", "francecentral"].includes(env.DEPLOYMENT_REGION ?? "") ? env.DEPLOYMENT_REGION! : "local",
    release: env.RELEASE_IMAGE?.match(/@sha256:([a-f0-9]{64})$/)?.[1] ?? "local",
    version: /^[a-f0-9]{40,64}$/.test(env.AGENT_VERSION ?? "") ? env.AGENT_VERSION! : "local",
  };
}

let deployment = { environment: "local", region: "local", release: "local", version: "local" };
let drill = false;
export function operationalAttributes(): Attributes {
  return {
    "deployment.environment": deployment.environment, "deployment.region": deployment.region,
    "release.digest": deployment.release, "release.version": deployment.version,
    "monitoring.drill": drill,
  };
}

export async function initializeTelemetry(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  if (!env.APPLICATIONINSIGHTS_CONNECTION_STRING) {
    if (env.SYNTHETIC_PRIVATE_DEPLOYMENT) throw new Error("Deployed workload requires Application Insights configuration");
    return;
  }
  if (!env.AZURE_CLIENT_ID) throw new Error("Telemetry ingestion requires a managed identity client ID");
  const { AzureMonitorTraceExporter } = await import("@azure/monitor-opentelemetry-exporter");
  const { ManagedIdentityCredential } = await import("@azure/identity");
  const exporter = new AzureMonitorTraceExporter({
    connectionString: env.APPLICATIONINSIGHTS_CONNECTION_STRING,
    credential: new ManagedIdentityCredential({ clientId: env.AZURE_CLIENT_ID }),
    // No disk cache containing operational IDs. Export failure is explicit; business operations aren't retried.
    disableOfflineStorage: true,
  });
  await configureTelemetry(exporter, env);
}

export function signal(name: "workload.heartbeat" | "agent.started" | "agent.timeout" | "monitoring.drill" | "component.probe" | "flow.probe" | "cost.daily" | "cost.collection.failed" | "inference.capture_lost", attributes: Attributes = {}): void {
  if (!tracer) return;
  const span = tracer.startSpan(name, { attributes: { ...operationalAttributes(), ...attributes } });
  span.end();
}

export function startHeartbeat(): void {
  signal("workload.heartbeat");
  heartbeat = setInterval(() => signal("workload.heartbeat"), 60_000);
  heartbeat.unref();
}

export async function flushTelemetry(): Promise<void> {
  await provider?.forceFlush();
}

export async function shutdownTelemetry(): Promise<void> {
  if (heartbeat) clearInterval(heartbeat);
  await provider?.shutdown();
}

const agents = new Set(["requirement-structuring", "evaluation", "audit-transparency", "buyer-clarification", "buyer-negotiation"]);
export function agentLabel(id: string): string { return agents.has(id) ? id : "other"; }

const routes = new Set(["healthz", "deployment", "workspace", "cases", "agent", "agents", "gateway", "login", "logout", "campaign", "api"]);
export function requestLabel(req: Pick<IncomingMessage, "url" | "method">): string {
  const method = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].includes(req.method ?? "") ? req.method! : "OTHER";
  // Only a known top-level category; never retain query strings, case IDs, credentials, hostnames or headers.
  const first = (req.url ?? "").split("?")[0].split("/")[1];
  return `${method} /${routes.has(first) ? first : "other"}`;
}

export function observeRequest(req: IncomingMessage, res: ServerResponse, handler: () => void): void {
  if (!otel || !tracer) return handler();
  const { context, ROOT_CONTEXT, SpanKind, SpanStatusCode } = otel;
  const configuredTracer = tracer;
  // A root context prevents arbitrary caller-supplied trace identifiers entering the monitoring store.
  context.with(ROOT_CONTEXT, () => configuredTracer.startActiveSpan(requestLabel(req), {
    kind: SpanKind.SERVER, attributes: operationalAttributes(),
  }, (span) => {
    let ended = false;
    const end = (aborted: boolean) => {
      if (ended) return;
      ended = true;
      const failed = aborted || res.statusCode >= 500;
      span.setAttributes({ "http.response.status_code": res.statusCode, "request.outcome": failed ? "failed" : "completed" });
      span.setStatus({ code: failed ? SpanStatusCode.ERROR : SpanStatusCode.OK });
      span.end();
    };
    res.once("finish", () => end(false));
    res.once("close", () => end(!res.writableFinished));
    try { handler(); } catch (error) { end(true); throw error; }
  }));
}

export function setOperationStatus(span: Span | undefined, failed: boolean): void {
  if (otel && span) span.setStatus({ code: failed ? otel.SpanStatusCode.ERROR : otel.SpanStatusCode.OK });
}

export async function observeOperation<T>(name: "agent.run" | "model.dependency", attributes: Attributes, operation: (span?: Span) => Promise<T>): Promise<T> {
  if (!otel || !tracer) return operation();
  const { SpanKind, SpanStatusCode } = otel;
  return tracer.startActiveSpan(name, {
    kind: name === "model.dependency" ? SpanKind.CLIENT : SpanKind.INTERNAL,
    attributes: { ...operationalAttributes(), ...attributes },
  }, async (span) => {
    try { return await operation(span); }
    catch (error) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      // Exception messages/stacks may contain business content: only a fixed outcome is exported.
      span.setAttribute("operation.outcome", "failed");
      throw error;
    } finally { span.end(); }
  });
}
