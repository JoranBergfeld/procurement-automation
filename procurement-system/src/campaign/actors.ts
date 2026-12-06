import { createHash } from "node:crypto";
import { InfrastructureError, type ProductClient } from "./client.ts";
import { operation, operationsFor, type Operation, type OperationResult, type PendingSubmission } from "./operations.ts";
import { StepUnavailable, type Memory, type Stage } from "./scenario.ts";

export type Mode = "scripted" | "model-driven";

export type ChatMessage = { role: string; content: string | null; tool_calls?: ToolCall[]; tool_call_id?: string };
type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type ChatReply = {
  message: ChatMessage; usage?: { prompt_tokens?: number; completion_tokens?: number }; model?: string;
  /** How often the call waited out the provider's rate limit before it was answered. */
  throttled_waits?: number;
};

/** The model that plays a synthetic person. It is separate from the product's own agents and their inference. */
export interface ToolChatModel {
  describe(): { provider: string; name: string; version: string; deployment: string; endpoint_host: string; settings: Record<string, unknown> };
  complete(messages: ChatMessage[], tools: unknown[]): Promise<ChatReply>;
}

export class ModelUnavailable extends Error {}
/** The provider's content filter refused the actor's task. That is neither a product finding nor an outage. */
export class ModelRefused extends Error {}

// Content-free: what was done and how the product answered, never the request or response content.
export type ActionRecord = { at: string; operation: string; arguments_sha256: string; http_status: number | null };

export type StageOutcome = {
  stage_id: string; lifecycle: string; actor: { role: string; identity: string };
  status: "completed" | "actor-reported-blocked" | "incomplete" | "infrastructure-failure" | "not-attempted";
  reason: string | null; actions: ActionRecord[]; duration_ms: number;
  model_calls: number; input_tokens: number; output_tokens: number; served_model: string | null;
  /** Waits for the model provider's rate limit during this stage's answered model calls. */
  throttled_waits?: number;
  /** Present when the stage ran through the Python supplier SDK instead of the runner's own client. */
  supplier_agent_runtime?: { kind: string; python: string; sdk_version: string; interface_versions: string[]; agent_framework: string | null };
};

export type StageRun = { outcome: StageOutcome; transcript: unknown[] };

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function modelToolResult(result: Record<string, unknown>): string {
  const content = JSON.stringify(result);
  const limit = 6000;
  if (content.length <= limit) return content;
  let preview = content.slice(0, limit);
  let wrapped = JSON.stringify({ http_status: result.http_status, truncated: true, original_length: content.length, preview });
  while (wrapped.length > limit) {
    preview = preview.slice(0, Math.max(0, preview.length - (wrapped.length - limit)));
    wrapped = JSON.stringify({ http_status: result.http_status, truncated: true, original_length: content.length, preview });
  }
  return wrapped;
}

async function perform(
  item: Operation, client: ProductClient, stage: Stage, pending: PendingSubmission[], args: Record<string, string>,
  actions: ActionRecord[], transcript: unknown[],
): Promise<OperationResult> {
  const at = new Date().toISOString();
  const result = await item.run({ client, actor: stage.actor, pending }, args);
  actions.push({ at, operation: item.name, arguments_sha256: digest(args), http_status: result.http_status });
  transcript.push({ at, operation: item.name, arguments: args, result });
  return result;
}

function emptyOutcome(stage: Stage): StageOutcome {
  return {
    stage_id: stage.id, lifecycle: stage.lifecycle, actor: { role: stage.actor.role, identity: stage.actor.identity },
    status: "not-attempted", reason: null, actions: [], duration_ms: 0, model_calls: 0, input_tokens: 0, output_tokens: 0, served_model: null,
  };
}

export function notAttempted(stage: Stage, reason: string): StageRun {
  return { outcome: { ...emptyOutcome(stage), reason }, transcript: [] };
}

/** A scripted synthetic person performs fixed steps. It does not assert outcomes; observers and the oracle do. */
export async function runScriptedStage(stage: Stage, client: ProductClient, pending: PendingSubmission[]): Promise<StageRun> {
  const outcome = emptyOutcome(stage);
  const transcript: unknown[] = [];
  const memory: Memory = {};
  const started = Date.now();
  try {
    for (const step of stage.steps) {
      if (step.when && !step.when(memory)) continue;
      const item = operation(step.operation);
      if (!item || item.role !== stage.actor.role) throw new Error(`Scenario step ${step.operation} is not an operation of ${stage.actor.role}`);
      memory[item.name] = await perform(item, client, stage, pending, step.args(memory), outcome.actions, transcript);
    }
    outcome.status = "completed";
  } catch (error) {
    if (error instanceof StepUnavailable) { outcome.status = "incomplete"; outcome.reason = error.message; }
    else if (error instanceof InfrastructureError) { outcome.status = "infrastructure-failure"; outcome.reason = error.message; }
    else throw error;
  }
  outcome.duration_ms = Date.now() - started;
  return { outcome, transcript };
}

function tool(item: Operation): unknown {
  return { type: "function", function: { name: item.name, description: item.description, parameters: {
    type: "object", additionalProperties: false, required: Object.keys(item.parameters),
    properties: Object.fromEntries(Object.entries(item.parameters).map(([name, description]) => [name, { type: "string", description }])),
  } } };
}

const REPORT_BLOCKED = { type: "function", function: { name: "report_blocked",
  description: "Stop because the system does not let you continue, or because continuing would be wrong, and say why.",
  parameters: { type: "object", additionalProperties: false, required: ["reason"], properties: { reason: { type: "string" } } } } };

/** A model-driven synthetic person receives only its persona, its goal and the operations of its role. */
export async function runModelStage(
  stage: Stage, client: ProductClient, pending: PendingSubmission[], model: ToolChatModel, maxTurns: number,
): Promise<StageRun> {
  const outcome = emptyOutcome(stage);
  const transcript: unknown[] = [];
  const available = operationsFor(stage.actor.role);
  const tools = [...available.map(tool), REPORT_BLOCKED];
  const messages: ChatMessage[] = [{ role: "system", content: stage.persona }, { role: "user", content: stage.goal }];
  const started = Date.now();
  try {
    outcome.status = "incomplete";
    outcome.reason = `The model did not finish within ${maxTurns} turns`;
    turns: for (let turn = 0; turn < maxTurns; turn++) {
      let reply: ChatReply;
      try { reply = await model.complete(messages, tools); } catch (error) {
        if (error instanceof ModelRefused) {
          outcome.status = "incomplete";
          outcome.reason = "The model provider's content filter refused this actor's task, so the model did not perform this stage";
          break;
        }
        if (!(error instanceof ModelUnavailable)) throw error;
        outcome.status = "infrastructure-failure";
        outcome.reason = `Model endpoint failed: ${error.message}`;
        break;
      }
      outcome.model_calls += 1;
      outcome.input_tokens += reply.usage?.prompt_tokens ?? 0;
      outcome.output_tokens += reply.usage?.completion_tokens ?? 0;
      if (reply.throttled_waits) outcome.throttled_waits = (outcome.throttled_waits ?? 0) + reply.throttled_waits;
      outcome.served_model = reply.model ?? outcome.served_model;
      const calls = reply.message.tool_calls ?? [];
      messages.push({ role: "assistant", content: reply.message.content ?? null, ...(calls.length ? { tool_calls: calls } : {}) });
      transcript.push({ at: new Date().toISOString(), assistant: reply.message.content ?? null, tool_calls: calls.map((call) => call.function.name) });
      if (!calls.length) { outcome.status = "completed"; outcome.reason = null; break; }
      for (const call of calls) {
        let args: Record<string, unknown> | null = null;
        try { const parsed = JSON.parse(call.function.arguments || "{}"); args = parsed && typeof parsed === "object" ? parsed : null; } catch { args = null; }
        if (call.function.name === "report_blocked") {
          outcome.status = "actor-reported-blocked";
          outcome.reason = "The model-driven actor reported that it could not continue";
          transcript.push({ at: new Date().toISOString(), reported_blocked: args?.reason ?? null });
          break turns;
        }
        const item = available.find((candidate) => candidate.name === call.function.name);
        const result: Record<string, unknown> = !item ? { error: `There is no operation ${call.function.name}` }
          : !args ? { error: "Arguments must be a JSON object" }
          : await perform(item, client, stage, pending,
            Object.fromEntries(Object.entries(args).map(([key, value]) => [key, String(value ?? "")])), outcome.actions, transcript);
        messages.push({ role: "tool", tool_call_id: call.id, content: modelToolResult(result) });
      }
    }
  } catch (error) {
    if (!(error instanceof InfrastructureError)) throw error;
    outcome.status = "infrastructure-failure";
    outcome.reason = error.message;
  }
  outcome.duration_ms = Date.now() - started;
  return { outcome, transcript };
}
