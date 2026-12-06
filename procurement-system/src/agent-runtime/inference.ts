// Inference port for government agents. Agents run in Container Apps; Azure AI Foundry supplies inference only.
// Callers depend on InferenceClient, so tests inject a fake and production injects FoundryInferenceClient.
import type { Span } from "@opentelemetry/api";
import { observeOperation, setOperationStatus } from "../monitoring/telemetry.ts";
import type { InferenceCallJournal } from "./call-journal.ts";

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

// The centrally configured deployment an agent release is pinned to. The served model name the provider reports is
// recorded separately and never treated as verified identity.
export type ModelBinding = {
  provider: string;
  deployment: string;
  modelName: string;
  modelVersion: string;
  endpointHost: string;
};

export type InferenceRequest = {
  messages: ChatMessage[];
  responseSchema?: { name: string; schema: Record<string, unknown> };
  maxOutputTokens?: number;
  timeoutMs?: number;
};

export type TokenUsage = {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  unmeasuredRetryAttempts?: number;
};

export type InferenceResult = {
  content: string;
  servedModel: string | null;
  usage: TokenUsage | null;
};

export interface InferenceClient {
  readonly binding: ModelBinding;
  /** When set, each call is journaled durably before it is made, so it is attributed to its case even after a crash. */
  readonly callJournal?: InferenceCallJournal;
  complete(request: InferenceRequest): Promise<InferenceResult>;
}

export class InferenceUnavailable extends Error {
  readonly usage: TokenUsage | null;
  readonly servedModel: string | null;
  constructor(message: string, observation?: { usage: TokenUsage | null; servedModel: string | null }) {
    super(message);
    this.name = "InferenceUnavailable";
    this.usage = observation?.usage ?? null;
    this.servedModel = observation?.servedModel ?? null;
  }
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function tokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function providerUsage(value: unknown, waits: number): TokenUsage | null {
  const usage = object(value);
  const input = usage?.prompt_tokens, output = usage?.completion_tokens;
  if (!tokenCount(input) || !tokenCount(output)) return null;
  const cached = object(usage?.prompt_tokens_details)?.cached_tokens;
  return {
    inputTokens: input, outputTokens: output,
    ...(tokenCount(cached) && cached <= input ? { cachedInputTokens: cached } : {}),
    ...(waits ? { unmeasuredRetryAttempts: waits } : {}),
  };
}

function recordUsage(span: Span | undefined, usage: TokenUsage | null): void {
  if (!usage) return;
  span?.setAttributes({
    "model.input_tokens": usage.inputTokens, "model.output_tokens": usage.outputTokens,
    ...(usage.cachedInputTokens === undefined ? {} : { "model.cached_input_tokens": usage.cachedInputTokens }),
    ...(usage.unmeasuredRetryAttempts === undefined ? {} : { "model.unmeasured_retry_attempts": usage.unmeasuredRetryAttempts }),
  });
}

export type FoundryClientOptions = {
  endpoint: string;
  deployment: string;
  modelName: string;
  modelVersion: string;
  apiVersion?: string;
  /** Reasoning models only; defaults to "none". */
  reasoningEffort?: string;
  getToken?: () => Promise<string>;
  timeoutMs?: number;
  /** Replaces the real wait for a rate limit, for tests. */
  sleep?: (ms: number) => Promise<void>;
};

export type RateLimitWaits = { maxWaits: number; maxWaitMs: number; defaultWaitMs: number; sleep?: (ms: number) => Promise<void> };

// A rate limit says nothing about the request. Wait as the provider asks, never longer than the caller allows, and
// send the same request again; after the allowed number of waits the 429 response is returned to the caller.
export async function sendWithRateLimitWaits(send: () => Promise<Response>, limits: RateLimitWaits): Promise<{ response: Response; waits: number }> {
  const sleep = limits.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let waits = 0; ; waits++) {
    const response = await send();
    if (response.status !== 429 || waits >= limits.maxWaits) return { response, waits };
    const asked = Number(response.headers.get("retry-after-ms")) || Number(response.headers.get("retry-after")) * 1000;
    await response.arrayBuffer().catch(() => undefined);
    await sleep(Math.min(limits.maxWaitMs, Number.isFinite(asked) && asked > 0 ? Math.ceil(asked) : limits.defaultWaitMs));
  }
}

export const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];
export type SamplingSettings = { temperature?: 0; reasoning_effort?: ReasoningEffort };

// GPT-5 and later, and the o-series, are reasoning models. Probed on gpt-5.4-mini 2026-03-17 (issue #207): they
// reject max_tokens, and accept temperature 0 only while reasoning is off. Reasoning is off unless configured, so the
// sampling stays deterministic-leaning as with gpt-4.1-mini; the effort is always sent so a model default cannot change it.
export function isReasoningModel(modelName: string): boolean {
  return /^(gpt-([5-9]|\d{2,})|o\d)/i.test(modelName);
}

export function samplingSettings(modelName: string, reasoningEffort?: string): SamplingSettings {
  if (!isReasoningModel(modelName)) {
    if (reasoningEffort !== undefined) throw new Error(`${modelName} does not take a reasoning effort`);
    return { temperature: 0 };
  }
  const effort = reasoningEffort ?? "none";
  if (!(REASONING_EFFORTS as readonly string[]).includes(effort)) throw new Error("Unknown reasoning effort");
  return effort === "none" ? { temperature: 0, reasoning_effort: "none" } : { reasoning_effort: effort as ReasoningEffort };
}

export function outputTokenLimit(modelName: string, maxOutputTokens?: number): Record<string, number> {
  if (!maxOutputTokens) return {};
  return isReasoningModel(modelName) ? { max_completion_tokens: maxOutputTokens } : { max_tokens: maxOutputTokens };
}

const COGNITIVE_SCOPE = "https://cognitiveservices.azure.com/.default";
const DEFAULT_API_VERSION = "2024-10-21";

export function safeEndpoint(endpoint: string): URL | null {
  try {
    const url = new URL(endpoint);
    const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost";
    return url.protocol === "https:" || (url.protocol === "http:" && loopback) ? url : null;
  } catch {
    return null;
  }
}

// Entra-only token acquisition. In Container Apps AZURE_CLIENT_ID selects the runtime user-assigned identity;
// locally DefaultAzureCredential uses the developer's Azure CLI sign-in. API keys are never used.
export function entraTokenProvider(clientId?: string, localCli?: { tenantId: string; subscription: string }): () => Promise<string> {
  let credential: { getToken(scope: string): Promise<{ token: string } | null> } | undefined;
  return async () => {
    if (!credential) {
      const identity = await import("@azure/identity");
      credential = localCli
        ? new identity.AzureCliCredential({ subscription: localCli.subscription })
        : new identity.DefaultAzureCredential(clientId ? { managedIdentityClientId: clientId } : {});
    }
    const token = await credential.getToken(COGNITIVE_SCOPE);
    if (!token?.token) throw new Error("no Entra token");
    if (localCli) {
      // Azure CLI rejects --tenant with --subscription. Select the subscription, then guard the token's
      // tenant before sending it; the Foundry endpoint still validates the token's signature and audience.
      let tenant: unknown;
      try {
        const parts = token.token.split(".");
        if (parts.length !== 3) throw new Error("opaque token");
        const claims: unknown = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
        tenant = claims && typeof claims === "object" && "tid" in claims ? claims.tid : undefined;
      } catch {
        throw new Error("Entra token tenant is unreadable");
      }
      if (typeof tenant !== "string" || tenant.toLowerCase() !== localCli.tenantId.toLowerCase()) {
        throw new Error("Entra token tenant does not match the configured tenant");
      }
    }
    return token.token;
  };
}

// Azure OpenAI-compatible chat completions on the Foundry resource. Any failure fails closed as InferenceUnavailable;
// response bodies are not echoed into errors so supplier or case content cannot leak into logs.
export class FoundryInferenceClient implements InferenceClient {
  readonly binding: ModelBinding;
  readonly #url: string;
  readonly #getToken: () => Promise<string>;
  readonly #timeoutMs: number;
  readonly #sleep: FoundryClientOptions["sleep"];
  readonly #sampling: SamplingSettings;

  constructor(options: FoundryClientOptions) {
    const url = safeEndpoint(options.endpoint);
    if (!url) throw new InferenceUnavailable("Foundry endpoint must be HTTPS");
    try {
      this.#sampling = samplingSettings(options.modelName, options.reasoningEffort);
    } catch (error) {
      throw new InferenceUnavailable(`Foundry model settings are invalid: ${(error as Error).message}`);
    }
    this.binding = {
      provider: "azure-ai-foundry", deployment: options.deployment, modelName: options.modelName,
      modelVersion: options.modelVersion, endpointHost: url.host,
    };
    const base = url.href.replace(/\/+$/, "");
    this.#url = `${base}/openai/deployments/${encodeURIComponent(options.deployment)}/chat/completions?api-version=${encodeURIComponent(options.apiVersion ?? DEFAULT_API_VERSION)}`;
    this.#getToken = options.getToken ?? entraTokenProvider();
    this.#timeoutMs = options.timeoutMs ?? 60000;
    this.#sleep = options.sleep;
  }

  async complete(request: InferenceRequest): Promise<InferenceResult> {
    return observeOperation("model.dependency", {
      "dependency.provider": "azure-ai-foundry",
      "model.name": this.binding.modelName,
      "model.version": this.binding.modelVersion,
      "dependency.outcome": "failed",
    }, async (span) => this.#complete(request, span));
  }

  async #complete(request: InferenceRequest, span?: Span): Promise<InferenceResult> {
    let token: string;
    try {
      token = await this.#getToken();
    } catch {
      throw new InferenceUnavailable("Entra token unavailable");
    }
    const body: Record<string, unknown> = {
      messages: request.messages, ...this.#sampling, ...outputTokenLimit(this.binding.modelName, request.maxOutputTokens),
    };
    if (request.responseSchema) {
      body.response_format = { type: "json_schema", json_schema: { ...request.responseSchema, strict: false } };
    }
    let response: Response;
    let waits: number;
    try {
      // An officer or supplier is waiting on this request, so a rate limit is waited out only briefly.
      let throttles = 0;
      ({ response, waits } = await sendWithRateLimitWaits(async () => {
        const reply = await fetch(this.#url, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(request.timeoutMs ?? this.#timeoutMs),
        });
        if (reply.status === 429) throttles++;
        span?.setAttributes({ "dependency.throttle_count": throttles, "dependency.http_status": reply.status });
        return reply;
      }, { maxWaits: 2, maxWaitMs: 20_000, defaultWaitMs: 5_000, sleep: this.#sleep }));
    } catch (error) {
      throw new InferenceUnavailable(`Foundry request failed: ${(error as Error).name}`);
    }
    span?.setAttribute("dependency.retry_count", waits);
    if (!response.ok) {
      let code: unknown;
      let observation: { usage: TokenUsage | null; servedModel: string | null } | undefined;
      try {
        const payload = object(await response.json());
        code = object(payload?.error)?.code;
        observation = { usage: providerUsage(payload?.usage, waits),
          servedModel: typeof payload?.model === "string" ? payload.model : null };
        recordUsage(span, observation.usage);
      } catch {
        code = undefined;
      }
      if (code === "content_filter") {
        span?.setAttribute("dependency.outcome", "refused");
        throw new InferenceUnavailable("Foundry content filter blocked the request", observation);
      }
      throw new InferenceUnavailable(`Foundry returned HTTP ${response.status}`, observation);
    }
    let payload: Record<string, unknown> | null;
    try {
      payload = object(await response.json());
    } catch {
      throw new InferenceUnavailable("Foundry returned unreadable JSON");
    }
    const usage = providerUsage(payload?.usage, waits);
    const servedModel = typeof payload?.model === "string" ? payload.model : null;
    recordUsage(span, usage);
    const choice = object(Array.isArray(payload?.choices) ? payload.choices[0] : null);
    const content = object(choice?.message)?.content;
    if (choice?.finish_reason !== "stop" || typeof content !== "string") {
      throw new InferenceUnavailable(`Foundry reply incomplete: ${String(choice?.finish_reason ?? "missing")}`, { usage, servedModel });
    }
    span?.setAttribute("dependency.outcome", "completed");
    setOperationStatus(span, false);
    return { content, servedModel, usage };
  }
}

class UnavailableInferenceClient implements InferenceClient {
  readonly binding: ModelBinding = { provider: "unconfigured", deployment: "", modelName: "", modelVersion: "", endpointHost: "" };
  readonly #reason: string;
  constructor(reason: string) {
    this.#reason = reason;
  }
  async complete(): Promise<InferenceResult> {
    throw new InferenceUnavailable(this.#reason);
  }
}

// Central SDLC configuration: the deployment and its fixed model version come from the environment of the release,
// never from the agent or the model. Incomplete or insecure configuration fails closed rather than throwing at start-up.
export function createInferenceClientFromEnv(env: Record<string, string | undefined> = process.env): InferenceClient {
  const endpoint = env.FOUNDRY_OPENAI_ENDPOINT;
  const deployment = env.FOUNDRY_MODEL_DEPLOYMENT;
  const modelName = env.FOUNDRY_MODEL_NAME;
  const modelVersion = env.FOUNDRY_MODEL_VERSION;
  if (!endpoint || !deployment || !modelName || !modelVersion) return new UnavailableInferenceClient("Foundry inference is not configured");
  if (!safeEndpoint(endpoint)) return new UnavailableInferenceClient("Foundry endpoint must be HTTPS");
  const tenantId = env.AZURE_TENANT_ID;
  const subscription = env.FOUNDRY_AZURE_SUBSCRIPTION_ID;
  const guid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
  const localCliConfigured = subscription !== undefined || (!env.AZURE_CLIENT_ID && tenantId !== undefined);
  let localCli: { tenantId: string; subscription: string } | undefined;
  if (localCliConfigured) {
    if (env.AZURE_CLIENT_ID || !tenantId || !subscription || !guid.test(tenantId) || !guid.test(subscription)) {
      return new UnavailableInferenceClient("Local Foundry CLI authentication requires valid tenant and subscription IDs and no managed identity client ID");
    }
    localCli = { tenantId, subscription };
  }
  try {
    return new FoundryInferenceClient({
      endpoint, deployment, modelName, modelVersion, apiVersion: env.FOUNDRY_API_VERSION,
      reasoningEffort: env.FOUNDRY_MODEL_REASONING_EFFORT || undefined,
      getToken: entraTokenProvider(env.AZURE_CLIENT_ID, localCli),
    });
  } catch (error) {
    return new UnavailableInferenceClient((error as Error).message);
  }
}
