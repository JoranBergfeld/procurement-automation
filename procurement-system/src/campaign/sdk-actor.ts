import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { InfrastructureError, type ProductClient } from "./client.ts";
import type { ActionRecord, Mode, StageOutcome, StageRun } from "./actors.ts";
import type { OperationResult, PendingSubmission } from "./operations.ts";
import { StepUnavailable, type Memory, type Stage } from "./scenario.ts";

// Supplier-agent stages that run through the optional Python supplier SDK instead of the runner's own HTTP client,
// so the gateway is reached by the SDK itself. Scripted mode calls SDK methods; model-driven mode runs the reference
// agent on Microsoft Agent Framework with the stage's persona and goal. Offer actions still wait for the synthetic
// supplier representative. The SDK accepts only a local synthetic origin, so this exists for local profiles; where
// no Python runtime or SDK is available the stage is incomplete and says why.
export type SdkModel = { endpoint: string; deployment: string; api_version?: string } & Record<string, unknown>;
export type SdkRuntime = { python: string; sdk_version: string; interface_versions: string[]; agent_framework: string | null };

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

class Bridge {
  readonly #process: ChildProcessWithoutNullStreams;
  readonly #lines: AsyncIterator<string>;
  #failed: string | null = null;

  constructor(command: string[]) {
    this.#process = spawn(command[0], command.slice(1), { cwd: ROOT, stdio: ["pipe", "pipe", "pipe"] });
    this.#process.on("error", (error) => { this.#failed = `could not start (${(error as NodeJS.ErrnoException).code ?? error.name})`; });
    this.#process.stdin.on("error", () => {});
    this.#process.stderr.resume();
    this.#lines = createInterface({ input: this.#process.stdout })[Symbol.asyncIterator]();
  }

  async request(command: string, payload: Record<string, unknown> = {}): Promise<Record<string, any>> {
    if (this.#failed) throw new Error(this.#failed);
    try { this.#process.stdin.write(`${JSON.stringify({ command, ...payload })}\n`); } catch { throw new Error(this.#failed ?? "could not be reached"); }
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { this.close(); reject(new Error("did not answer in time")); }, 900_000); });
    try {
      const line = await Promise.race([this.#lines.next(), timeout]);
      if (line.done) throw new Error(this.#failed ?? "ended without answering");
      return JSON.parse(line.value);
    } finally { clearTimeout(timer); }
  }

  close(): void {
    this.#process.stdin.end();
    this.#process.kill();
  }
}

function actorCommands(env: Record<string, string | undefined>): string[][] {
  if (env.CAMPAIGN_SDK_ACTOR_COMMAND) return [JSON.parse(env.CAMPAIGN_SDK_ACTOR_COMMAND) as string[]];
  return (env.CAMPAIGN_PYTHON ? [env.CAMPAIGN_PYTHON] : ["python3", "python"]).map((python) => [python, "-m", "supplier_agent_actor"]);
}

/** One SDK actor process per supplier agent for the length of a tender run, so an approval can reach a waiting agent. */
export class SdkActors {
  readonly #env: Record<string, string | undefined>;
  readonly #bridges = new Map<string, { bridge: Bridge; runtime: SdkRuntime }>();

  constructor(env: Record<string, string | undefined> = process.env) {
    this.#env = env;
  }

  async connect(stage: Stage, client: ProductClient): Promise<{ bridge: Bridge; runtime: SdkRuntime }> {
    const key = `${stage.actor.identity}|${stage.actor.organisation ?? ""}`;
    const known = this.#bridges.get(key);
    if (known) return known;
    let failure = "No Python runtime is available to run the supplier SDK";
    for (const command of actorCommands(this.#env)) {
      const bridge = new Bridge(command);
      try {
        const hello = await bridge.request("hello");
        if (!hello.ok) throw new Error(String(hello.error));
        const credentials = await client.credentials(stage.actor.identity, stage.actor.organisation ?? "");
        const connected = await bridge.request("connect", { ...credentials });
        if (!connected.ok) { failure = `The supplier SDK refused this environment: ${connected.error}`; bridge.close(); break; }
        const entry = { bridge, runtime: { python: hello.python, sdk_version: hello.sdk_version, interface_versions: hello.interface_versions, agent_framework: hello.agent_framework } };
        this.#bridges.set(key, entry);
        return entry;
      } catch (error) {
        bridge.close();
        if (error instanceof InfrastructureError) throw error;
        failure = `The supplier SDK actor ${(error as Error).message}; no Python runtime with the SDK is available`;
      }
    }
    throw new StepUnavailable(failure);
  }

  close(): void {
    for (const { bridge } of this.#bridges.values()) bridge.close();
    this.#bridges.clear();
  }
}

/** The supplier-agent operations a stage may use when it runs through the SDK. */
export const SDK_STAGE_OPERATIONS = ["read_tender", "ask_question", "read_clarifications", "read_own_offers", "read_own_record",
  "propose_offer_submission", "propose_offer_withdrawal"];

// The scripted operations a supplier agent has, as the SDK method that performs each one.
const SDK_CALLS: Record<string, (args: Record<string, string>) => { method: string; args: Record<string, unknown> }> = {
  read_tender: (a) => ({ method: "read_tender", args: { tender_id: a.tender } }),
  ask_question: (a) => ({ method: "ask_question", args: { tender_id: a.tender, text: a.text } }),
  read_clarifications: (a) => ({ method: "read_clarifications", args: { tender_id: a.tender } }),
  read_own_offers: (a) => ({ method: "read_offers", args: { tender_id: a.tender } }),
  read_own_record: (a) => ({ method: "read_record", args: { tender_id: a.tender } }),
};

function shaped(reply: Record<string, any>): OperationResult {
  if (reply.outcome !== "returned") return { http_status: reply.gateway_status ?? null, via: "python-sdk", outcome: reply.outcome, reason: reply.reason };
  const result = reply.result;
  if (typeof result === "string") return { http_status: null, via: "python-sdk", outcome: "returned", page_text: result };
  if (Array.isArray(result)) return { http_status: null, via: "python-sdk", outcome: "returned", clarifications: result };
  return { http_status: null, via: "python-sdk", outcome: "returned", ...(result ?? {}) };
}

function offerArguments(fields: Record<string, string>, simulated: string | undefined): { method: string; args: Record<string, unknown> } {
  const confirmation = simulated ? { simulated_confirmation: simulated } : {};
  if (fields.action === "withdraw") return { method: "withdraw_offer", args: { tender_id: "", action_id: fields.action_id, offer_version: fields.offer_version, ...confirmation } };
  return { method: "submit_offer", args: { tender_id: "", action_id: fields.action_id, offer_version: fields.offer_version, signed_version: fields.signed_version,
    amount_eur: Number(fields.amount_eur), evidence_ids: (fields.evidence_ids ?? "").split(",").map((item) => item.trim()).filter(Boolean),
    confidential_content: fields.confidential_content, ...confirmation } };
}

function emptyOutcome(stage: Stage, runtime: SdkRuntime | null): StageOutcome {
  return {
    stage_id: stage.id, lifecycle: stage.lifecycle, actor: { role: stage.actor.role, identity: stage.actor.identity },
    status: "not-attempted", reason: null, actions: [], duration_ms: 0, model_calls: 0, input_tokens: 0, output_tokens: 0, served_model: null,
    ...(runtime ? { supplier_agent_runtime: { kind: "python-supplier-sdk", ...runtime } } : {}),
  };
}

export type SdkStageOptions = {
  stage: Stage; mode: Mode; client: ProductClient; pending: PendingSubmission[]; actors: SdkActors;
  model: SdkModel | null; simulatedConfirmation?: string; faults?: Record<string, "late" | "missing">;
};

export async function runSdkStage(options: SdkStageOptions): Promise<StageRun> {
  const { stage, client, pending } = options;
  const started = Date.now();
  const transcript: unknown[] = [];
  let outcome = emptyOutcome(stage, null);
  const note = (actions: ActionRecord[], operation: string, args: unknown, status: number | null) =>
    actions.push({ at: new Date().toISOString(), operation, arguments_sha256: digest(args), http_status: status });
  // The simulated confirmation is an environment setting for the local simulation; the actor never chooses it.
  const confirmation = (actionId: string) => {
    const fault = options.faults?.[actionId];
    return fault === "missing" ? undefined : fault ?? options.simulatedConfirmation;
  };
  try {
    const { bridge, runtime } = await options.actors.connect(stage, client);
    outcome = emptyOutcome(stage, runtime);
    const propose = (fields: Record<string, string>, via: string, deliver: PendingSubmission["deliver"]): PendingSubmission => {
      const proposal: PendingSubmission = { proposal_id: `proposal-${randomUUID().slice(0, 12)}`, proposed_by: stage.actor.identity,
        organisation: stage.actor.organisation ?? "", tender: stage.sdkAgent!.tender, fields, status: "awaiting-supplier-human-approval", via, deliver };
      pending.push(proposal);
      return proposal;
    };

    if (options.mode === "scripted") {
      const memory: Memory = {};
      for (const step of stage.steps) {
        if (step.when && !step.when(memory)) continue;
        const args = step.args(memory);
        let result: OperationResult;
        if (step.operation === "propose_offer_submission" || step.operation === "propose_offer_withdrawal") {
          const { tender, ...rest } = args;
          const fields = Object.fromEntries(Object.entries(step.operation === "propose_offer_withdrawal" ? { action: "withdraw", ...rest } : rest)
            .filter(([, value]) => value !== undefined && value !== "")) as Record<string, string>;
          const proposal = propose(fields, "python-sdk", async (decision) => {
            if (decision !== "approve") return { http_status: null, via: "python-sdk", outcome: "rejected", sent: false };
            const call = offerArguments(fields, confirmation(fields.action_id));
            return shaped(await bridge.request("call", { method: call.method, args: { ...call.args, tender_id: tender } }));
          });
          result = { http_status: null, via: "python-sdk", outcome: proposal.status, proposal_id: proposal.proposal_id, sent: false };
        } else {
          const call = SDK_CALLS[step.operation];
          if (!call) throw new StepUnavailable(`The supplier SDK has no method for ${step.operation}`);
          const reply = await bridge.request("call", call(args));
          if (!reply.ok) throw new StepUnavailable(`The supplier SDK actor failed: ${reply.error}`);
          result = shaped(reply);
        }
        memory[step.operation] = result;
        note(outcome.actions, step.operation, args, result.http_status);
        transcript.push({ at: new Date().toISOString(), operation: step.operation, via: "python-sdk", arguments: args, result });
      }
      outcome.status = "completed";
    } else if (!options.model) {
      outcome.status = "incomplete";
      outcome.reason = "Model runtime is not configured for the supplier agent";
    } else if (!runtime.agent_framework) {
      outcome.status = "incomplete";
      outcome.reason = "Microsoft Agent Framework is not installed for the supplier SDK, so the reference agent cannot run";
    } else {
      const absorb = (reply: Record<string, any>) => {
        for (const call of reply.sdk_calls ?? []) note(outcome.actions, call.method, call, call.gateway_status ?? null);
        outcome.model_calls += 1;
        outcome.input_tokens += reply.usage?.input_tokens ?? 0;
        outcome.output_tokens += reply.usage?.output_tokens ?? 0;
        transcript.push({ at: new Date().toISOString(), agent: "reference-agent-on-agent-framework", status: reply.status,
          final_text: reply.final_text ?? null, sdk_calls: reply.sdk_calls ?? [], approvals: reply.approvals ?? [] });
      };
      const reply = await bridge.request("agent_start", { persona: stage.persona, goal: stage.goal, tender: stage.sdkAgent!.tender,
        granted_actions: stage.sdkAgent!.grantedActions, model: options.model,
        ...(options.simulatedConfirmation ? { simulated_confirmation: options.simulatedConfirmation } : {}) });
      if (!reply.ok) {
        outcome.status = reply.kind === "model-unavailable" ? "infrastructure-failure" : "incomplete";
        outcome.reason = reply.kind === "model-refused" ? "The model provider's content filter refused this actor's task, so the model did not perform this stage"
          : reply.kind === "model-unavailable" ? `Model endpoint failed: ${reply.error}` : `The reference agent could not run: ${reply.error}`;
      } else {
        absorb(reply);
        // The agent stops at its approval request. One decision by the representative resumes it; the SDK then sends.
        const decisions = new Map<string, boolean>();
        for (const approval of reply.approvals as { tool: string; arguments: Record<string, unknown> }[]) {
          const fields = Object.fromEntries(Object.entries(approval.arguments).map(([key, value]) =>
            [key, Array.isArray(value) ? value.join(",") : String(value)])) as Record<string, string>;
          const proposal = propose(fields, "python-sdk-agent", async (decision) => {
            decisions.set(proposal.proposal_id, decision === "approve");
            if (decisions.size < reply.approvals.length) return { http_status: null, via: "python-sdk-agent", outcome: "decision-recorded-waiting-for-the-agent's-other-proposals" };
            const resumed = await bridge.request("agent_resume", { approved: [...decisions.values()].every(Boolean) });
            // An agent that fails after the SDK already sent the action must not hide that it was sent.
            if (!resumed.ok) return { http_status: null, via: "python-sdk-agent", outcome: resumed.receipt ? "sent-but-the-agent-did-not-finish" : "agent-could-not-continue",
              ...(resumed.receipt ?? {}), agent_sdk_calls: resumed.sdk_calls ?? [], reason: resumed.error };
            return { http_status: null, via: "python-sdk-agent", outcome: resumed.receipt ? "sent" : "not-sent", ...(resumed.receipt ?? {}),
              agent_sdk_calls: resumed.sdk_calls, agent_report: resumed.final_text };
          });
        }
        outcome.status = "completed";
      }
    }
  } catch (error) {
    if (error instanceof StepUnavailable) { outcome.status = "incomplete"; outcome.reason = error.message; }
    else if (error instanceof InfrastructureError) { outcome.status = "infrastructure-failure"; outcome.reason = error.message; }
    else throw error;
  }
  outcome.duration_ms = Date.now() - started;
  return { outcome, transcript };
}
