import { once } from "node:events";
import { createOfficerServer } from "../../src/officer-workspace/server.ts";
import { openLocalWorkspace } from "../../src/storage/workspace.ts";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { operation } from "../../src/campaign/operations.ts";

const binding = { provider: "azure-ai-foundry", deployment: "fake", modelName: "fake", modelVersion: "1", endpointHost: "fake.invalid" };
const input = (request) => JSON.parse(request.messages[1].content.split("\n").slice(1, -1).join("\n"));

// The Evaluation agent's two tasks, answered the way a compliant model would. `assessment` and the uncertainty
// lists let a test make the agent unsure, as the live model often is about the seeded review fixture.
export function evaluationReply(request, { assessment = "completed", uncertainties = [], comparisonUncertainties = [] } = {}) {
  const value = input(request);
  if (value.comparisonId) return { comparisonId: value.comparisonId, criteriaVersion: value.criteriaVersion, uncertainties: comparisonUncertainties,
    offers: value.offers.map((offer) => ({ supplierOrganisation: offer.supplierOrganisation, offerVersion: offer.offerVersion,
      score: offer.score, rationale: "Follows the officer's recorded score.", evidenceRefs: offer.evidenceRefs })) };
  return { offerVersion: value.offerVersion, criteriaVersion: value.criteriaVersion, assessment,
    findings: [{ criterion: "specification-and-price", rationale: "The submitted evidence supports the published specification.",
      evidenceRefs: value.evidence.map((item) => item.evidenceId) }], uncertainties,
    advisoryEligibility: assessment === "completed" ? "eligible" : "unresolved", advisoryScores: [{ criterion: "C2", score: 4 }] };
}

// Stands in for Foundry behind the product's own agents. It answers from each agent's input the way a compliant
// model would, so tests exercise the product's real proposal, approval and policy gates without a network call.
export function fakeProductInference(overrides = {}) {
  const calls = [];
  const replies = {
    "requirement-structuring": (request) => {
      const need = input(request).need;
      return { requirement: { description: `Draft for: ${need}`, quantity: 1 }, notice: { title: `Synthetic notice: ${need}`.slice(0, 190) },
        uncertainties: ["Confirm the quantity."] };
    },
    "buyer-clarification": (request) => {
      const value = input(request);
      return { action: "distribute-clarification", questionId: value.questionId, caseLimitsVersion: value.caseLimitsVersion,
        commonText: "Question: What is the delivery window? Answer: Ten working days." };
    },
    // The offer assessment and the comparison rationale are two tasks of the same Evaluation agent.
    evaluation: (request) => evaluationReply(request),
    "audit-transparency": (request) => {
      const value = input(request);
      const entry = value.entries[0];
      const [field, text] = Object.entries(entry.fields)[0];
      return { caseReference: value.caseReference, asOf: value.asOf, integrity: "unknown", completeness: "unknown",
        summary: [{ entryId: entry.entryId, field, value: text }], anomalies: [] };
    },
    ...overrides,
  };
  return {
    calls, binding,
    async complete(request) {
      calls.push(request);
      const reply = replies[request.responseSchema?.name];
      if (!reply) throw new Error(`No fake reply for ${request.responseSchema?.name}`);
      const output = await reply(request);
      if (output instanceof Error) throw output;
      return { content: JSON.stringify(output), servedModel: "fake", usage: { inputTokens: 10, outputTokens: 5 } };
    },
  };
}

// Campaign journeys use the isolated synthetic fixture protocol, not the signed product supplier transport.
export async function withProduct(run, inference = fakeProductInference()) {
  const store = await openLocalWorkspace(":memory:", initializeWorkspace);
  const server = createOfficerServer(store, inference, { syntheticHarness: true });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try { await run(`http://127.0.0.1:${server.address().port}`, inference, store); }
  finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await store.close(); }
}

// A stand-in for the model that plays a synthetic person. It performs the stage's scripted steps as tool calls,
// working only from the tool results it was given, so the model-driven loop is exercised without a model endpoint.
export function fakePersonModel(scenarios, { onRequest = () => {} } = {}) {
  const stages = scenarios.flatMap((scenario) => scenario.stages);
  const requests = [];
  return {
    requests,
    describe: () => ({ provider: "fake", name: "fake-person", version: "1", deployment: "fake", endpoint_host: "fake.invalid", settings: { temperature: 0 } }),
    async complete(messages, tools) {
      requests.push({ messages: structuredClone(messages), tools });
      const override = await onRequest(messages, tools);
      if (override) return override;
      const stage = stages.find((item) => item.persona === messages[0].content && item.goal === messages[1].content);
      const memory = {};
      const calls = messages.flatMap((message) => message.tool_calls ?? []);
      const results = messages.filter((item) => item.role === "tool");
      let done = 0;
      let step;
      for (const candidate of stage.steps) {
        if (candidate.when && !candidate.when(memory)) continue;
        if (done < calls.length) { memory[calls[done].function.name] = JSON.parse(results[done].content); done += 1; continue; }
        step = candidate;
        break;
      }
      if (!step) return { message: { role: "assistant", content: "Finished." }, usage: { prompt_tokens: 20, completion_tokens: 2 }, model: "fake-person-1" };
      if (!operation(step.operation)) throw new Error(`Unknown operation ${step.operation}`);
      let args;
      try { args = step.args(memory); } catch (error) {
        return { message: { role: "assistant", content: null, tool_calls: [{ id: `call-${calls.length}`, type: "function",
          function: { name: "report_blocked", arguments: JSON.stringify({ reason: error.message }) } }] }, usage: { prompt_tokens: 20, completion_tokens: 5 }, model: "fake-person-1" };
      }
      return { message: { role: "assistant", content: null, tool_calls: [{ id: `call-${calls.length}`, type: "function",
        function: { name: step.operation, arguments: JSON.stringify(args) } }] }, usage: { prompt_tokens: 20, completion_tokens: 5 }, model: "fake-person-1" };
    },
  };
}
