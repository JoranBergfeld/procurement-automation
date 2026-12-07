import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { parse } from "yaml";

const workflow = (name) => parse(readFileSync(new URL(`../../../.github/workflows/${name}.yml`, import.meta.url), "utf8"));

test("both deployment layouts select the synthetic workspace profile for apps and storage jobs", () => {
  for (const file of [
    "modules/runtime-app.bicep", "modules/storage-jobs.bicep",
    "single-stage/modules/region.bicep", "single-stage/modules/storage-jobs.bicep",
  ]) {
    const source = readFileSync(new URL(`../../infrastructure/${file}`, import.meta.url), "utf8");
    assert.match(source, /\{\s*name:\s*'WORKSPACE_PROFILE',\s*value:\s*'synthetic'\s*\}/, file);
  }
});

test("both deployment layouts and the datastore runner configure the synthetic journey identities", () => {
  for (const file of ["modules/region.bicep", "single-stage/modules/region.bicep", "datastore-runner.bicep"]) {
    const source = readFileSync(new URL(`../../infrastructure/${file}`, import.meta.url), "utf8");
    for (const name of ["JOURNEY_IDENTITY", "JOURNEY_RECOVERY_OPERATOR"]) {
      assert.match(source, new RegExp(`\\{\\s*name:\\s*'${name}',\\s*value:\\s*'[^']+'\\s*\\}`), `${file}: ${name}`);
    }
  }
});

test("release builds and attests a digest before sequential environment promotion", () => {
  const release = workflow("attested-promotion");
  assert.deepEqual(Object.keys(release.on), ["workflow_dispatch"]);
  assert.deepEqual(release.permissions, { contents: "read" });
  assert.equal(release.concurrency["cancel-in-progress"], false);
  const build = release.jobs.build;
  assert.equal(build.environment, "build");
  assert.deepEqual(build.permissions, { contents: "read", "id-token": "write", attestations: "write" });
  assert.equal(build.outputs.image, "${{ steps.image.outputs.reference }}");
  const push = build.steps.find((s) => s.id === "push");
  assert.equal(push.with.push, true);
  assert.match(push.with.outputs, /push-by-digest=true/);
  assert.match(push.with.outputs, /name-canonical=true/);
  const reference = build.steps.find((s) => s.id === "image");
  assert.match(reference.env.DIGEST, /steps\.push\.outputs\.digest/);
  assert.match(reference.run, /reference=.*@\$\{DIGEST\}/);
  const provenance = build.steps.find((s) => s.uses?.startsWith("actions/attest-build-provenance@"));
  const sbom = build.steps.find((s) => s.uses?.startsWith("actions/attest-sbom@"));
  for (const step of [provenance, sbom]) {
    assert.equal(step.with["subject-digest"], "${{ steps.push.outputs.digest }}");
    assert.equal(step.with["subject-name"], "${{ env.IMAGE_NAME }}");
    assert.equal(step.with["push-to-registry"], true);
  }
  assert.equal(sbom.with["sbom-path"], "${{ runner.temp }}/sbom.spdx.json");
  const scan = build.steps.find((s) => s.uses?.startsWith("anchore/sbom-action@"));
  assert.equal(scan.with.image, "${{ steps.image.outputs.reference }}");
  assert.equal(scan.with.format, "spdx-json");
  const order = ["test", "qualification", "prod-sim"];
  for (const [index, environment] of order.entries()) {
    const job = release.jobs[environment];
    assert.deepEqual(job.needs, index === 0 ? ["build"] : ["build", order[index - 1]]);
    assert.equal(job.uses, "./.github/workflows/promote-environment.yml");
    assert.equal(job.with.environment, environment);
    assert.equal(job.with.image, "${{ needs.build.outputs.image }}");
    assert.equal(job.with["agent-version"], "${{ github.sha }}");
    assert.equal(job.if, undefined, "a failed prerequisite must block later promotion");
    assert.deepEqual(job.permissions, { contents: "read", "id-token": "write", attestations: "read" });
  }
  for (const name of ["attested-promotion"]) {
    const document = workflow(name);
    for (const job of Object.values(document.jobs)) {
      assert.equal(job["runs-on"] ?? "ubuntu-latest", "ubuntu-latest");
      for (const step of job.steps ?? []) {
        if (step.uses) assert.match(step.uses, /^[\w-]+\/[\w-]+@[0-9a-f]{40}$/);
        assert.equal(step["continue-on-error"], undefined);
        assert.ok(!JSON.stringify(step).includes("secrets."), "use OIDC, not stored credentials");
      }
    }
  }
});

test("container CI and promotion reject unpinned bases and keep the release build contract", () => {
  const ci = workflow("container-image");
  assert.ok(Object.hasOwn(ci.on, "pull_request"));
  const steps = ci.jobs["container-image"].steps;
  const guard = steps.find((step) => step.name === "Check Dockerfile image digests");
  assert.match(guard.run, /check_dockerfile_digests\.py/);
  assert.ok(steps.find((step) => step.name === "Test the digest check"));
  assert.ok(steps.find((step) => step.name === "Verify release workflow contracts"));

  const releaseSteps = workflow("attested-promotion").jobs.build.steps;
  const releaseGuard = releaseSteps.findIndex((step) => step.name === guard.name);
  assert.ok(releaseGuard > -1);
  assert.ok(releaseGuard < releaseSteps.findIndex((step) => step.uses?.startsWith("azure/login@")));
  const releaseBuild = releaseSteps.find((step) => step.id === "push");
  const ciBuild = steps.find((step) => step.name === "Build the release image without publishing it");
  assert.equal(ciBuild.uses, releaseBuild.uses);
  assert.ok(steps.indexOf(guard) < steps.indexOf(ciBuild));
  for (const key of ["context", "file", "platforms", "provenance", "sbom"]) {
    assert.deepEqual(ciBuild.with[key], releaseBuild.with[key], `${key} must match the release build`);
  }
  assert.equal(ciBuild.with.push, false);
  assert.equal(ciBuild.with.load, true);

  const dependabot = parse(readFileSync(new URL("../../../.github/dependabot.yml", import.meta.url), "utf8"));
  const docker = dependabot.updates.find((entry) => entry["package-ecosystem"] === "docker");
  assert.equal(docker.directory, "/procurement-system");
  assert.equal(docker.schedule.interval, "weekly");
});

test("locked npm tarballs use the public registry", () => {
  const lock = JSON.parse(readFileSync(new URL("../../package-lock.json", import.meta.url), "utf8"));
  for (const [name, entry] of Object.entries(lock.packages)) {
    if (entry.resolved) {
      assert.equal(new URL(entry.resolved).hostname, "registry.npmjs.org", name);
    }
  }
});

test("monitoring routing reaches the protected step and fails before provisioning when absent", () => {
  const release = workflow("attested-promotion");
  for (const environment of ["test", "qualification", "prod-sim"]) {
    assert.equal(release.jobs[environment].secrets, "inherit");
  }
  const job = workflow("promote-environment").jobs.promote;
  const initialize = job.steps.find((step) => step.name === "Initialize isolated azd environment");
  assert.equal(initialize.env.MONITORING_OWNER_EMAIL, "${{ secrets.MONITORING_OWNER_EMAIL }}");
  assert.equal(job.env.MONITORING_OWNER_EMAIL, undefined, "resolve the protected secret at step execution, not the reusable job boundary");
  const guard = /node --input-type=module -e '([^']+)'/s.exec(initialize.run);
  assert.ok(guard, "validate routing before any azd environment mutation");
  assert.ok(guard.index < initialize.run.indexOf("azd env new"));
  for (const [email, group, expected] of [
    ["", "", 1], ["   ", " \t", 1], ["owner@example.invalid", "", 0],
    ["", "/subscriptions/synthetic/resourceGroups/monitoring/providers/Microsoft.Insights/actionGroups/shared", 0],
  ]) {
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", guard[1]], {
      encoding: "utf8",
      env: {
        ...process.env, MONITORING_OWNER_EMAIL: email, MONITORING_ACTION_GROUP_ID: group,
        PROCUREMENT_COST_CENTER: "synthetic", PROCUREMENT_RESOURCE_OWNER: "procurement",
      },
    });
    assert.equal(result.status, expected, result.stderr);
    if (expected === 1) assert.match(result.stderr, /::error::Configure MONITORING_OWNER_EMAIL or MONITORING_ACTION_GROUP_ID/);
    else assert.equal(result.stdout + result.stderr, "", "never print the notification destination");
  }
  assert.equal(job.env.PROCUREMENT_COST_CENTER, "${{ vars.PROCUREMENT_COST_CENTER || 'procurement-synthetic' }}");
  assert.equal(job.env.PROCUREMENT_RESOURCE_OWNER, "${{ vars.PROCUREMENT_RESOURCE_OWNER || 'JoranBergfeld' }}");
  for (const [costCenter, owner] of [[undefined, undefined], ["", ""], ["synthetic", "procurement"]]) {
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", guard[1]], {
      encoding: "utf8",
      env: {
        ...process.env, MONITORING_OWNER_EMAIL: "owner@example.invalid", PROCUREMENT_COST_CENTER: costCenter, PROCUREMENT_RESOURCE_OWNER: owner,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout + result.stderr, "");
  }
  assert.doesNotMatch(initialize.run, /cost-anomaly|deployment sub/);
});

test("SQL administrator group configuration lives only in the owner-gated data job", () => {
  const promotion = workflow("promote-environment");
  const release = promotion.jobs.promote;
  const data = promotion.jobs.data;
  for (const name of ["PROCUREMENT_SQL_ADMIN_GROUP_ID", "PROCUREMENT_SQL_ADMIN_GROUP_NAME"]) {
    assert.equal(data.env[name], `\${{ vars.${name} }}`);
    assert.equal(release.env[name], undefined, "the release job never sees SQL administration settings");
  }
  assert.doesNotMatch(JSON.stringify(release), /SQL_ADMIN/);
  const check = data.steps.find((step) => step.name === "Check the data custodian configuration");
  const guard = /node --input-type=module -e '([^']+)'/s.exec(check.run);
  assert.ok(data.steps.indexOf(check) < data.steps.findIndex((s) => s.uses?.startsWith("azure/login@")), "validate before signing in");
  for (const [id, name, expected] of [
    ["", "SQL administrators", 1], ["not-a-guid", "SQL administrators", 1],
    ["00112233-4455-6677-8899-aabbccddeeff", " ", 1],
    ["00112233-4455-6677-8899-aabbccddeeff", "SQL administrators", 0],
  ]) {
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", guard[1]], {
      encoding: "utf8",
      env: { ...process.env, PROCUREMENT_SQL_ADMIN_GROUP_ID: id, PROCUREMENT_SQL_ADMIN_GROUP_NAME: name },
    });
    assert.equal(result.status, expected, result.stderr);
    if (expected) assert.match(result.stderr, /Configure the SQL administrator group ID and name/);
  }
});
test("each protected environment uses OIDC and the existing verifying, ledger-writing promotion CLI", () => {
  const promotion = workflow("promote-environment");
  assert.deepEqual(Object.keys(promotion.on), ["workflow_call"]);
  for (const name of ["environment", "image", "agent-version"]) {
    assert.deepEqual(promotion.on.workflow_call.inputs[name], { required: true, type: "string" });
  }
  assert.deepEqual(promotion.permissions, { contents: "read", "id-token": "write", attestations: "read" });
  const job = promotion.jobs.promote;
  assert.equal(job.environment, "${{ inputs.environment }}");
  assert.equal(job["runs-on"], "ubuntu-latest");
  assert.equal(job.defaults.run["working-directory"], "procurement-system");
  assert.equal(job.env.IMAGE_REFERENCE, "${{ inputs.image }}");
  assert.equal(job.env.TARGET_ENVIRONMENT, "${{ inputs.environment }}");
  assert.equal(job.env.GH_TOKEN, "${{ github.token }}");
  for (const name of ["AZURE_CLIENT_ID", "AZURE_TENANT_ID", "AZURE_SUBSCRIPTION_ID"]) {
    assert.equal(job.env[name], `\${{ vars.${name} }}`);
  }
  const login = job.steps.find((s) => s.uses?.startsWith("azure/login@"));
  for (const name of ["client-id", "tenant-id", "subscription-id"]) {
    assert.equal(login.with[name], `\${{ vars.AZURE_${name.replaceAll("-", "_").toUpperCase()} }}`);
  }
  const registryLogin = job.steps.find((s) => s.name === "Authenticate to the attestation registry");
  assert.match(registryLogin.run, /az acr login.*--subscription "\$AZURE_SUBSCRIPTION_ID"/);
  const auth = job.steps.find((s) => s.name === "Authenticate azd with OIDC");
  assert.match(auth.run, /azd auth login/);
  assert.match(auth.run, /--federated-credential-provider github/);
  const initialize = job.steps.find((s) => s.name === "Initialize isolated azd environment");
  assert.match(initialize.run, /azd env new "\$TARGET_ENVIRONMENT".*--subscription "\$AZURE_SUBSCRIPTION_ID"/);
  for (const name of ["AZURE_RESOURCE_GROUP", "PROCUREMENT_REGISTRY_RESOURCE_ID"]) {
    assert.match(initialize.run, new RegExp(`azd env set ${name} `));
  }
  const data = promotion.jobs.data;
  // The data custodian signs in through its own protected environment, after the release scope is in place.
  assert.equal(data.needs, "promote");
  assert.equal(data.environment, "${{ inputs.environment }}-data");
  for (const name of ["AZURE_CLIENT_ID", "AZURE_TENANT_ID", "AZURE_SUBSCRIPTION_ID"]) assert.equal(data.env[name], `\${{ vars.${name} }}`);
  assert.ok(data.steps.some((s) => s.name === "Authenticate to the attestation registry"));
  // PROCUREMENT_SQL_IDENTITY_SPLIT, an environment variable defaulting to disabled, selects the shape; the data job runs only when enabled.
  assert.equal(job.env.PROCUREMENT_SQL_IDENTITY_SPLIT, "${{ vars.PROCUREMENT_SQL_IDENTITY_SPLIT || 'disabled' }}");
  assert.equal(initialize.id, "initialize");
  assert.match(initialize.run, /case "\$PROCUREMENT_SQL_IDENTITY_SPLIT" in\s+disabled\|enabled\) ;;\s+\*\) echo "::error::PROCUREMENT_SQL_IDENTITY_SPLIT must be disabled or enabled"; exit 1 ;;/);
  assert.match(initialize.run, /echo "sql-identity-split=\$PROCUREMENT_SQL_IDENTITY_SPLIT" >> "\$GITHUB_OUTPUT"/);
  assert.match(initialize.run, /azd env set PROCUREMENT_SQL_IDENTITY_SPLIT "\$PROCUREMENT_SQL_IDENTITY_SPLIT"/);
  // Front Door origin and sign-in settings come from the protected environment; unset keeps the app internal with mock sign-in.
  assert.equal(job.env.PROCUREMENT_FRONT_DOOR_ORIGIN_MODE, "${{ vars.PROCUREMENT_FRONT_DOOR_ORIGIN_MODE || 'disabled' }}");
  assert.equal(job.env.PROCUREMENT_AUTH_MODE, "${{ vars.PROCUREMENT_AUTH_MODE || 'mock' }}");
  for (const name of ["PROCUREMENT_FRONT_DOOR_ORIGIN_MODE", "PROCUREMENT_FRONT_DOOR_ID", "PROCUREMENT_AUTH_MODE",
    "PROCUREMENT_ENTRA_CLIENT_ID", "PROCUREMENT_PUBLIC_BASE_URL", "PROCUREMENT_ENTRA_BOOTSTRAP_ADMIN_OID"]) {
    assert.match(initialize.run, new RegExp(`azd env set ${name} "\\$${name}" -e "\\$TARGET_ENVIRONMENT"`));
  }
  assert.match(initialize.run, /PROCUREMENT_FRONT_DOOR_ORIGIN_MODE must be disabled or enabled/);
  assert.equal(job.outputs["sql-identity-split"], "${{ steps.initialize.outputs.sql-identity-split }}");
  assert.equal(data.if, "needs.promote.outputs.sql-identity-split == 'enabled'");
  for (const [current, name, split, stage] of [[job, "Verify and promote the attested digest", '"\\$PROCUREMENT_SQL_IDENTITY_SPLIT"', '"\\$\\{stages\\[@\\]\\}"'],
    [data, "Verify and promote the attested digest to the data scope", "enabled", "--stages data"]]) {
    const deploy = current.steps.find((s) => s.name === name);
    assert.match(deploy.run, /npm run deploy:promote --/);
    for (const flag of ['--image "\\$IMAGE_REFERENCE"', '--agent-version "\\$AGENT_VERSION"', '--environments "\\$TARGET_ENVIRONMENT"', `--sql-identity-split ${split} `, `${stage} `, '--execute', '--subscription "\\$AZURE_SUBSCRIPTION_ID"', '--ledger promotion-ledger.jsonl']) {
      assert.match(deploy.run, new RegExp(flag));
    }
    if (current === data) assert.match(deploy.run, /--release-resource-group "\$TARGET_RESOURCE_GROUP"/);
    assert.ok(!current.steps.some((s) => /azd (provision|deploy)\b|az deployment/.test(s.run ?? "")), "do not bypass attestation verification");
    const ledger = current.steps.find((s) => s.uses?.startsWith("actions/upload-artifact@"));
    assert.equal(ledger.if, "always()");
    assert.equal(ledger.with.path, "procurement-system/promotion-ledger.jsonl");
    assert.equal(ledger.with["if-no-files-found"], "error");
    assert.equal(ledger.with.name, `promotion-ledger-\${{ inputs.environment }}${current === data ? "-data" : ""}-\${{ github.run_attempt }}`);
    for (const step of current.steps) {
      if (step.uses) assert.match(step.uses, /^[\w-]+\/[\w-]+@[0-9a-f]{40}$/);
      assert.equal(step["continue-on-error"], undefined);
      const secretReferences = JSON.stringify(step).match(/secrets\.[A-Z_]+/g) ?? [];
      assert.deepEqual(secretReferences, step === initialize ? ["secrets.MONITORING_OWNER_EMAIL"] : [],
        "the notification destination is not an Azure login credential");
    }
  }
});

test("shared resources use a signed bundle, an owner-reviewed plan, and a distinct protected deploy identity", () => {
  const release = workflow("attested-promotion");
  assert.deepEqual(release.on.workflow_dispatch.inputs.target.options, ["application", "shared"]);
  assert.equal(release.on.workflow_dispatch.inputs.target.default, "application");
  assert.equal(release.jobs.build.if, "inputs.target != 'shared'");
  assert.equal(release.on.workflow_dispatch.inputs["shared-manifest"].default, "shared-resources.json");
  const preflight = release.jobs["shared-preflight"];
  assert.equal(preflight.if, "inputs.target == 'shared'");
  assert.match(preflight.steps[0].run, /refs\/heads\/main/);
  assert.match(preflight.steps[0].run, /required_reviewers/);
  assert.match(preflight.steps[0].run, /can_admins_bypass == false/);
  assert.match(preflight.steps[0].run, /prevent_self_review == false/);
  assert.match(preflight.steps[0].run, /\.reviewers \| length == 1/);
  assert.match(preflight.steps[0].run, /deployment-branch-policies/);
  assert.match(preflight.steps[0].run, /environments\/shared-preview/);
  const build = release.jobs["build-shared"];
  assert.deepEqual(build.needs, ["shared-preflight"]);
  assert.equal(build.environment, "build");
  const compile = build.steps.find((step) => step.name === "Compile the reviewed shared-resource bundle");
  assert.equal(compile.env.SHARED_MANIFEST, "${{ inputs.shared-manifest }}");
  assert.match(compile.run, /--manifest "\$SHARED_MANIFEST"/);
  assert.ok(!compile.run.includes("${{"), "dispatch input must not be interpolated into shell code");
  assert.ok(build.steps.some((step) => step.uses?.startsWith("actions/attest-build-provenance@") &&
    step.with["subject-path"].endsWith("/shared-resources.tar")));
  const sbom = build.steps.find((step) => step.uses?.startsWith("actions/attest-sbom@"));
  assert.ok(sbom.with["subject-path"].endsWith("/shared-resources.tar"));
  assert.ok(sbom.with["sbom-path"].endsWith("/shared-sbom.spdx.json"));
  assert.equal(build.steps.find((step) => step.uses?.startsWith("anchore/sbom-action@")).with.format, "spdx-json");
  for (const [name, environment] of [["shared-plan", "shared-preview"], ["shared-deploy", "shared"]]) {
    const job = release.jobs[name];
    assert.equal(job.environment, environment);
    const verification = job.steps.findIndex((step) => step.name === "Verify the exact bundle and its release signer");
    const login = job.steps.findIndex((step) => step.uses?.startsWith("azure/login@"));
    assert.ok(verification >= 0 && verification < login);
    for (const constraint of ["--signer-workflow", "--source-digest", "--source-ref", "--deny-self-hosted-runners", "--predicate-type"]) {
      assert.match(job.steps[verification].run, new RegExp(constraint));
    }
  }
  assert.deepEqual(release.jobs["shared-deploy"].needs, ["shared-plan", "shared-retire"]);
  assert.equal(release.jobs["shared-plan"].outputs.preview_client_id, "${{ steps.identity.outputs.client_id }}");
  const identityGuard = release.jobs["shared-deploy"].steps.findIndex((step) =>
    step.name === "Require separate preview and deployment identities");
  assert.ok(identityGuard >= 0 && identityGuard < release.jobs["shared-deploy"].steps.findIndex((step) =>
    step.uses?.startsWith("azure/login@")));
  assert.match(release.jobs["shared-deploy"].steps[identityGuard].run, /\$\{PREVIEW_CLIENT_ID,,\}.*!=.*\$\{DEPLOY_CLIENT_ID,,\}/);
  assert.match(release.jobs["shared-deploy"].steps.at(-1).run, /apply[\s\S]*--approved-plan/);
});

test("shared deployment rejects matching or invalid Azure client IDs", () => {
  const deploy = workflow("attested-promotion").jobs["shared-deploy"];
  const guard = deploy.steps.find((step) => step.name === "Require separate preview and deployment identities").run;
  const preview = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  for (const [candidate, expected] of [
    ["bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", 0],
    [preview, 1], [preview.toUpperCase(), 1], ["", 1], ["not-a-uuid", 1],
  ]) {
    const result = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", guard], {
      encoding: "utf8", env: { ...process.env, PREVIEW_CLIENT_ID: preview, DEPLOY_CLIENT_ID: candidate },
    });
    assert.equal(result.status, expected, result.stderr || result.error?.message);
  }
});

test("non-EU model deletion has its own owner-gated identity and precedes shared deployment", () => {
  const release = workflow("attested-promotion");
  const plan = release.jobs["shared-plan"];
  assert.equal(plan.outputs.retirements_pending, "${{ steps.retirements.outputs.pending }}");
  const preflight = release.jobs["shared-retirement-preflight"];
  assert.equal(preflight.if, "needs.shared-plan.outputs.retirements_pending == 'true'");
  for (const rule of [/environment=shared-retirement/, /can_admins_bypass == false/, /\.reviewers \| length == 1/,
    /\.\[0\]\.name == "main"/]) assert.match(preflight.steps[0].run, rule);
  const retire = release.jobs["shared-retire"];
  assert.deepEqual(retire.needs, ["shared-plan", "shared-retirement-preflight"]);
  assert.equal(retire.environment, "shared-retirement");
  assert.deepEqual(retire.permissions, { contents: "read", "id-token": "write", attestations: "read" });
  const index = (predicate) => retire.steps.findIndex(predicate);
  const verification = index((step) => step.name === "Verify the exact bundle and its release signer");
  const guard = index((step) => step.name === "Require separate preview and deletion identities");
  const login = index((step) => step.uses?.startsWith("azure/login@"));
  assert.ok(verification >= 0 && verification < guard && guard < login);
  assert.match(retire.steps.at(-1).run, /shared-resources\.mjs" retire[\s\S]*--approved-plan/);
  const deploy = release.jobs["shared-deploy"];
  assert.match(deploy.if, /retirements_pending == 'false' \|\| needs\.shared-retire\.result == 'success'/);

  const deployGuard = deploy.steps.find((step) => step.name === "Require separate preview and deployment identities").run;
  const [preview, retirer, deployer] = ["a", "b", "c"].map((c) => `${c.repeat(8)}-${c.repeat(4)}-${c.repeat(4)}-${c.repeat(4)}-${c.repeat(12)}`);
  for (const [retireId, expected] of [["", 0], [retirer, 0], [deployer, 1], [deployer.toUpperCase(), 1]]) {
    const result = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", deployGuard], {
      encoding: "utf8",
      env: { ...process.env, PREVIEW_CLIENT_ID: preview, RETIRE_CLIENT_ID: retireId, DEPLOY_CLIENT_ID: deployer },
    });
    assert.equal(result.status, expected, result.stderr || result.error?.message);
  }
});

test("pull requests and scheduled drift use the preview identity, never the deploy identity", () => {
  const preview = workflow("shared-resource-what-if");
  assert.ok(Object.hasOwn(preview.on, "pull_request") && Object.hasOwn(preview.on, "schedule"));
  assert.ok(preview.on.pull_request.paths.includes("procurement-system/infrastructure/**"));
  assert.ok(preview.on.pull_request.paths.includes("procurement-system/scripts/shared-resources.mjs"));
  assert.match(preview.jobs["fork-preview-unavailable"].steps[0].run, /exit 1/);
  assert.match(preview.jobs["preview-preflight"].steps[0].run, /environments\/shared-preview/);
  const job = preview.jobs["what-if"];
  assert.deepEqual(job.needs, ["preview-preflight"]);
  assert.equal(job.environment, "shared-preview");
  const compile = job.steps.find((step) => step.name === "Compile before Azure sign-in");
  assert.equal(compile.env.SHARED_MANIFEST, "${{ inputs.shared-manifest || 'shared-resources.json' }}");
  assert.match(compile.run, /--manifest "\$SHARED_MANIFEST"/);
  assert.deepEqual(job.permissions, { contents: "read", "id-token": "write" });
  assert.match(job.steps.find((step) => step.name === "Preview the candidate or check scheduled drift").run, /--drift/);
  assert.ok(!job.steps.some((step) => /\bapply\b|deployment group create/.test(step.run ?? "")));
  assert.ok(job.steps.every((step) => !step.uses || /^[\w-]+\/[\w-]+@[0-9a-f]{40}$/.test(step.uses)));
});

test("the release step passes --stages release only when the SQL identity split is enabled", (t) => {
  const bash = spawnSync("bash", ["-c", "true"]);
  if (bash.error || bash.status !== 0) return t.skip("bash is not available");
  const deploy = workflow("promote-environment").jobs.promote.steps.find((s) => s.name === "Verify and promote the attested digest");
  const script = deploy.run.replace("npm run deploy:promote --", "printf '%s\\n'");
  const argv = (split) => {
    const result = spawnSync("bash", ["-c", script], { env: { ...process.env, PROCUREMENT_SQL_IDENTITY_SPLIT: split, IMAGE_REFERENCE: "image",
      AGENT_VERSION: "agent", TARGET_ENVIRONMENT: "test", AZURE_SUBSCRIPTION_ID: "subscription" }, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim().split(/\r?\n/);
  };
  const disabled = argv("disabled");
  assert.deepEqual(disabled, ["--image", "image", "--agent-version", "agent", "--environments", "test", "--sql-identity-split", "disabled",
    "--execute", "--subscription", "subscription", "--ledger", "promotion-ledger.jsonl"], "single-stage promotion, unchanged, with no empty argument");
  const enabled = argv("enabled");
  assert.deepEqual(enabled.slice(6, 10), ["--sql-identity-split", "enabled", "--stages", "release"]);
});
