import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { campaignJob, runDeployedCampaign } from "../../src/campaign/deployed.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function compile(file) {
  const az = process.platform === "win32" ? "az.cmd" : "az";
  return JSON.parse(execFileSync(az, ["bicep", "build", "--file", resolve(root, "infrastructure", file), "--stdout"],
    { encoding: "utf8", shell: process.platform === "win32", maxBuffer: 64 * 1024 * 1024 }));
}

function walk(node, visit) {
  if (Array.isArray(node)) return node.forEach((item) => walk(item, visit));
  if (!node || typeof node !== "object") return;
  visit(node);
  Object.values(node).forEach((item) => walk(item, visit));
}

const containers = (template) => {
  const found = [];
  walk(template, (node) => { if (node.type === "Microsoft.Resources/deployments" && node.properties?.parameters?.containers) found.push(node.properties.parameters); });
  return found;
};
const envOf = (container) => Object.fromEntries(container.env.map((item) => [item.name, item.value ?? `secret:${item.secretRef}`]));

test("promotion before shared-model creation defaults every caller to an existing EU deployment", () => {
  const template = compile("release.bicep");
  const manifest = JSON.parse(readFileSync(new URL("../../infrastructure/shared-resources.json", import.meta.url), "utf8"));
  const existing = manifest.targets.filter((target) => target.template === "foundry" &&
    target.expected.find((item) => item.type === "Microsoft.CognitiveServices/accounts/deployments").mustExist)
    .map((target) => target.parameters.deploymentName);
  assert.ok(existing.includes(template.parameters.foundryModelDeployment.defaultValue), "product uses an existing deployment");
  assert.equal(template.parameters.campaignModelDeployment.defaultValue, "[parameters('foundryModelDeployment')]",
    "without an opt-in, the private actors use the existing product deployment");
  const workflow = parse(readFileSync(new URL("../../../.github/workflows/synthetic-campaign.yml", import.meta.url), "utf8"));
  assert.equal(workflow.on.workflow_dispatch.inputs.dedicated_models.default, false);
  const parameters = JSON.parse(readFileSync(new URL("../../infrastructure/main.parameters.json", import.meta.url), "utf8"));
  assert.equal(parameters.parameters.campaignModelDeployment.value, "${PROCUREMENT_CAMPAIGN_MODEL_DEPLOYMENT=gpt-5.4-mini}");
  const promotion = parse(readFileSync(new URL("../../../.github/workflows/promote-environment.yml", import.meta.url), "utf8"));
  assert.equal(promotion.jobs.promote.env.PROCUREMENT_CAMPAIGN_MODEL_DEPLOYMENT, "${{ vars.PROCUREMENT_CAMPAIGN_MODEL_DEPLOYMENT || 'gpt-5.4-mini' }}");
  assert.ok(promotion.jobs.promote.steps.some((step) => step.run?.includes('azd env set PROCUREMENT_CAMPAIGN_MODEL_DEPLOYMENT "$PROCUREMENT_CAMPAIGN_MODEL_DEPLOYMENT"')));
  assert.equal(workflow.env.CAMPAIGN_MODEL_DEPLOYMENT, "${{ inputs.dedicated_models && 'campaign-actors-gpt-5-4-mini' || 'gpt-5.4-mini' }}");
  const journeys = workflow.jobs["ci-local"].steps.find((step) => step.run?.includes("tests/browser/run-journeys.mjs"));
  assert.equal(journeys.env.CAMPAIGN_MODEL_DEPLOYMENT, "${{ inputs.dedicated_models && 'journey-persona-gpt-5-4-mini' || 'gpt-5.4-mini' }}");
  for (const name of ["ci-local", "deployed"]) {
    const judge = workflow.jobs[name].steps.find((step) => step.env?.ORACLE_JUDGE_DEPLOYMENT);
    assert.ok(existing.includes(judge.env.ORACLE_JUDGE_DEPLOYMENT), "judge uses an existing deployment");
  }
});

test("the product model is a promotion parameter, so rollback to the retained gpt-4.1-mini deployment is a variable change", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../infrastructure/shared-resources.json", import.meta.url), "utf8"));
  const product = manifest.targets.find((target) => target.name === "foundry-product").parameters;
  // The dispatcher, both split stages and the frozen single-stage path must default to the same release model.
  for (const file of ["main.bicep", "release.bicep", "data.bicep", "single-stage/main.bicep"]) {
    const template = compile(file);
    assert.deepEqual([template.parameters.foundryModelDeployment.defaultValue, template.parameters.foundryModelName.defaultValue,
      template.parameters.foundryModelVersion.defaultValue], [product.deploymentName, product.modelName, product.modelVersion], file);
  }
  const rollback = manifest.targets.find((target) => target.name === "foundry-product-rollback");
  assert.deepEqual([rollback.parameters.deploymentName, rollback.parameters.modelName, rollback.parameters.modelVersion],
    ["gpt-4.1-mini", "gpt-4.1-mini", "2025-04-14"]);
  assert.equal(rollback.expected.find((item) => item.type === "Microsoft.CognitiveServices/accounts/deployments").mustExist, true);
  const parameters = JSON.parse(readFileSync(new URL("../../infrastructure/main.parameters.json", import.meta.url), "utf8")).parameters;
  const promotion = parse(readFileSync(new URL("../../../.github/workflows/promote-environment.yml", import.meta.url), "utf8")).jobs.promote;
  for (const [parameter, variable, value] of [["foundryModelDeployment", "PROCUREMENT_FOUNDRY_MODEL_DEPLOYMENT", product.deploymentName],
    ["foundryModelName", "PROCUREMENT_FOUNDRY_MODEL_NAME", product.modelName], ["foundryModelVersion", "PROCUREMENT_FOUNDRY_MODEL_VERSION", product.modelVersion]]) {
    assert.equal(parameters[parameter].value, `\${${variable}=${value}}`);
    assert.equal(promotion.env[variable], `\${{ vars.${variable} || '${value}' }}`);
    assert.ok(promotion.steps.some((step) => step.run?.includes(`azd env set ${variable} "$${variable}"`)), variable);
  }
});

test("the deployed app has Foundry inference configured and the campaign job runs privately as the journey identity", () => {
  const template = compile("release.bicep");
  const deployments = containers(template);
  // The officer-workspace app runs in the data scope, next to the SQL identity it uses.
  const data = compile("data.bicep");
  let runtimeEnv;
  walk(data, (node) => { if (Array.isArray(node.runtimeEnv)) runtimeEnv = node.runtimeEnv; });
  const appEnv = envOf({ env: runtimeEnv });
  assert.equal(appEnv.FOUNDRY_OPENAI_ENDPOINT, "[parameters('foundry').endpoint]");
  for (const name of ["FOUNDRY_MODEL_DEPLOYMENT", "FOUNDRY_MODEL_NAME", "FOUNDRY_MODEL_VERSION"]) assert.ok(appEnv[name], name);
  assert.equal(Object.keys(appEnv).some((name) => /KEY/.test(name) && name !== "SYNTHETIC_ACCESS_KEY"), false, "inference uses the managed identity, never a key");
  assert.equal(template.parameters.foundryModelVersion.defaultValue, "2026-03-17", "the model version is fixed by the release");
  assert.equal(data.parameters.foundryModelVersion.defaultValue, "2026-03-17");

  const campaign = deployments.find((item) => item.containers.value[0].name === "private-campaign");
  assert.deepEqual(campaign.containers.value[0].command, ["node", "src/campaign/job.ts"]);
  assert.equal(campaign.triggerType.value, "Manual");
  assert.equal(campaign.managedIdentities.value.userAssignedResourceIds[0], "[parameters('journeyIdentityId')]");
  const env = envOf(campaign.containers.value[0]);
  assert.equal(env.CAMPAIGN_PROFILE, "deployed");
  assert.equal(env.CAMPAIGN_MODEL_DEPLOYMENT, "[parameters('foundry').campaignDeployment]");
  assert.equal(env.CAMPAIGN_MODEL_NAME, "[parameters('foundry').campaignModelName]");
  assert.equal(env.CAMPAIGN_MODEL_VERSION, "[parameters('foundry').campaignModelVersion]");
  assert.equal(template.parameters.campaignModelName.defaultValue, "[parameters('foundryModelName')]");
  assert.equal(template.parameters.campaignModelVersion.defaultValue, "[parameters('foundryModelVersion')]");
  assert.equal(env.AZURE_CLIENT_ID, "[parameters('journeyClientId')]");
  assert.equal(env.SYNTHETIC_ACCESS_KEY, "secret:[variables('accessKeySecret')]", "the access key comes from the vault, never a literal");
  assert.equal(env.CAMPAIGN_EVIDENCE_REGISTRY, "[parameters('evidenceRegistryLoginServer')]");
  assert.equal(env.CAMPAIGN_SIMULATED_SECONDARY_CONFIRMATION, undefined, "a deployed campaign never uses the local confirmation simulation");
  assert.equal(template.parameters.evidenceRegistryLoginServer.defaultValue, "");
  assert.match(template.variables.resolvedEvidenceRegistry, /variables\('sharedResources'\)\.targets\[1\]/);
  assert.equal(template.outputs.CAMPAIGN_JOB_NAME !== undefined, true);
  // Container Apps job names are capped at 32 characters; the workflow derives the same name.
  for (const environment of ["test", "qualification", "prod-sim"]) assert.ok(campaignJob(environment).job.length <= 32, environment);
  assert.equal(campaignJob("prod-sim").job, "job-procurement-psim-pri-tenders");
});

test("the local campaign fails before sign-in if actor settings are missing", () => {
  const settings = {
    FOUNDRY_OPENAI_ENDPOINT: "https://example.openai.azure.com/",
    FOUNDRY_MODEL_DEPLOYMENT: "product", FOUNDRY_MODEL_NAME: "model", FOUNDRY_MODEL_VERSION: "1",
    CAMPAIGN_MODEL_ENDPOINT: "https://example.openai.azure.com/",
    CAMPAIGN_MODEL_DEPLOYMENT: "product", CAMPAIGN_MODEL_NAME: "model", CAMPAIGN_MODEL_VERSION: "1",
    AZURE_TENANT_ID: "tenant", FOUNDRY_AZURE_SUBSCRIPTION_ID: "subscription",
  };
  const run = (env) => spawnSync(process.execPath, [resolve(root, "scripts/campaign-ci-local.mjs"), "--evidence", "unused"],
    { encoding: "utf8", env: { ...process.env, ...env } });
  const missing = run({ ...settings, CAMPAIGN_MODEL_DEPLOYMENT: "" });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /Missing CAMPAIGN_MODEL_DEPLOYMENT/);
});

test("the evidence registry lets journey identities push and release identities pull, and gives the product runtime nothing", () => {
  const template = compile("evidence-registry.bicep");
  const text = JSON.stringify(template);
  assert.doesNotMatch(text, /-runtime|-migration|-deployment/);
  const registry = Object.values(template.resources).find((resource) => resource.type === "Microsoft.ContainerRegistry/registries");
  assert.equal(registry.properties.adminUserEnabled, false);
  assert.equal(template.variables.acrPush, "8311e382-0749-4cb8-b61a-304f252e45ec");
  assert.equal(template.variables.acrPull, "7f951dda-4ed3-4680-a7ca-43fe172d538d");
  const assignments = Object.entries(template.resources).filter(([, resource]) => resource.type === "Microsoft.Authorization/roleAssignments");
  const roleOf = (name) => JSON.stringify(assignments.find(([key]) => key === name)[1].properties);
  assert.match(roleOf("writers"), /variables\('acrPush'\)/);
  assert.match(roleOf("writers"), /journeys/);
  assert.match(roleOf("readers"), /variables\('acrPull'\)/);
  assert.match(roleOf("readers"), /releases/);
  assert.doesNotMatch(text, /c2f4ef07-c644-48eb-af81-4b1b4947fb11/, "nobody receives AcrDelete");
});

test("Foundry access is inference-only for the runtime, journey and release identities of each environment", () => {
  const template = compile("foundry-access.bicep");
  assert.equal(template.variables.cognitiveServicesOpenAiUser, "5e0bd9bd-7b93-4f28-af87-19fc36ad61bd");
  assert.deepEqual(template.variables.roles, ["runtime", "journey", "release"]);
  assert.deepEqual(template.parameters.environments.defaultValue, ["test", "qualification", "prod-sim"]);
});

const fakeRunner = (statuses, { startExit = 0 } = {}) => {
  const commands = [];
  return { commands, runner: async (command, args) => {
    commands.push([command, ...args].join(" "));
    if (args.includes("start")) return { exitCode: startExit, stdout: JSON.stringify({ name: "job-procurement-psim-pri-tenders-ab12" }), stderr: "denied" };
    return { exitCode: 0, stdout: JSON.stringify({ properties: { status: statuses.shift() ?? "Running" } }), stderr: "" };
  } };
};
const deployed = (overrides) => runDeployedCampaign({
  environment: "prod-sim", subscriptionId: "sub-1", registry: "crevidence.azurecr.io", output: "out", sleep: async () => {},
  pull: async () => ({ digest: `sha256:${"a".repeat(64)}`, files: ["campaigns/C1/summary.json"] }), ...overrides,
});

test("deployed campaigns use explicit fresh job and resource group names", async () => {
  const commands = [];
  const result = await deployed({
    jobName: "job-c-procurement-psim-pri-ab12", resourceGroup: "rg-procurement-prod-sim-ab12",
    runner: async (_command, args) => {
      commands.push(args);
      return { exitCode: 0, stderr: "", stdout: JSON.stringify(args.includes("start")
        ? { name: "job-c-procurement-psim-pri-ab12-run" } : { properties: { status: "Succeeded" } }) };
    },
  });
  assert.equal(result.status, "evidence-retrieved");
  for (const args of commands) {
    assert.equal(args[args.indexOf("--name") + 1], "job-c-procurement-psim-pri-ab12");
    assert.equal(args[args.indexOf("--resource-group") + 1], "rg-procurement-prod-sim-ab12");
  }
});

test("the workflow starts the environment's campaign job, waits for it and retrieves the evidence tagged with its execution", async () => {
  const { runner, commands } = fakeRunner(["Running", "Succeeded"]);
  const pulls = [];
  const result = await deployed({ runner, pull: async (options) => { pulls.push(options); return { digest: `sha256:${"b".repeat(64)}`, files: ["a", "b"] }; } });
  assert.equal(result.status, "evidence-retrieved");
  assert.equal(result.job_status, "Succeeded");
  assert.deepEqual(result.evidence, { registry: "crevidence.azurecr.io", repository: "campaign-evidence/prod-sim",
    tag: "job-procurement-psim-pri-tenders-ab12", digest: `sha256:${"b".repeat(64)}`, files: 2 });
  assert.deepEqual(pulls[0], { registry: "crevidence.azurecr.io", repository: "campaign-evidence/prod-sim", reference: "job-procurement-psim-pri-tenders-ab12", output: "out" });
  assert.match(commands[0], /containerapp job start --name job-procurement-psim-pri-tenders --resource-group rg-procurement-prod-sim-synthetic --subscription sub-1/);
  assert.equal(commands.every((command) => command.includes("--subscription sub-1")), true);
});

test("an existing execution's evidence is retrieved without starting the job again, and only for this environment's job", async () => {
  const { runner, commands } = fakeRunner(["Succeeded"]);
  const pulls = [];
  const pull = async (options) => { pulls.push(options.reference); return { digest: `sha256:${"c".repeat(64)}`, files: ["a"] }; };
  const result = await deployed({ runner, pull, execution: "job-procurement-psim-pri-tenders-ab12" });
  assert.equal(result.status, "evidence-retrieved");
  assert.equal(result.execution, "job-procurement-psim-pri-tenders-ab12");
  assert.equal(result.job_status, "Succeeded");
  assert.equal(result.started_by_this_run, false);
  assert.deepEqual(pulls, ["job-procurement-psim-pri-tenders-ab12"]);
  assert.equal(commands.some((command) => /job start| rest /.test(command)), false, "no new execution is started");
  assert.equal((await deployed({ runner: fakeRunner(["Succeeded"]).runner })).started_by_this_run, true);

  const other = await deployed({ runner, pull, execution: "job-procurement-tst-pri-tenders-zz99" });
  assert.equal(other.status, "job-not-started");
  assert.match(other.reason, /not an execution of job-procurement-psim-pri-tenders/);
  const running = await deployed({ runner: fakeRunner(["Running"]).runner, pull, execution: "job-procurement-psim-pri-tenders-ab12" });
  assert.equal(running.status, "evidence-unavailable", "evidence of an execution that has not finished is not retrieved");
  assert.equal(pulls.length, 1);
});

test("a scenario selection applies to one execution only, by starting the job with its own container plus that setting", async () => {
  const commands = [];
  const runner = async (command, args) => {
    commands.push(args);
    if (args.includes("show") && !args.includes("execution")) return { exitCode: 0, stderr: "", stdout: JSON.stringify({
      id: "/subscriptions/sub-1/resourceGroups/rg-procurement-prod-sim-synthetic/providers/Microsoft.App/jobs/job-procurement-psim-pri-tenders",
      properties: { template: { containers: [{ name: "private-campaign", image: "registry/app@sha256:abc", command: ["node", "src/campaign/job.ts"],
        env: [{ name: "SYNTHETIC_ACCESS_KEY", secretRef: "synthetic-access-key" }, { name: "CAMPAIGN_SCENARIOS", value: "old" }] }] } } }) };
    if (args[0] === "rest") return { exitCode: 0, stderr: "", stdout: JSON.stringify({ name: "job-procurement-psim-pri-tenders-cd34" }) };
    return { exitCode: 0, stderr: "", stdout: JSON.stringify({ properties: { status: "Succeeded" } }) };
  };
  const result = await deployed({ runner, scenarios: "case-*,open-two-suppliers" });
  assert.equal(result.status, "evidence-retrieved");
  assert.equal(result.execution, "job-procurement-psim-pri-tenders-cd34");
  const rest = commands.find((args) => args[0] === "rest");
  assert.match(rest[rest.indexOf("--url") + 1], /\/jobs\/job-procurement-psim-pri-tenders\/start\?api-version=/);
  const body = JSON.parse(rest[rest.indexOf("--body") + 1]);
  assert.deepEqual(body.containers[0].env, [{ name: "SYNTHETIC_ACCESS_KEY", secretRef: "synthetic-access-key" }, { name: "CAMPAIGN_SCENARIOS", value: "case-*,open-two-suppliers" }]);
  assert.equal(body.containers[0].image, "registry/app@sha256:abc", "the execution uses the job's own image");
  assert.equal(commands.some((args) => args.includes("update")), false, "the job definition itself is never changed");
  const rejected = await deployed({ runner, scenarios: "case-001; rm -rf" });
  assert.equal(rejected.status, "job-not-started");
});

test("a job that fails, cannot start or never finishes is reported as such, and missing evidence is never a success", async () => {
  const failedWithEvidence = await deployed({ runner: fakeRunner(["Failed"]).runner });
  assert.equal(failedWithEvidence.status, "evidence-retrieved");
  assert.match(failedWithEvidence.reason, /ended with Failed/);

  const noEvidence = await deployed({ runner: fakeRunner(["Succeeded"]).runner, pull: async () => { throw new Error("Evidence manifest returned HTTP 404"); } });
  assert.equal(noEvidence.status, "evidence-unavailable");
  assert.equal(noEvidence.evidence, null);

  const notStarted = await deployed({ runner: fakeRunner([], { startExit: 1 }).runner });
  assert.equal(notStarted.status, "job-not-started");
  assert.equal(notStarted.execution, null);

  let clock = 0;
  const timedOut = await deployed({ runner: fakeRunner([]).runner, timeoutMinutes: 1, now: () => (clock += 30_000) });
  assert.equal(timedOut.status, "job-timed-out");
  await assert.rejects(deployed({ environment: "production", runner: fakeRunner([]).runner }), /Not a synthetic promotion environment/);
});

test("the campaign workflow is manual, OIDC-only, pinned, and publishes an attested content-free result per profile", () => {
  const workflow = parse(readFileSync(new URL("../../../.github/workflows/synthetic-campaign.yml", import.meta.url), "utf8"));
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  assert.deepEqual(workflow.on.workflow_dispatch.inputs.environment.options, ["prod-sim", "qualification", "test"]);
  assert.deepEqual(workflow.on.workflow_dispatch.inputs.profiles.options, ["both", "ci-local", "deployed"]);
  assert.equal(workflow.on.workflow_dispatch.inputs.scenarios.default, "", "an empty selection runs each profile's default set");
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.equal(workflow.concurrency["cancel-in-progress"], false);
  for (const [name, job] of Object.entries(workflow.jobs)) {
    assert.equal(job["runs-on"], "ubuntu-latest");
    for (const step of job.steps) {
      if (step.uses) assert.match(step.uses, /^[\w-]+\/[\w-]+@[0-9a-f]{40}$/, `${name}: actions are pinned to a commit`);
      assert.equal(step["continue-on-error"], undefined);
      assert.ok(!JSON.stringify(step).includes("secrets."), "use OIDC, not stored credentials");
    }
  }
  for (const name of ["ci-local", "deployed"]) {
    const job = workflow.jobs[name];
    assert.equal(job.environment, "${{ inputs.environment }}");
    assert.deepEqual(job.permissions, { contents: "read", "id-token": "write" });
    assert.ok(job.steps.some((step) => step.uses?.startsWith("azure/login@")));
    const oracle = job.steps.find((step) => step.run?.includes("python -m campaign_oracle"));
    assert.equal(oracle.if, "always()", "evidence is judged even when the campaign step failed");
    assert.equal(oracle["working-directory"], "${{ github.workspace }}", "the oracle and its contracts come from this commit's checkout");
    assert.match(oracle.run, /\|\| status=\$\?[\s\S]*\[ "\$status" -le 1 \]/, "a failed check is a published result, not a failed step; not judging is a failure");
    const upload = job.steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"));
    assert.doesNotMatch(upload.with.path, /evidence/, "only the content-free result leaves the runner");
  }
  const local = workflow.jobs["ci-local"].steps.find((step) => step.run?.includes("campaign-ci-local.mjs"));
  assert.notEqual(workflow.env.CAMPAIGN_MODEL_DEPLOYMENT, workflow.env.FOUNDRY_MODEL_DEPLOYMENT);
  assert.equal(local.env.AZURE_CLIENT_ID, undefined, "the runner processes must not select a managed identity");
  assert.equal(local.env.CAMPAIGN_PYTHON, "python", "supplier-agent stages can run through the Python supplier SDK on the runner");
  assert.equal(workflow.jobs["ci-local"].env.SYNTHETIC_SUBMISSION_WINDOW_SECONDS, "240", "the ephemeral product closes AWARD-001's submission window within the run");
  assert.equal(workflow.jobs.deployed.env?.SYNTHETIC_SUBMISSION_WINDOW_SECONDS ?? workflow.env.SYNTHETIC_SUBMISSION_WINDOW_SECONDS, undefined, "the deployed profile keeps the product default");
  assert.ok(workflow.jobs["ci-local"].steps.some((step) => step.run?.includes("./supplier-sdk[agent-framework-live]")));
  assert.equal(workflow.jobs.deployed.steps.some((step) => step.run?.includes("supplier-sdk")), false, "the deployed job has no Python supplier agent");
  const remote = workflow.jobs.deployed.steps.find((step) => step.run?.includes("campaign-deployed.mjs"));
  assert.match(remote.run, /--environment "\$TARGET_ENVIRONMENT"/);
  assert.match(remote.run, /--registry "\$EVIDENCE_REGISTRY"/);
  for (const step of [local, remote]) {
    assert.equal(step.env.SCENARIOS, "${{ inputs.scenarios }}", "the input reaches the shell only as an environment variable");
    assert.match(step.run, /--scenarios "\$SCENARIOS"/);
    assert.doesNotMatch(step.run, /inputs\./);
  }
  // The browser journeys run on the runner between two fresh sign-ins, bounded in time, and only when asked for.
  const steps = workflow.jobs["ci-local"].steps;
  const journeys = steps.find((step) => step.run?.includes("tests/browser/run-journeys.mjs"));
  assert.notEqual(journeys.env.CAMPAIGN_MODEL_DEPLOYMENT, workflow.env.FOUNDRY_MODEL_DEPLOYMENT);
  assert.notEqual(journeys.env.CAMPAIGN_MODEL_DEPLOYMENT, workflow.env.CAMPAIGN_MODEL_DEPLOYMENT);
  const manifest = JSON.parse(readFileSync(new URL("../../infrastructure/shared-resources.json", import.meta.url), "utf8"));
  const actor = manifest.targets.find((target) => target.name === "foundry-actors").parameters;
  const persona = manifest.targets.find((target) => target.name === "foundry-persona").parameters;
  assert.ok(workflow.env.CAMPAIGN_MODEL_DEPLOYMENT.includes(`'${actor.deploymentName}'`));
  assert.equal(workflow.env.CAMPAIGN_MODEL_NAME, actor.modelName);
  assert.equal(workflow.env.CAMPAIGN_MODEL_VERSION, actor.modelVersion);
  assert.ok(journeys.env.CAMPAIGN_MODEL_DEPLOYMENT.includes(`'${persona.deploymentName}'`));
  assert.equal(journeys.env.CAMPAIGN_MODEL_NAME, persona.modelName);
  assert.equal(journeys.env.CAMPAIGN_MODEL_VERSION, persona.modelVersion);
  assert.deepEqual(workflow.on.workflow_dispatch.inputs.browser_journeys.options, ["auto", "only", "never"]);
  assert.equal(journeys.if, "always() && (inputs.browser_journeys == 'only' || (inputs.browser_journeys == 'auto' && inputs.scenarios == ''))");
  assert.equal(local.if, "inputs.browser_journeys != 'only'", "the journeys can run without the contract scenarios");
  assert.equal(journeys.env.AZURE_CLIENT_ID, undefined);
  assert.ok(journeys["timeout-minutes"] <= 60, "an inference token obtained at the step's start outlives the step");
  assert.match(journeys.run, /--mode scripted --evidence-dir "\$RUNNER_TEMP\/evidence"/);
  assert.match(journeys.run, /--mode model-driven --evidence-dir "\$RUNNER_TEMP\/evidence"/);
  assert.match(journeys.run, /\[ -f tests\/browser\/run-journeys\.mjs \]/, "a commit without the journeys skips the step instead of failing");
  const at = (step) => steps.indexOf(step);
  const signIns = steps.filter((step) => step.uses?.startsWith("azure/login@")).map(at);
  const judged = at(steps.find((step) => step.run?.includes("python -m campaign_oracle")));
  assert.ok(at(local) < at(journeys) && at(journeys) < judged, "the journeys' evidence is in place before the oracle judges");
  assert.ok(signIns.includes(at(journeys) - 1), "the journeys start right after a fresh sign-in");
  assert.ok(signIns.some((index) => index > at(journeys) && index < judged), "the oracle step signs in again after the journeys");
  assert.equal(workflow.jobs.deployed.steps.some((step) => step.run?.includes("run-journeys")), false, "the private environment has no browser");
  // An earlier execution's evidence can be judged again, and every profile keeps its content-free stage outcomes.
  assert.equal(workflow.on.workflow_dispatch.inputs.evidence_execution.default, "");
  assert.equal(remote.env.EVIDENCE_EXECUTION, "${{ inputs.evidence_execution }}");
  assert.match(remote.run, /\$\{EVIDENCE_EXECUTION:\+--execution "\$EVIDENCE_EXECUTION"\}/);
  for (const name of ["ci-local", "deployed"]) {
    const outcomes = workflow.jobs[name].steps.find((step) => step.run?.includes("campaign-stage-outcomes.mjs"));
    assert.equal(outcomes.if, "always()");
    assert.match(outcomes.run, new RegExp(`--output "\\$RUNNER_TEMP/result/${name}/stage-outcomes\\.json"`));
  }
  const publish = workflow.jobs.publish;
  assert.deepEqual(publish.needs, ["ci-local", "deployed"]);
  assert.equal(publish.if, "always()");
  assert.deepEqual(publish.permissions, { contents: "read", "id-token": "write", attestations: "write" });
  const attest = publish.steps.find((step) => step.uses?.startsWith("actions/attest-build-provenance@"));
  assert.match(attest.with["subject-path"], /campaign-result\.json/);
  assert.match(attest.with["subject-path"], /visible-results\.json/);
  assert.match(attest.with["subject-path"], /stage-outcomes-\*\.json/);
});
