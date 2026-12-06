import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { collectEnvironment, readLedgers } from "../../src/deployment/collector.ts";

const SUB = "00000000-0000-0000-0000-000000000001";
const IMAGE = "cr.azurecr.io/procurement/officer-workspace@sha256:" + "b".repeat(64);
const IMMUTABLE_SUBJECT = "repo:JoranBergfeld@6608305/procurement-automation@1456592023:environment:qualification";

function collectReport(environments, failures = {}) {
  const directory = mkdtempSync(join(tmpdir(), "collector-"));
  const emptyLedger = join(directory, "promotion-ledger.jsonl");
  writeFileSync(emptyLedger, "");
  const hook = `import child from "node:child_process";
    import { EventEmitter } from "node:events";
    import { syncBuiltinESMExports } from "node:module";
    const failures = ${JSON.stringify(failures)};
    child.spawn = (command, args) => {
      const call = [command, ...args].join(" ");
      const process = new EventEmitter();
      process.stdout = new EventEmitter();
      process.stderr = new EventEmitter();
      queueMicrotask(() => {
        const environment = /rg-procurement-(.+?)-ab12(?:-data)? /.exec(call + " ")?.[1];
        const failure = failures[environment];
        if (call.includes("account show")) {
          process.stdout.emit("data", ${JSON.stringify(SUB)});
        } else {
          if (!environment || !/containerapp (list|revision list)|keyvault list|identity list/.test(call))
            throw new Error("Unexpected Azure call: " + call);
          if (failure === "denied") {
            process.stderr.emit("data", "AuthorizationFailed");
            process.emit("close", 3);
            return;
          }
          process.stdout.emit("data", JSON.stringify(call.includes("containerapp list") && failure !== "empty"
            ? [{ name: "primary", location: "swedencentral", tags: { "procurement-region-role": "primary" } }]
            : []));
        }
        process.emit("close", 0);
      });
      return process;
    };
    syncBuiltinESMExports();`;
  const result = spawnSync(process.execPath, [
    "--import", `data:text/javascript,${encodeURIComponent(hook)}`,
    fileURLToPath(new URL("../../scripts/collect-deployment-evidence.mjs", import.meta.url)),
    "--subscription", SUB, "--environments", environments,
    "--ledger", emptyLedger,
    ...environments.split(",").flatMap((name) => ["--resource-group", `${name}=rg-procurement-${name}-ab12`]),
  ], { encoding: "utf8", timeout: 60000 });
  rmSync(directory, { recursive: true, force: true });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("collecting only test reports omitted promotion stages as missing prerequisites", () => {
  const report = collectReport("test");
  assert.deepEqual(report.observation_gaps, [
    { environment: "qualification", error: "required environment observation not collected" },
    { environment: "prod-sim", error: "required environment observation not collected" },
  ]);
  assert.ok(Object.values(report.evidence).every((value) => value === null));
  assert.equal(report.contract, "DEPLOY-001");
  assert.equal(report.synthetic_only, true);
  assert.equal(report.contract_approved, false);
});

test("requested failed and empty observations retain their diagnostic gaps", () => {
  const report = collectReport("test,qualification,prod-sim", { qualification: "denied", "prod-sim": "empty" });
  assert.deepEqual(report.observation_gaps, [
    { environment: "qualification", error: "az containerapp list failed: AuthorizationFailed" },
    { environment: "prod-sim", error: "no regional apps observed" },
  ]);
  assert.ok(Object.values(report.evidence).every((value) => value === null));
});

test("complete observations for every promotion stage have no observation gaps", () => {
  const report = collectReport("test,qualification,prod-sim");
  assert.deepEqual(report.observation_gaps, []);
  assert.deepEqual(report.evidence["deployment.promotion.ordered_environment_digests"].map((stage) => stage.environment),
    ["test", "qualification", "prod-sim"]);
});

function fakeAzure() {
  const calls = [];
  const responses = {
    "containerapp list": [
      { name: "ca-procurement-q-pri", location: "Sweden Central", tags: { "procurement-region-role": "primary" },
        properties: { template: { containers: [{ env: [{ name: "SYNTHETIC_ONLY", value: "true" }, { name: "SYNTHETIC_ACCESS_KEY", secretRef: "synthetic-access-key" }] }] } } },
      { name: "ca-procurement-q-sby", location: "West Europe", tags: { "procurement-region-role": "warm-standby" },
        properties: { template: { containers: [{ env: [{ name: "SYNTHETIC_ONLY", value: "true" }] }] } } },
    ],
    "containerapp revision": [{ name: "rev-1", properties: { template: { containers: [{ image: IMAGE }] }, createdTime: "2026-01-01T00:00:00Z", active: true } }],
    "keyvault list": [{ id: "/vaults/kv-pri", location: "swedencentral" }, { id: "/vaults/kv-sby", location: "westeurope" }],
    "identity list": [
      { name: "id-procurement-q-runtime", principalId: "p-runtime", clientId: "c-runtime" },
      { name: "id-procurement-q-migration", principalId: "p-migration", clientId: "c-migration" },
      { name: "id-procurement-q-deployment", principalId: "p-deploy" },
      { name: "id-procurement-qualification-release", principalId: "p-release" },
    ],
  };
  const credentials = {
    "id-procurement-q-deployment": [{ subject: "repo:JoranBergfeld/procurement-automation:environment:qualification" }],
    "id-procurement-qualification-release": [
      { subject: "repo:JoranBergfeld/procurement-automation:environment:qualification" },
      { subject: IMMUTABLE_SUBJECT },
    ],
  };
  const runner = async (command, args) => {
    calls.push([command, ...args]);
    const key = args.slice(0, 2).join(" ");
    if (key === "identity federated-credential") {
      return { exitCode: 0, stdout: JSON.stringify(credentials[args[args.indexOf("--identity-name") + 1]] ?? []), stderr: "" };
    }
    return { exitCode: 0, stdout: JSON.stringify(responses[key] ?? []), stderr: "" };
  };
  return { calls, runner };
}

test("the collector reads ARM state read-only with an explicit subscription and builds an observer snapshot", async () => {
  const { calls, runner } = fakeAzure();
  const observed = await collectEnvironment({ runner, subscriptionId: SUB, environment: "qualification", resourceGroup: "rg-procurement-qualification-synthetic" });

  for (const call of calls) {
    assert.equal(call[0], "az");
    assert.ok(call.some((a) => a === "list" || a === "show"), `non read-only call: ${call.join(" ")}`);
    assert.equal(call[call.indexOf("--subscription") + 1], SUB);
    const group = call[call.indexOf("--resource-group") + 1];
    assert.ok(["rg-procurement-qualification-synthetic", "rg-procurement-qualification-synthetic-data"].includes(group), group);
    // The officer workspaces and SQL-capable identities live only in the owner-gated data scope.
    if (call[1] === "containerapp") assert.equal(group, "rg-procurement-qualification-synthetic-data");
    if (call[1] === "keyvault") assert.equal(group, "rg-procurement-qualification-synthetic");
  }
  assert.equal(observed.complete, true);
  assert.deepEqual(observed.regions.map((r) => [r.location, r.role]), [["swedencentral", "primary"], ["westeurope", "warm-standby"]]);
  assert.deepEqual(observed.regions[0].revisions, [{ name: "rev-1", image: IMAGE, created: "2026-01-01T00:00:00Z", active: true }]);
  assert.deepEqual(observed.regions[0].runtime_env, { SYNTHETIC_ONLY: "true", SYNTHETIC_ACCESS_KEY: undefined });
  assert.deepEqual(observed.regions[1].vaults, [{ id: "/vaults/kv-sby" }]);
  assert.deepEqual(observed.federated_subjects, [IMMUTABLE_SUBJECT]);
  assert.deepEqual(observed.runtime_principal_ids, ["p-runtime"]);
  assert.deepEqual(observed.migration_principal_ids, ["p-migration"]);
});

test("OIDC subjects come only from the release identity's immutable, environment-scoped credential", async () => {
  const subjectsFor = async (credentials) => {
    const runner = async (command, args) => {
      const key = args.slice(0, 2).join(" ");
      if (key === "identity list") return { exitCode: 0, stdout: JSON.stringify([
        { name: "id-procurement-q-deployment", principalId: "p-deploy" },
        { name: "id-procurement-qualification-release", principalId: "p-release" },
      ]), stderr: "" };
      if (key === "identity federated-credential") {
        assert.equal(args[args.indexOf("--identity-name") + 1], "id-procurement-qualification-release",
          "the template deployment identity is not what the workflow logs in with");
        return { exitCode: 0, stdout: JSON.stringify(credentials), stderr: "" };
      }
      return fakeAzure().runner(command, args);
    };
    return (await collectEnvironment({ runner, subscriptionId: SUB, environment: "qualification", resourceGroup: "rg-procurement-qualification-synthetic" })).federated_subjects;
  };
  assert.deepEqual(await subjectsFor([
    { subject: "repo:JoranBergfeld/procurement-automation:environment:qualification" },
    { subject: IMMUTABLE_SUBJECT },
  ]), [IMMUTABLE_SUBJECT]);
  assert.deepEqual(await subjectsFor([
    { subject: "repo:JoranBergfeld/procurement-automation:environment:qualification" },
    { subject: "repo:JoranBergfeld@6608305/procurement-automation@1456592023:environment:prod-sim" },
  ]), [], "a mutable subject or another environment's subject is not evidence of the presented subject");
});

test("a failed read marks the environment incomplete instead of inventing absence", async () => {
  const runner = async () => ({ exitCode: 3, stdout: "", stderr: "ResourceGroupNotFound" });
  const observed = await collectEnvironment({ runner, subscriptionId: SUB, environment: "test", resourceGroup: "rg-procurement-test-synthetic" });
  assert.equal(observed.complete, false);
  assert.match(observed.error, /ResourceGroupNotFound/);
});

test("SQL permission evidence is collected only from successful probe jobs with the expected managed identity", async () => {
  const azure = fakeAzure();
  const runner = async (command, args) => {
    for (const arg of args) assert.doesNotMatch(arg, /[|&<>^]/, "Windows runs az through cmd.exe, which would interpret these");
    const key = args.slice(0, 3).join(" ");
    if (key === "containerapp job list") return { exitCode: 0, stdout: JSON.stringify(["runtime", "migration"].map((role) => ({
      name: `job-probe-${role}`, tags: { "procurement-store-job": `probe-${role}` },
      identity: { userAssignedIdentities: { [`/identities/${role}`]: { principalId: `p-${role}` } } },
      properties: { template: { containers: [{ name: `sql-probe-${role}`, image: IMAGE }] } },
    }))), stderr: "" };
    if (key === "containerapp job execution") return { exitCode: 0, stdout: JSON.stringify([
      { name: "probe-execution", properties: { status: "Succeeded", startTime: "2026-01-02T00:00:00Z" } },
    ]), stderr: "" };
    if (key === "monitor log-analytics workspace") return { exitCode: 0, stdout: JSON.stringify([{ customerId: "ws-customer" }]), stderr: "" };
    if (args[0] === "rest") {
      assert.equal(args[args.indexOf("--method") + 1], "post");
      assert.equal(args[args.indexOf("--url") + 1], "https://api.loganalytics.io/v1/workspaces/ws-customer/query");
      assert.equal(args[args.indexOf("--resource") + 1], "https://api.loganalytics.io");
      assert.equal(args[args.indexOf("--subscription") + 1], SUB);
      const body = args[args.indexOf("--body") + 1];
      assert.match(body, /^@/, "the query body is passed by file so cmd.exe never parses KQL pipes");
      const { query } = JSON.parse(readFileSync(body.slice(1), "utf8"));
      const role = /JobName == 'job-probe-(\w+)'/.exec(query)[1];
      assert.match(query, /ContainerGroupName startswith 'probe-execution-'/);
      assert.match(query, new RegExp(`ContainerName == 'sql-probe-${role}'`));
      return { exitCode: 0, stdout: JSON.stringify({ tables: [{ rows: [["starting"], [JSON.stringify({
        source: "azure-sql", observed_at: "2026-01-02T00:00:01Z", database: "procurement",
        store: "whole-sqlite-checkpoint-in-one-azure-sql-row", permissions: { client_id: `c-${role}` },
      })]] }] }), stderr: "" };
    }
    const result = await azure.runner(command, args);
    if (args.slice(0, 2).join(" ") === "containerapp list") {
      const apps = JSON.parse(result.stdout);
      apps[0].properties.template.containers[0].env.push({ name: "WORKSPACE_STORAGE", value: "azure-sql-checkpoint" });
      result.stdout = JSON.stringify(apps);
    }
    return result;
  };
  const observed = await collectEnvironment({ runner, subscriptionId: SUB, environment: "qualification", resourceGroup: "rg-procurement-qualification-synthetic" });
  assert.equal(observed.complete, true);
  assert.equal(observed.datastore.runtime.permissions.client_id, "c-runtime");
  assert.equal(observed.datastore.migration.permissions.client_id, "c-migration");
  const mismatchedIdentity = async (command, args) => {
    const result = await runner(command, args);
    if (args.slice(0, 3).join(" ") === "containerapp job list") {
      const jobs = JSON.parse(result.stdout);
      jobs[0].identity.userAssignedIdentities["/identities/runtime"].principalId = "unrelated-identity";
      result.stdout = JSON.stringify(jobs);
    }
    return result;
  };
  const rejected = await collectEnvironment({ runner: mismatchedIdentity, subscriptionId: SUB, environment: "qualification", resourceGroup: "rg-procurement-qualification-synthetic" });
  assert.equal(rejected.complete, true, "ARM completeness does not hide a distinct SQL observation gap");
  assert.equal(rejected.datastore.runtime, undefined);
  assert.match(rejected.datastore.error, /identity or release does not match/);
  const missingExecutionTime = async (command, args) => {
    const result = await runner(command, args);
    if (args.slice(0, 3).join(" ") === "containerapp job execution") {
      result.stdout = JSON.stringify([{ name: "probe-execution", properties: { status: "Succeeded" } }]);
    }
    return result;
  };
  const unknownFreshness = await collectEnvironment({ runner: missingExecutionTime, subscriptionId: SUB, environment: "qualification", resourceGroup: "rg-procurement-qualification-synthetic" });
  assert.equal(unknownFreshness.datastore.runtime, undefined);
  assert.match(unknownFreshness.datastore.error, /execution time/);
  // A gap says which of its causes was observed, so an operator can tell log lag from a probe that predates the release.
  const notIngested = async (command, args) => args[0] === "rest"
    ? { exitCode: 0, stdout: JSON.stringify({ tables: [{ rows: [["starting"]] }] }), stderr: "" } : runner(command, args);
  assert.match((await collectEnvironment({ runner: notIngested, subscriptionId: SUB, environment: "qualification", resourceGroup: "rg-procurement-qualification-synthetic" })).datastore.error,
    /Missing or stale SQL runtime probe result: execution probe-execution has no probe output in the workspace yet/);
  const beforeRelease = async (command, args) => {
    const result = await runner(command, args);
    if (args.slice(0, 3).join(" ") === "containerapp revision list") {
      const revisions = JSON.parse(result.stdout);
      for (const revision of revisions) revision.properties.createdTime = "2026-01-03T00:00:00Z";
      result.stdout = JSON.stringify(revisions);
    }
    return result;
  };
  assert.match((await collectEnvironment({ runner: beforeRelease, subscriptionId: SUB, environment: "qualification", resourceGroup: "rg-procurement-qualification-synthetic" })).datastore.error,
    /Missing or stale SQL runtime probe result: observed 2026-01-02T00:00:01Z, before the active revision created 2026-01-03T00:00:00Z/);
});

test("migration runs pair the migrate job's successful executions with the statement each execution logged", async () => {
  const azure = fakeAzure();
  const other = "cr.azurecr.io/procurement/officer-workspace@sha256:" + "c".repeat(64);
  const statement = (image, applied) => JSON.stringify({ source: "schema-migration", image, completed_at: "2026-01-02T00:00:20Z", applied,
    primary_only: true, additive: true, replication: { mode: "single-region" }, replication_wait_required: false, replication_wait_completed: false });
  const queries = [];
  let migrateIdentity = "p-migration";
  const runner = async (command, args) => {
    for (const arg of args) assert.doesNotMatch(arg, /[|&<>^]/, "Windows runs az through cmd.exe, which would interpret these");
    const key = args.slice(0, 3).join(" ");
    if (key === "containerapp job list") return { exitCode: 0, stdout: JSON.stringify([
      ...["runtime", "migration"].map((role) => ({
        name: `job-probe-${role}`, tags: { "procurement-store-job": `probe-${role}` },
        identity: { userAssignedIdentities: { [`/identities/${role}`]: { principalId: `p-${role}` } } },
        properties: { template: { containers: [{ name: `sql-probe-${role}`, image: IMAGE }] } },
      })),
      { name: "job-q-migrate", tags: { "procurement-store-job": "migrate" },
        identity: { userAssignedIdentities: { "/identities/migration": { principalId: migrateIdentity } } },
        properties: { template: { containers: [{ name: "sql-migrate", image: IMAGE }] } } },
    ]), stderr: "" };
    if (key === "containerapp job execution") {
      if (args[args.indexOf("--name") + 1] === "job-q-migrate") return { exitCode: 0, stdout: JSON.stringify([
        { name: "migrate-new", properties: { status: "Succeeded", startTime: "2026-01-02T00:00:05Z", endTime: "2026-01-02T00:00:25Z",
          template: { containers: [{ image: IMAGE }] } } },
        { name: "migrate-failed", properties: { status: "Failed", startTime: "2026-01-02T00:00:01Z", endTime: "2026-01-02T00:00:02Z",
          template: { containers: [{ image: IMAGE }] } } },
        { name: "migrate-old", properties: { status: "Succeeded", startTime: "2026-01-01T00:00:05Z", endTime: "2026-01-01T00:00:25Z",
          template: { containers: [{ image: other }] } } },
      ]), stderr: "" };
      return { exitCode: 0, stdout: JSON.stringify([{ name: "probe-execution", properties: { status: "Succeeded", startTime: "2026-01-02T00:00:00Z" } }]), stderr: "" };
    }
    if (key === "monitor log-analytics workspace") return { exitCode: 0, stdout: JSON.stringify([{ customerId: "ws-customer" }]), stderr: "" };
    if (args[0] === "rest") {
      const { query, timespan } = JSON.parse(readFileSync(args[args.indexOf("--body") + 1].slice(1), "utf8"));
      queries.push(query);
      if (query.includes("JobName == 'job-q-migrate'")) {
        assert.match(query, /ContainerName == 'sql-migrate'/);
        assert.match(query, /project ContainerGroupName, Log/);
        assert.equal(timespan, "P30D", "a release needing no migration relies on runs older than a week");
        return { exitCode: 0, stdout: JSON.stringify({ tables: [{ rows: [
          ["migrate-new-abc12", "connecting"],
          ["migrate-new-abc12", statement(IMAGE, [])],
          ["migrate-failed-zz", statement(IMAGE, [1])],
          ["migrate-newer-x", statement(IMAGE, [2])],
        ] }] }), stderr: "" };
      }
      const role = /JobName == 'job-probe-(\w+)'/.exec(query)[1];
      return { exitCode: 0, stdout: JSON.stringify({ tables: [{ rows: [[JSON.stringify({
        source: "azure-sql", observed_at: "2026-01-02T00:00:01Z", database: "procurement",
        store: "whole-sqlite-checkpoint-in-one-azure-sql-row", permissions: { client_id: `c-${role}` },
      })]] }] }), stderr: "" };
    }
    const result = await azure.runner(command, args);
    if (args.slice(0, 2).join(" ") === "containerapp list") {
      const apps = JSON.parse(result.stdout);
      apps[0].properties.template.containers[0].env.push({ name: "WORKSPACE_STORAGE", value: "azure-sql-checkpoint" });
      result.stdout = JSON.stringify(apps);
    }
    return result;
  };
  const observed = await collectEnvironment({ runner, subscriptionId: SUB, environment: "qualification", resourceGroup: "rg-procurement-qualification-synthetic" });
  assert.equal(observed.datastore.error, undefined);
  assert.equal(observed.datastore.migration_runs_error, undefined);
  assert.deepEqual(observed.datastore.migration_runs, [
    { execution: "migrate-new", image: IMAGE, started_at: "2026-01-02T00:00:05Z", ended_at: "2026-01-02T00:00:25Z", statement: JSON.parse(statement(IMAGE, [])) },
    { execution: "migrate-old", image: other, started_at: "2026-01-01T00:00:05Z", ended_at: "2026-01-01T00:00:25Z", statement: null },
  ], "a failed execution is dropped, and a statement from another execution's container group is never borrowed");
  assert.equal(queries.filter((q) => q.includes("job-q-migrate")).length, 1);

  migrateIdentity = "unrelated-identity";
  const rejected = await collectEnvironment({ runner, subscriptionId: SUB, environment: "qualification", resourceGroup: "rg-procurement-qualification-synthetic" });
  assert.equal(rejected.datastore.migration_runs, undefined);
  assert.match(rejected.datastore.migration_runs_error, /migrate job identity/);
  assert.equal(rejected.datastore.runtime.permissions.client_id, "c-runtime", "a migration-run gap leaves the probes' evidence intact");
  assert.equal(rejected.datastore.error, undefined);
});

test("several promotion ledgers are read in the given order, and a named ledger that is missing is an error", () => {
  const directory = mkdtempSync(join(tmpdir(), "ledgers-"));
  try {
    const earlier = join(directory, "earlier.jsonl");
    const current = join(directory, "current.jsonl");
    writeFileSync(earlier, '{"environment":"prod-sim","step":"attestation-verification"}\n\n');
    writeFileSync(current, '{"environment":"test","step":"provision"}\r\n{"environment":"test","step":"private-journey"}\r\n');
    assert.deepEqual(readLedgers([earlier, current]).map((r) => `${r.environment}/${r.step}`),
      ["prod-sim/attestation-verification", "test/provision", "test/private-journey"]);
    assert.throws(() => readLedgers([earlier, join(directory, "absent.jsonl")]), /absent\.jsonl/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});