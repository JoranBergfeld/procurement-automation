import { entraTokenProvider, safeEndpoint, samplingSettings, sendWithRateLimitWaits, type SamplingSettings } from "../agent-runtime/inference.ts";
import { ModelRefused, ModelUnavailable, type ChatMessage, type ChatReply, type ToolChatModel } from "./actors.ts";

export type FoundryToolChatOptions = {
  endpoint: string; deployment: string; modelName: string; modelVersion: string; apiVersion?: string; reasoningEffort?: string;
  getToken: () => Promise<string>; timeoutMs?: number;
  /** Replaces the real wait for a rate limit, for tests. */
  sleep?: (ms: number) => Promise<void>;
};

// Azure OpenAI-compatible chat completions with tools on the Foundry resource, Entra-only. Response bodies are not
// echoed into errors, so page or offer content cannot leak into job logs.
export class FoundryToolChat implements ToolChatModel {
  readonly #options: FoundryToolChatOptions;
  readonly #url: string;
  readonly #host: string;
  readonly #sampling: SamplingSettings;
  constructor(options: FoundryToolChatOptions) {
    const url = safeEndpoint(options.endpoint);
    if (!url) throw new Error("Model endpoint must be HTTPS");
    this.#sampling = samplingSettings(options.modelName, options.reasoningEffort);
    this.#options = options;
    this.#host = url.host;
    this.#url = `${url.href.replace(/\/+$/, "")}/openai/deployments/${encodeURIComponent(options.deployment)}/chat/completions` +
      `?api-version=${encodeURIComponent(options.apiVersion ?? "2024-10-21")}`;
  }
  describe() {
    return { provider: "azure-ai-foundry", name: this.#options.modelName, version: this.#options.modelVersion,
      deployment: this.#options.deployment, endpoint_host: this.#host, settings: { ...this.#sampling, tool_choice: "auto" } };
  }
  async complete(messages: ChatMessage[], tools: unknown[]): Promise<ChatReply> {
    let token: string;
    try { token = await this.#options.getToken(); } catch { throw new ModelUnavailable("Entra token unavailable"); }
    let response: Response;
    let waits: number;
    try {
      // Nobody is waiting on a synthetic actor, so it is patient: a rate limit says nothing about the product.
      ({ response, waits } = await sendWithRateLimitWaits(() => fetch(this.#url, {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ messages, tools, tool_choice: "auto", ...this.#sampling }),
        signal: AbortSignal.timeout(this.#options.timeoutMs ?? 90_000),
      }), { maxWaits: 10, maxWaitMs: 60_000, defaultWaitMs: 20_000, sleep: this.#options.sleep }));
    } catch (error) {
      // The error name and the socket error code say what failed without echoing any content.
      const code = ((error as Error).cause as { code?: unknown } | undefined)?.code;
      throw new ModelUnavailable(`request failed: ${(error as Error).name}${typeof code === "string" ? ` (${code})` : ""}`);
    }
    if (!response.ok) {
      let code: unknown;
      try { code = ((await response.json()) as any)?.error?.code; } catch { code = undefined; }
      if (code === "content_filter") throw new ModelRefused("content filter");
      throw new ModelUnavailable(`HTTP ${response.status}${waits ? ` after ${waits} rate-limit waits` : ""}`);
    }
    let payload: any;
    try { payload = await response.json(); } catch { throw new ModelUnavailable("unreadable reply"); }
    const message = payload?.choices?.[0]?.message;
    if (!message || typeof message !== "object") throw new ModelUnavailable("reply has no message");
    return { message: { role: "assistant", content: message.content ?? null, tool_calls: message.tool_calls },
      usage: payload.usage, model: typeof payload.model === "string" ? payload.model : undefined, throttled_waits: waits };
  }
}

const GUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

/** Managed identity in Azure (AZURE_CLIENT_ID); the developer's Azure CLI sign-in locally, scoped to one tenant and subscription. */
export function createModelFromEnv(env: Record<string, string | undefined>): ToolChatModel | null {
  const endpoint = env.CAMPAIGN_MODEL_ENDPOINT;
  const deployment = env.CAMPAIGN_MODEL_DEPLOYMENT;
  const modelName = env.CAMPAIGN_MODEL_NAME;
  const modelVersion = env.CAMPAIGN_MODEL_VERSION;
  if (!endpoint || !deployment || !modelName || !modelVersion) return null;
  const tenantId = env.AZURE_TENANT_ID;
  const subscription = env.FOUNDRY_AZURE_SUBSCRIPTION_ID;
  let getToken: () => Promise<string>;
  if (env.AZURE_CLIENT_ID) getToken = entraTokenProvider(env.AZURE_CLIENT_ID);
  else if (tenantId && subscription && GUID.test(tenantId) && GUID.test(subscription)) getToken = entraTokenProvider(undefined, { tenantId, subscription });
  else return null;
  return new FoundryToolChat({ endpoint, deployment, modelName, modelVersion, apiVersion: env.CAMPAIGN_MODEL_API_VERSION,
    reasoningEffort: env.CAMPAIGN_MODEL_REASONING_EFFORT || undefined, getToken });
}

/** Entra token for Azure Resource Manager, which the evidence registry exchanges for a registry token. */
export function registryTokenProvider(env: Record<string, string | undefined>): () => Promise<string> {
  let credential: { getToken(scope: string): Promise<{ token: string } | null> } | undefined;
  return async () => {
    if (!credential) {
      const identity = await import("@azure/identity");
      credential = env.AZURE_CLIENT_ID ? new identity.DefaultAzureCredential({ managedIdentityClientId: env.AZURE_CLIENT_ID })
        : new identity.AzureCliCredential(env.FOUNDRY_AZURE_SUBSCRIPTION_ID ? { subscription: env.FOUNDRY_AZURE_SUBSCRIPTION_ID } : {});
    }
    const token = await credential.getToken("https://management.azure.com/.default");
    if (!token?.token) throw new Error("no Entra token for the evidence registry");
    return token.token;
  };
}
