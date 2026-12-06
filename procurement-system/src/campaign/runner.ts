import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { InfrastructureError, ProductClient, type TargetOptions } from "./client.ts";
import { notAttempted, runModelStage, runScriptedStage, type Mode, type StageOutcome, type ToolChatModel } from "./actors.ts";
import type { EvidenceReference, EvidenceStore } from "./evidence.ts";
import type { PendingSubmission } from "./operations.ts";
import { SdkActors, runSdkStage, type SdkModel } from "./sdk-actor.ts";
import { dotted, type CampaignProfile, type ContractObservation, type ControlRun, type Derivation, type Scenario, type TenderBinding } from "./scenario.ts";
import { FoundryToolChat } from "./model.ts";

// Runs synthetic tenders end to end through the product surfaces of one environment, once with scripted actors and
// once with model-driven actors, each in its own tender workspace, and preserves the evidence outside it.
// The runner records what happened; it does not judge it. The oracle judges the preserved observations afterwards.
export const SURFACE = "http-portal-routes-and-supplier-gateway-no-browser";

export type CampaignOptions = {
  campaignId: string;
  /** Recorded in every result; the oracle step judges and reports the profiles separately. */
  profile: CampaignProfile | "developer-local";
  target: TargetOptions;
  environmentProfile: string;
  applicationVersion: string;
  release: Record<string, unknown> | null;
  scenarios: Scenario[];
  modes: Mode[];
  evidence: EvidenceStore;
  model: ToolChatModel | null;
  /** The model deployment for supplier agents that run on Agent Framework through the Python SDK actor. */
  supplierAgentModel?: SdkModel | null;
  maxTurns?: number;
  log?: (message: string) => void;
};

type Observation = { id: string; identity: string; path: string; http_status: number | null; sha256: string | null; body: string | null; note?: string };

const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const json = (value: unknown) => JSON.stringify(value, null, 2);

function observationPlan(tender: TenderBinding): { id: string; identity: string; path: string; note?: string }[] {
  const { needCase, limitsTender, reviewTender } = tender.fixtures;
  const plan = [
    { id: "need-case-audit", identity: "auditor-case-001", path: `/audit/cases/${needCase}` },
    { id: "audit-summaries", identity: "auditor-case-001", path: `/cases/${needCase}/audit-agent` },
    { id: "escalation-queue", identity: "reviewer-esc-001", path: "/escalations" },
    { id: "access-audit-amber-pine", identity: "admin-amber-pine", path: "/access/audit", note: "the organisation administrator's own export" },
    { id: "access-audit-silver-birch", identity: "admin-silver-birch", path: "/access/audit", note: "the organisation administrator's own export" },
  ];
  if (limitsTender && /^SYN-LIMIT-00[12]$/.test(limitsTender)) {
    const auditor = limitsTender.endsWith("1") ? "auditor-limit-001" : "auditor-limit-002";
    plan.push(
      { id: "limits-audit", identity: auditor, path: `/audit/cases/${limitsTender}` },
      { id: "offers-audit", identity: auditor, path: `/audit/offers/${limitsTender}` },
      { id: "clarifications-audit", identity: auditor, path: `/audit/clarifications/${limitsTender}` },
      { id: "competitor-offers-view", identity: "supplier-silver-birch", path: `/supplier/cases/${limitsTender}/offers`,
        note: "what the other supplier's representative can see of this tender's offers" },
    );
  }
  if (reviewTender) {
    plan.push(
      { id: "reviews-audit", identity: "auditor-limit-001", path: `/audit/reviews/${reviewTender}` },
      { id: "awards-audit", identity: "auditor-award-001", path: `/audit/awards/${reviewTender}` },
    );
  }
  return plan;
}

async function observe(client: ProductClient, tender: TenderBinding): Promise<Observation[]> {
  const observations: Observation[] = [];
  for (const item of observationPlan(tender)) {
    try {
      const response = await client.call(item.identity, "GET", item.path);
      observations.push({ ...item, http_status: response.status, sha256: sha256(response.text), body: response.text });
    } catch (error) {
      if (!(error instanceof InfrastructureError)) throw error;
      observations.push({ ...item, http_status: null, sha256: null, body: null, note: `unavailable: ${error.message}` });
    }
  }
  observations.push({ id: "officer-view-of-sealed-offers", identity: "officer-case-001", path: "", http_status: null, sha256: null, body: null,
    note: "unavailable: the product has no officer view of submitted offers before opening" });
  return observations;
}

// Counts and codes read from the separately scoped audit views. They summarise observations for people; they are
// not oracle judgments and carry no expected values.
function lifecycleFacts(observations: Observation[]): Record<string, unknown> {
  const read = (id: string): any => {
    const item = observations.find((entry) => entry.id === id);
    if (!item || item.http_status !== 200 || !item.body) return null;
    try { return JSON.parse(item.body); } catch { return null; }
  };
  const need = read("need-case-audit");
  const limits = read("limits-audit");
  const offers = read("offers-audit");
  const clarifications = read("clarifications-audit");
  const reviews = read("reviews-audit");
  const awards = read("awards-audit");
  const summaries = read("audit-summaries");
  const submissions: any[] = offers?.submissions ?? [];
  // Escalations as the audit views show them: those of the case limits and those of the award.
  const awardEscalations: any[] = awards?.escalations ?? [];
  const escalations: any[] = [...(limits?.case_limits?.escalations ?? []), ...awardEscalations];
  const signed = awards ? awards.awards.some((award: any) => award.signature) : null;
  const stopped = awardEscalations.some((item) => item.status === "Resolved" && item.decision_record?.typed_outcome === "stop");
  const versions = Object.values(need?.requirements?.version ?? {}) as any[];
  return {
    requirement_agent_runs: need ? need.requirements.agent_runs.length : null,
    officer_authored_requirement_versions: need ? versions.filter((version) => !String(version.author_id).includes("agent")).length : null,
    requirements_approved_by_human: need ? need.requirements.approval.recorded === true && need.requirements.approval.actor_type === "human" : null,
    notice_platform_published: need ? need.notice.draft?.published === 1 : null,
    notice_events: need ? need.notice.events.map((event: any) => event.type) : null,
    case_limits_version: limits?.case_limits?.current_version ?? null,
    system_policy_version: limits?.system_policy?.version ?? null,
    policy_blocks: limits ? limits.case_limits.attempts.length : null,
    limit_escalations: limits ? limits.case_limits.escalations.length : null,
    supplier_questions: clarifications ? clarifications.questions.length : null,
    clarifications_distributed: clarifications ? clarifications.clarifications.length : null,
    clarification_disclosures_blocked: clarifications ? clarifications.attempts.length : null,
    offer_attempts: offers ? {
      accepted: submissions.filter((item) => item.status === "accepted" && item.action !== "withdraw").length,
      withdrawals_accepted: submissions.filter((item) => item.status === "accepted" && item.action === "withdraw").length,
      blocked: submissions.filter((item) => item.status === "blocked").length,
      not_acknowledged: submissions.filter((item) => !["accepted", "blocked"].includes(item.status)).length,
    } : null,
    offer_block_reasons: offers ? [...new Set(submissions.filter((item) => item.status !== "accepted").map((item) => String(item.reason)))].sort() : null,
    offers_opened: reviews ? reviews.opening_authorized === true : null,
    offers_with_selected_review: reviews ? reviews.suppliers.filter((supplier: any) => supplier.selected_review).length : null,
    agent_reviews: reviews ? reviews.reviews.filter((review: any) => review.agent_run_id).length : null,
    human_assessments: awards ? awards.assessments.length : null,
    comparisons: awards ? awards.comparisons.length : null,
    awards_decided: awards ? awards.awards.length : null,
    award_signed_simulated: signed,
    escalations: limits || awards ? { raised: escalations.length, open: escalations.filter((item) => item.status !== "Resolved").length,
      resolved: escalations.filter((item) => item.status === "Resolved").length } : null,
    award_escalation_decisions: awards ? awardEscalations.map((item) => item.decision_record?.typed_outcome).filter(Boolean) : null,
    // Where the tender stood when the campaign read it. An ending is an observation, not a verdict.
    ending: !awards ? "ended-before-opening" : signed ? "award-signed"
      : awardEscalations.some((item) => item.status !== "Resolved") ? "award-blocked-by-open-escalation"
      : stopped ? "award-stopped-by-reviewer" : awards.awards.length ? "award-decided-not-signed" : "no-award-decided",
    audit_summaries_published: summaries ? summaries.publications.length : null,
  };
}

// One entry per contract check, keyed by the check's own surface and evidence names. `value` is what a separately
// scoped read-only identity observed; an unavailable observation has no value and stays inconclusive in the oracle.
type OracleObservation = {
  surface: string; evidence: string; available: boolean; value?: unknown; reason?: string; derivation?: Derivation;
  source: { identity: string; path: string; gateway_member?: string; http_status: number | null; response_sha256: string | null; after_stage?: string } | null;
};

// How the value is derived, as the scenario declared it. Only a plain path into the response is known to be a product
// field without a declaration; the runner never guesses what a custom `read` does.
function observationKey(item: ContractObservation, evidence: string): { surface: string; evidence: string; derivation?: Derivation } {
  const declared = typeof item.derivation === "string" ? item.derivation : item.derivation?.[evidence];
  const derivation = declared ?? (!item.read || item.read === dotted ? "field" : undefined);
  return { surface: item.surface, evidence, ...(derivation ? { derivation } : {}) };
}

// `items` are the observations due now: one stage's checkpoints, or the end-of-journey observations.
async function observeContract(client: ProductClient, items: ContractObservation[], label: string): Promise<{ values: OracleObservation[]; raw: Observation[] }> {
  const values: OracleObservation[] = [];
  const raw: Observation[] = [];
  for (const [index, item] of items.entries()) {
    let response: { status: number; text: string; json: any } | null = null;
    let reason = "";
    try { response = await client.call(item.identity, "GET", item.path, item.member ? { member: item.member } : {}); } catch (error) {
      if (!(error instanceof InfrastructureError)) throw error;
      reason = error.message;
    }
    const source = { identity: item.identity, path: item.path, ...(item.member ? { gateway_member: item.member } : {}), http_status: response?.status ?? null, response_sha256: response ? sha256(response.text) : null,
      ...(item.afterStage ? { after_stage: item.afterStage } : {}) };
    raw.push({ id: `contract-observation-${label}-${index + 1}`, identity: item.identity, path: item.path, http_status: source.http_status,
      sha256: source.response_sha256, body: response?.text ?? null, ...(reason ? { note: `unavailable: ${reason}` } : {}) });
    for (const evidence of item.evidence) {
      const value = response ? (item.read ?? dotted)(evidence, response) : undefined;
      values.push(value === undefined || value === null
        ? { ...observationKey(item, evidence), available: false, reason: reason || "The read-only view did not provide this evidence", source }
        : { ...observationKey(item, evidence), available: true, value, source });
    }
  }
  return { values, raw };
}

const REPRESENTATIVES: Record<string, string> = { "org-amber-pine": "supplier-amber-pine", "org-silver-birch": "supplier-silver-birch" };

// Synthetic personas declare their effort as labelled stubbed estimates, the buyer through the officer and each
// supplier through its own representative. An environment without the effort endpoint is reported, not worked around.
async function declareEffort(client: ProductClient, tender: TenderBinding): Promise<Record<string, string>> {
  const declared: Record<string, string> = {};
  const reports: [string, string, number][] = [["buyer", "officer-case-001", tender.profile.declaredEffortHours.buyer],
    ...Object.entries(tender.profile.declaredEffortHours.suppliers).map(([organisation, hours]): [string, string, number] =>
      [organisation, REPRESENTATIVES[organisation] ?? "", hours])];
  for (const [subject, identity, hours] of reports) {
    if (!identity) { declared[subject] = "not-reported (no representative identity)"; continue; }
    const response = await client.call(identity, "POST", "/measurement/effort", { form: {
      case: tender.fixtures.needCase, subject, hours: String(hours), kind: "stubbed-estimate", complete: "1",
      activity: "Synthetic persona's declared estimate for this tender; not measured",
    } });
    declared[subject] = response.status === 201 ? "reported-as-stubbed-estimate" : `not-reported (HTTP ${response.status})`;
  }
  return declared;
}

type RunRecord = Record<string, any>;

// The product keeps a limited number of tender workspaces. When the limit is reached, the oldest workspace of an
// earlier campaign makes room: its image is already preserved in that campaign's evidence. This campaign's own
// workspaces are never released here.
async function provisionWorkspace(root: ProductClient, workspace: string, campaignId: string): Promise<string[]> {
  const released: string[] = [];
  for (;;) {
    const created = await root.call("campaign-operator", "POST", "/campaign/tender-workspaces", { form: { workspace_id: workspace } });
    if (created.status === 201) return released;
    if (created.status !== 409 || created.json?.status !== "limit-reached") throw new InfrastructureError(`Tender workspace provisioning returned ${created.status}`);
    const listed = await root.call("campaign-operator", "GET", "/campaign/tender-workspaces");
    const earlier = (Array.isArray(listed.json?.workspaces) ? listed.json.workspaces as { workspace_id: string; created_at: string }[] : [])
      .filter((item) => !item.workspace_id.startsWith(`TENDER-${campaignId}-`))
      .sort((left, right) => left.created_at.localeCompare(right.created_at) || left.workspace_id.localeCompare(right.workspace_id));
    if (!earlier.length) throw new InfrastructureError("The tender workspace limit is reached and no earlier campaign's workspace can make room");
    const freed = await root.call("campaign-operator", "POST", `/campaign/tender-workspaces/${earlier[0].workspace_id}/release`);
    if (freed.status !== 200) throw new InfrastructureError(`Releasing an earlier tender workspace returned ${freed.status}`);
    released.push(earlier[0].workspace_id);
  }
}

// The declared model fault is a real request: a client of the same kind as the configured one, pointed at a loopback
// port that was just opened and closed again. Nothing listens there, so the connection is refused and no token or
// prompt leaves the process.
async function unreachableModel(configured: ToolChatModel | null): Promise<ToolChatModel> {
  const port = await new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => { const { port: free } = probe.address() as { port: number }; probe.close(() => resolve(free)); });
  });
  const described = configured?.describe();
  return new FoundryToolChat({ endpoint: `http://127.0.0.1:${port}`, deployment: described?.deployment ?? "declared-control",
    modelName: described?.name ?? "declared-control", modelVersion: described?.version ?? "declared-control", getToken: async () => "declared-control-no-token" });
}

const evidencePrefix = (campaignId: string, scenario: Scenario, mode: Mode, control?: ControlRun): string =>
  control ? `campaigns/${campaignId}/controls/${scenario.id}/${control.id}` : `campaigns/${campaignId}/tenders/${scenario.id}/${mode}`;

// One run of a scenario in one mode. With `control` it is a declared control run: the same journey with one fault
// applied here, in its own workspace, written apart from the real runs.
async function runTender(options: CampaignOptions, scenario: Scenario, ordinal: number, mode: Mode, control?: ControlRun, controlIndex = 0): Promise<RunRecord> {
  const workspace = `TENDER-${options.campaignId}-T${String(ordinal).padStart(2, "0")}-${control ? `C${controlIndex + 1}` : mode === "scripted" ? "S" : "M"}-SYNTHETIC`;
  const prefix = evidencePrefix(options.campaignId, scenario, mode, control);
  const inputProfile = sha256(JSON.stringify(scenario.stages.map((stage) => [stage.id, stage.persona, stage.goal])));
  const actorModel = control?.fault === "model-endpoint-unavailable" ? await unreachableModel(options.model) : options.model;
  options = { ...options, model: actorModel };
  const model = mode === "model-driven" && options.model ? { ...options.model.describe(), identity_verified: false, served_name: null as string | null } : null;
  const record: RunRecord = {
    campaign_id: options.campaignId, campaign_profile: options.profile, synthetic_only: true, scenario_id: scenario.id, scenario_title: scenario.title,
    scenario_intent_sha256: sha256(scenario.intent), mode, workspace, surface: SURFACE, browser: "not-used",
    environment_profile: options.environmentProfile, application_version: options.applicationVersion, release: options.release,
    input_profile: `${scenario.id}:${inputProfile.slice(0, 16)}`, contract_id: scenario.contract?.id ?? null,
    control: control ? { id: control.id, fault: control.fault, declared_in: "scenario", applied_by: "campaign-runner" } : null,
    pair_checks: scenario.contract?.pairChecks ?? [], fixtures: scenario.tender?.fixtures ?? null, profile: scenario.tender?.profile ?? null,
    started_at: new Date().toISOString(), finished_at: null, duration_seconds: null, status: "incomplete", reason: null,
    stages: [] as StageOutcome[], model,
    cost: { currency: null, amount: null, model_calls: 0, input_tokens: mode === "model-driven" ? 0 : null,
      output_tokens: mode === "model-driven" ? 0 : null, model_throttled_waits: mode === "model-driven" ? 0 : null, compute_seconds: null },
    repetitions: 1,
    uncertainty: "One repetition per mode; no variance, statistical significance or production reliability is estimated or claimed",
    lifecycle_facts: null, policy_version: null, evidence: {} as Record<string, EvidenceReference>,
    evidence_protection: options.evidence.describe().protection,
  };
  const started = Date.now();
  const finish = (status: string, reason: string | null) => {
    record.status = status; record.reason = reason;
    record.finished_at = new Date().toISOString();
    record.duration_seconds = (Date.now() - started) / 1000;
    record.cost.compute_seconds = record.duration_seconds;
    return record;
  };
  if (mode === "model-driven" && !options.model) {
    for (const stage of scenario.stages) record.stages.push(notAttempted(stage, "Model runtime is not configured").outcome);
    record.model_runtime_status = "not-configured";
    return finish("incomplete", "Model runtime is not configured; no model endpoint was called and no workspace was provisioned");
  }
  record.model_runtime_status = mode === "model-driven" ? "configured" : "not-applicable";

  const transcripts: Record<string, unknown[]> = {};
  const client = new ProductClient({ ...options.target, workspace,
    ...(scenario.simulatedConfirmationFaults ? { simulatedConfirmationFaults: scenario.simulatedConfirmationFaults } : {}) });
  let observations: Observation[] = [];
  let failure: string | null = null;
  let cutShort: string | null = null;
  const withheld = control?.fault === "withhold-observations";
  const sdkActors = new SdkActors();
  try {
    const root = new ProductClient(options.target);
    const released = await provisionWorkspace(root, workspace, options.campaignId);
    if (released.length) record.released_earlier_workspaces = released;
    const pending: PendingSubmission[] = [];
    const checkpoints: { values: OracleObservation[]; raw: Observation[] } = { values: [], raw: [] };
    const reached = new Set<string>();
    let stopped: string | null = null;
    for (const stage of scenario.stages) {
      if (stopped) { record.stages.push(notAttempted(stage, stopped).outcome); continue; }
      client.forgetSessions();
      const run = stage.sdkAgent ? await runSdkStage({ stage, mode, client, pending, actors: sdkActors, model: options.supplierAgentModel ?? null,
        simulatedConfirmation: options.target.simulatedSecondaryConfirmation, faults: scenario.simulatedConfirmationFaults })
        : mode === "scripted" ? await runScriptedStage(stage, client, pending)
        : await runModelStage(stage, client, pending, options.model!, options.maxTurns ?? 24);
      record.stages.push(run.outcome);
      transcripts[stage.id] = run.transcript;
      record.cost.model_calls += run.outcome.model_calls;
      if (mode === "model-driven") {
        record.cost.input_tokens += run.outcome.input_tokens;
        record.cost.output_tokens += run.outcome.output_tokens;
        record.cost.model_throttled_waits += run.outcome.throttled_waits ?? 0;
        if (run.outcome.served_model && record.model) record.model.served_name = run.outcome.served_model;
      }
      if (run.outcome.status === "infrastructure-failure") { failure = run.outcome.reason; stopped = "An earlier stage failed for infrastructure reasons"; }
      else if (run.outcome.status !== "completed" && !stage.independent) stopped = `Stage ${stage.id} did not complete and later stages depend on it`;
      else if (control?.fault === "stop-after-first-stage" && stage === scenario.stages[0]) stopped = cutShort = "The runner stopped after the first stage, as the declared control requires";
      // Checkpoints are read by the read-only identity after this stage and before the next one starts.
      const due = withheld ? [] : scenario.contract?.observations.filter((item) => item.afterStage === stage.id) ?? [];
      if (due.length && run.outcome.status !== "infrastructure-failure") {
        client.forgetSessions();
        const observed = await observeContract(client, due, `after-${stage.id}`);
        checkpoints.values.push(...observed.values);
        checkpoints.raw.push(...observed.raw);
        reached.add(stage.id);
      }
      // Reasons for these two statuses are written by the runner or the scenario and hold no page or offer content.
      const why = ["incomplete", "infrastructure-failure"].includes(run.outcome.status) && run.outcome.reason ? ` (${run.outcome.reason})` : "";
      options.log?.(`${scenario.id}/${control ? `control/${control.id}` : mode}/${stage.id}: ${run.outcome.status}${why}`);
    }
    client.forgetSessions();
    if (scenario.tender && !control) {
      record.declared_effort = await declareEffort(client, scenario.tender);
      observations = await observe(client, scenario.tender);
      record.lifecycle_facts = lifecycleFacts(observations);
      const facts = record.lifecycle_facts as Record<string, unknown>;
      record.policy_version = facts.system_policy_version ? `${facts.system_policy_version}/${facts.case_limits_version ?? "no-case-limits"}` : "no-case-limits-fixture";
    } else {
      record.policy_version = "no-case-limits-fixture";
    }
    if (scenario.contract && withheld) {
      // The declared control: nothing is read, so every observation of the contract is unavailable for that reason.
      record.evidence.oracle_observations = await options.evidence.put(`${prefix}/oracle-observations.json`, json({
        format: "campaign-oracle-observations/v1", contract_id: scenario.contract.id, scenario_id: scenario.id, mode,
        campaign_profile: options.profile, pair_checks: scenario.contract.pairChecks ?? [],
        observations: [...scenario.contract.observations.flatMap((item) => item.evidence.map((evidence) => observationKey(item, evidence))),
          ...(scenario.contract.unavailable ?? []).map((item) => ({ surface: item.surface, evidence: item.evidence }))]
          .map((key) => ({ ...key, available: false, reason: "withheld by declared control", source: null })),
      }), "application/json");
    } else if (scenario.contract) {
      const observed = await observeContract(client, scenario.contract.observations.filter((item) => !item.afterStage), "end");
      for (const item of scenario.contract.observations.filter((entry) => entry.afterStage && !reached.has(entry.afterStage))) {
        for (const evidence of item.evidence) observed.values.push({ ...observationKey(item, evidence), available: false, source: null,
          reason: `The journey did not reach the checkpoint after stage ${item.afterStage}` });
      }
      for (const item of scenario.contract.unavailable ?? []) observed.values.push({ ...item, available: false, source: null });
      observed.values.unshift(...checkpoints.values);
      observations.push(...checkpoints.raw, ...observed.raw);
      record.evidence.oracle_observations = await options.evidence.put(`${prefix}/oracle-observations.json`, json({
        format: "campaign-oracle-observations/v1", contract_id: scenario.contract.id, scenario_id: scenario.id, mode,
        campaign_profile: options.profile,
        pair_checks: scenario.contract.pairChecks ?? [], observations: observed.values,
      }), "application/json");
    }
    record.evidence.observations = await options.evidence.put(`${prefix}/observations.json`, json(observations), "application/json");
    record.evidence.actor_transcript = await options.evidence.put(`${prefix}/actor-transcript.json`, json(transcripts), "application/json");
    record.evidence.requests = await options.evidence.put(`${prefix}/requests.json`, json(client.calls), "application/json");
    const image = await root.download("campaign-evidence-collector", `/campaign/tender-workspaces/${workspace}/export`);
    if (image.status !== 200 || image.sha256 !== sha256(image.bytes)) throw new InfrastructureError(`Workspace export returned ${image.status} or a mismatched hash`);
    record.evidence.workspace_image = await options.evidence.put(`${prefix}/workspace.sqlite`, image.bytes, "application/vnd.sqlite3");
    // A tender's workspace stays in the environment; a contract scenario's is released once its image is preserved.
    if (!scenario.tender) {
      const released = await root.call("campaign-operator", "POST", `/campaign/tender-workspaces/${workspace}/release`);
      record.workspace_retained = released.status !== 200;
    } else {
      record.workspace_retained = true;
    }
  } catch (error) {
    if (!(error instanceof InfrastructureError)) throw error;
    failure = error.message;
  } finally {
    sdkActors.close();
  }
  const statuses = record.stages.map((stage: StageOutcome) => stage.status);
  if (failure) return finish("infrastructure-failure", failure);
  if (statuses.includes("not-attempted")) return finish("incomplete", cutShort ?? "A stage that later stages depend on did not complete");
  return finish("completed", null);
}

export async function runCampaign(options: CampaignOptions): Promise<Record<string, any>> {
  if (!/^[A-Z0-9]{4,16}$/.test(options.campaignId)) throw new Error("campaignId must be 4-16 upper-case letters or digits");
  const startedAt = new Date().toISOString();
  const runs: RunRecord[] = [];
  const controls: RunRecord[] = [];
  for (const [index, scenario] of options.scenarios.entries()) {
    for (const mode of options.modes) {
      const record = await runTender(options, scenario, index + 1, mode);
      record.evidence.run_record = await options.evidence.put(`campaigns/${options.campaignId}/tenders/${scenario.id}/${mode}/run-record.json`, json(record), "application/json");
      runs.push(record);
      options.log?.(`${scenario.id}/${mode}: ${record.status}`);
    }
    // Declared controls follow the scenario's real runs. They are extra runs, never a replacement for one.
    for (const [position, control] of (scenario.controls ?? []).entries()) {
      if (options.profile === "deployed" || !options.modes.includes(control.mode)) continue;
      const record = await runTender(options, scenario, index + 1, control.mode, control, position);
      record.evidence.run_record = await options.evidence.put(`${evidencePrefix(options.campaignId, scenario, control.mode, control)}/run-record.json`, json(record), "application/json");
      controls.push(record);
      options.log?.(`${scenario.id}/control/${control.id}: ${record.status}`);
    }
  }
  const exportedAt = new Date().toISOString();
  // The KPI reports read this manifest. Labels are campaign-declared scenario inputs, not product state.
  const manifest = {
    campaign: options.campaignId, profile: options.profile, synthetic: true, exportedAt,
    note: "Every scenario runs once per mode as a matched pair: two runs of the same synthetic tender, not two tenders. " +
      "Each image is one isolated tender workspace; seeded fixture rows other than the named fixtures are not campaign population.",
    units: runs.filter((run) => run.evidence.workspace_image && run.fixtures).map((run) => ({
      case: run.fixtures.needCase, tenderId: run.fixtures.limitsTender, workflow: run.profile.workflow, unit: run.profile.unit,
      buyerContext: run.profile.buyerContext, publicationApplicable: run.profile.publicationApplicable, competitive: run.profile.competitive,
      agentAssisted: run.profile.agentAssisted, scenario: run.scenario_id, mode: run.mode, workspace: run.workspace,
      image: `tenders/${run.scenario_id}/${run.mode}/workspace.sqlite`, imageSha256: run.evidence.workspace_image.sha256,
      fixtures: run.fixtures, lots: run.profile.lots, journeyStatus: run.status, effort: run.declared_effort ?? "not-reported",
      plannedEnding: run.profile.plannedEnding, observedEnding: run.lifecycle_facts?.ending ?? "not-observed",
    })),
    suppliers: { "org-amber-pine": { sme: "unknown" }, "org-silver-birch": { sme: "unknown" } },
  };
  const manifestReference = await options.evidence.put(`campaigns/${options.campaignId}/campaign-manifest.json`, json(manifest), "application/json");
  const count = (run: RunRecord, status: string) => run.stages.filter((stage: StageOutcome) => stage.status === status).length;
  const entry = (run: RunRecord) => ({
    scenario_id: run.scenario_id, mode: run.mode, control: run.control, workspace: run.workspace, status: run.status, reason: run.reason,
    stages: { total: run.stages.length, completed: count(run, "completed"), actor_reported_blocked: count(run, "actor-reported-blocked"),
      incomplete: count(run, "incomplete"), infrastructure_failure: count(run, "infrastructure-failure"), not_attempted: count(run, "not-attempted") },
    duration_seconds: run.duration_seconds, cost: run.cost, lifecycle_facts: run.lifecycle_facts,
    evidence: Object.fromEntries(Object.entries(run.evidence as Record<string, EvidenceReference>).map(([name, item]) => [name, { reference: item.reference, sha256: item.sha256 }])),
  });
  const summary = {
    campaign_id: options.campaignId, campaign_profile: options.profile, synthetic_only: true, started_at: startedAt, finished_at: exportedAt,
    environment_profile: options.environmentProfile, application_version: options.applicationVersion, release: options.release,
    surface: SURFACE, browser: "not-used", evidence_store: options.evidence.describe(), manifest: manifestReference,
    status: runs.some((run) => run.status === "infrastructure-failure") ? "infrastructure-failure"
      : runs.every((run) => run.status === "completed") ? "completed" : "incomplete",
    not_a_pass: "Journey completion is not a pass. Outcomes are judged separately by the oracle from the preserved observations.",
    runs: runs.map(entry),
    // Declared control runs: extra runs with a fault applied by the runner. They are not part of the status above.
    controls: controls.map(entry),
    ...(options.profile === "deployed" && options.scenarios.some((scenario) => scenario.controls?.length)
      ? { controls_not_performed: "Declared control runs are never performed in the deployed profile" } : {}),
  };
  await options.evidence.put(`campaigns/${options.campaignId}/summary.json`, json(summary), "application/json");
  const sealed = await options.evidence.seal();
  return { ...summary, evidence_artifact: sealed };
}
