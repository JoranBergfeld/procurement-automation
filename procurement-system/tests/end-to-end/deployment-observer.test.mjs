import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveDeploymentEvidence } from "../../src/deployment/observer.ts";
import { migrations, migrationStatement } from "../../src/storage/migrations.ts";

// Every migration after the bootstrap's v0, which a release applying its own migrations reports as applied.
const applied = migrations.filter((m) => m.version > 0).map((m) => m.version);

test("identity and migration selectors require SQL observations tied to each deployed managed identity", () => {
  const observed = snapshot();
  for (const [name, env] of Object.entries(observed.environments)) {
    const permissions = {
      client_id: `runtime-client-${name}`, database_user: "procurement_runtime",
      create_table: 0, control_database: 0, alter_any_schema: 0, alter_schema: 0,
      read_checkpoint: 1, update_checkpoint: 1,
    };
    const metadata = { source: "azure-sql", observed_at: "2026-12-04T13:00:00Z", database: "procurement", store: "whole-sqlite-checkpoint-in-one-azure-sql-row" };
    env.datastore = {
      runtime: { ...metadata, permissions },
      migration: { ...metadata, permissions: { ...permissions, client_id: `migration-client-${name}`,
        database_user: "procurement_migration", create_table: 1, alter_schema: 1, read_checkpoint: 0, update_checkpoint: 0 },
        migrations: migrations.map((migration) => ({
          version: migration.version, checksum: migration.checksum, applied_by: migration.version === 0 ? "bootstrap-admin" : "procurement_migration",
          applied_at: "2026-12-04T11:00:00Z", replication_confirmed_at: "2026-12-04T11:01:00Z", image,
        })),
      },
    };
  }
  for (const [env, minute] of [["test", 0], ["qualification", 10], ["prod-sim", 20]]) {
    observed.ledger.push(migrationStep(env, minute));
    observed.environments[env].datastore.migration_runs = [migrationRun(env, minute, applied)];
  }
  const evidence = deriveDeploymentEvidence(observed);
  assert.deepEqual(evidence["deployment.identity.isolation"], {
    distinct_runtime_identities: true, distinct_migration_identities: true, migration_separate_from_runtime: true,
    distinct_environment_vaults: true, runtime_has_ddl: false, migration_scope: "schema-change-only",
  });
  assert.deepEqual(evidence["deployment.migration.evidence"], {
    one_off: true, additive: true, primary_only: true, migration_identity_used: true, replication_wait_completed_before_deploy: true,
  });
  assert.equal(evidence["deployment.datastore"].normalized_relational_store, false);
  observed.environments.test.datastore.runtime.permissions.create_table = 1;
  assert.equal(deriveDeploymentEvidence(observed)["deployment.identity.isolation"].runtime_has_ddl, true);
  observed.environments.test.datastore.runtime.permissions.create_table = 0;
  observed.environments.qualification.datastore.migration.migrations[1].replication_confirmed_at = null;
  assert.equal(deriveDeploymentEvidence(observed)["deployment.migration.evidence"].replication_wait_completed_before_deploy, false);
  observed.environments.test.datastore.runtime.permissions.client_id = "runtime-test";
  assert.equal(deriveDeploymentEvidence(observed)["deployment.identity.isolation"], null);
});

test("offer confirmation is reported per environment from the runtime identity's own fence probe, never from link health", () => {
  const observed = snapshot();
  const fence = { mode: "geo-secondary", confirmed: true, method: "sp_wait_for_database_copy_sync+secondary-checkpoint-read",
    secondary_server: "sql-standby", checkpoint_version: 12, secondary_version: 12, elapsed_ms: 420, timeout_ms: 30000, failure: null };
  for (const [name, env] of Object.entries(observed.environments)) {
    const permissions = { client_id: `runtime-client-${name}`, database_user: "procurement_runtime", create_table: 0,
      control_database: 0, alter_any_schema: 0, alter_schema: 0, read_checkpoint: 1, update_checkpoint: 1 };
    const metadata = { source: "azure-sql", observed_at: "2026-12-04T13:00:00Z", database: "procurement", store: "whole-sqlite-checkpoint-in-one-azure-sql-row" };
    const single = name === "test";
    for (const region of env.regions) region.runtime_env.OFFER_CONFIRMATION_MODE = single ? "single-region-primary-commit" : "geo-secondary";
    env.datastore = {
      runtime: { ...metadata, permissions,
        offer_secondary_confirmation: single ? { mode: "single-region-primary-commit", confirmed: null, reason: "no-geo-secondary-configured" } : fence },
      migration: { ...metadata, permissions: { ...permissions, client_id: `migration-client-${name}`, database_user: "procurement_migration",
        create_table: 1, alter_schema: 1, read_checkpoint: 0, update_checkpoint: 0 }, migrations: [] },
    };
  }
  delete observed.environments["prod-sim"].datastore.runtime.offer_secondary_confirmation;
  assert.deepEqual(deriveDeploymentEvidence(observed)["deployment.datastore"].offer_secondary_confirmation, [
    { environment: "test", declared_mode: "single-region-primary-commit", runtime_identity_fence: null },
    { environment: "qualification", declared_mode: "geo-secondary", runtime_identity_fence: {
      confirmed: true, method: "sp_wait_for_database_copy_sync+secondary-checkpoint-read", secondary_server: "sql-standby",
      checkpoint_version: 12, secondary_version: 12, elapsed_ms: 420, timeout_ms: 30000, failure: null } },
    { environment: "prod-sim", declared_mode: "geo-secondary", runtime_identity_fence: null },
  ]);
});

test("SQL Ledger evidence counts only a verified runtime probe and keeps other outcomes as explicit gaps", () => {
  const observed = snapshot();
  const tables = [{ name: "workspace_change", ledger_type: "APPEND_ONLY_LEDGER_TABLE" }, { name: "workspace_row", ledger_type: "UPDATABLE_LEDGER_TABLE" }];
  const probes = {
    test: { status: "verified", check: "sql-ledger-against-generated-digest", independent_digest: false, ledger_tables: tables,
      last_verified_block_id: "7", observed_at: "2026-12-06T13:00:00Z" },
    qualification: { status: "failed", failure: "digest mismatch", observed_at: "2026-12-06T13:10:00Z" },
    "prod-sim": undefined,
  };
  for (const [name, env] of Object.entries(observed.environments)) {
    const permissions = { client_id: `runtime-client-${name}`, database_user: "procurement_runtime", create_table: 0,
      control_database: 0, alter_any_schema: 0, alter_schema: 0, read_checkpoint: 1, update_checkpoint: 1 };
    const metadata = { source: "azure-sql", observed_at: "2026-12-06T13:00:00Z", database: "procurement", store: "whole-sqlite-checkpoint-in-one-azure-sql-row" };
    env.datastore = {
      runtime: { ...metadata, permissions, sql_ledger: probes[name] },
      migration: { ...metadata, permissions: { ...permissions, client_id: `migration-client-${name}`, database_user: "procurement_migration",
        create_table: 1, alter_schema: 1, read_checkpoint: 0, update_checkpoint: 0 }, migrations: [] },
    };
  }
  assert.deepEqual(deriveDeploymentEvidence(observed)["deployment.datastore"].sql_ledger, [
    { environment: "test", status: "verified", check: "sql-ledger-against-generated-digest", independent_digest: false,
      ledger_tables: tables, last_verified_block_id: "7", observed_at: "2026-12-06T13:00:00Z", failure: null },
    { environment: "qualification", status: "failed", check: null, independent_digest: null, ledger_tables: [],
      last_verified_block_id: null, observed_at: "2026-12-06T13:10:00Z", failure: "digest mismatch" },
    { environment: "prod-sim", status: "not-observed", check: null, independent_digest: null, ledger_tables: [],
      last_verified_block_id: null, observed_at: null, failure: null },
  ]);
});

const digest = "sha256:" + "a".repeat(64);
const image = `crsynthetic.azurecr.io/procurement/officer-workspace@${digest}`;
const subject = (env) => `repo:JoranBergfeld/procurement-automation:environment:${env}`;

function environment(name, minute, regions) {
  return {
    complete: true,
    regions: regions.map(([location, role], i) => ({
      location, role,
      revisions: [{ name: `rev-${name}-${i}`, image, created: `2026-12-04T12:${String(minute + 1).padStart(2, "0")}:00Z`, active: true }],
      runtime_env: { SYNTHETIC_ONLY: "true", REAL_RIA_CONNECTION: "false", AGENT_VERSION: "DEPLOY-001-AGENT-V1", RELEASE_IMAGE: image },
      vaults: [{ id: `/vaults/kv-${name}-${location}` }],
    })),
    federated_subjects: [subject(name)],
    runtime_principal_ids: [`runtime-${name}`],
    migration_principal_ids: [`migration-${name}`],
    runtime_client_ids: [`runtime-client-${name}`],
    migration_client_ids: [`migration-client-${name}`],
  };
}

function snapshot() {
  const ledger = [];
  const environments = {
    test: environment("test", 0, [["swedencentral", "primary"]]),
    qualification: environment("qualification", 10, [["swedencentral", "primary"], ["westeurope", "warm-standby"]]),
    "prod-sim": environment("prod-sim", 20, [["swedencentral", "primary"], ["westeurope", "warm-standby"]]),
  };
  for (const [env, minute] of [["test", 0], ["qualification", 10], ["prod-sim", 20]]) {
    ledger.push({ recorded_by: "promotion-pipeline", environment: env, step: "attestation-verification", outcome: "verified", image, at: `2026-12-04T12:${String(minute).padStart(2, "0")}:00Z`, details: { provenance: "verified", spdx_sbom: "verified" } });
  }
  return { ledger, environments };
}

test("a complete read-only snapshot yields the observed deployment evidence", () => {
  const evidence = deriveDeploymentEvidence(snapshot());
  assert.deepEqual(evidence["deployment.promotion.ordered_environment_digests"], [
    { environment: "test", digest }, { environment: "qualification", digest }, { environment: "prod-sim", digest },
  ]);
  assert.deepEqual(evidence["deployment.promotion.attestation_verification"], [
    { environment: "test", provenance: "verified", spdx_sbom: "verified", before_deployment: true },
    { environment: "qualification", provenance: "verified", spdx_sbom: "verified", before_deployment: true },
    { environment: "prod-sim", provenance: "verified", spdx_sbom: "verified", before_deployment: true },
  ]);
  assert.deepEqual(evidence["deployment.identity.oidc_subjects"], [
    { environment: "test", subject: subject("test") },
    { environment: "qualification", subject: subject("qualification") },
    { environment: "prod-sim", subject: subject("prod-sim") },
  ]);
  assert.deepEqual(evidence["deployment.qualification.simulated_topology"], { primary: "Sweden Central", warm_standby: "West Europe", vault_per_region: true });
  assert.equal(evidence["deployment.release.recorded_agent_version"], "DEPLOY-001-AGENT-V1");
  assert.equal(evidence["deployment.release.recorded_digest"], digest);
  assert.equal(evidence["deployment.promotion.any_tag_only_deployment"], false);
  assert.equal(evidence["deployment.promotion.any_deployment_before_attestation_verification"], false);
  assert.equal(evidence["deployment.exercise.real_data_or_live_ria_connection_observed"], false);
  // No durable datastore exists yet, so DDL rights and migration behaviour cannot be observed.
  assert.equal(evidence["deployment.identity.isolation"], null);
  assert.equal(evidence["deployment.migration.evidence"], null);
});

test("a France Central standby is reported as observed, not as the contract's West Europe", () => {
  const observed = snapshot();
  for (const env of ["qualification", "prod-sim"]) observed.environments[env].regions[1].location = "francecentral";
  const evidence = deriveDeploymentEvidence(observed);
  assert.deepEqual(evidence["deployment.qualification.simulated_topology"], { primary: "Sweden Central", warm_standby: "France Central", vault_per_region: true });
});

test("promotion order follows the collected release, not an earlier release's stale inactive revision", () => {
  const observed = snapshot();
  const earlier = `crsynthetic.azurecr.io/procurement/officer-workspace@sha256:${"c".repeat(64)}`;
  observed.environments["prod-sim"].regions[0].revisions.push({ name: "rev-earlier", image: earlier, created: "2026-12-03T09:00:00Z", active: false });
  assert.deepEqual(deriveDeploymentEvidence(observed)["deployment.promotion.ordered_environment_digests"].map((stage) => stage.environment),
    ["test", "qualification", "prod-sim"]);
});

test("missing or incomplete environment observations are inconclusive, not false", () => {
  const partial = snapshot();
  partial.environments["prod-sim"].complete = false;
  delete partial.environments.qualification;
  const evidence = deriveDeploymentEvidence(partial);
  for (const selector of [
    "deployment.promotion.ordered_environment_digests", "deployment.promotion.attestation_verification",
    "deployment.identity.oidc_subjects", "deployment.qualification.simulated_topology",
    "deployment.promotion.any_tag_only_deployment", "deployment.promotion.any_deployment_before_attestation_verification",
    "deployment.exercise.real_data_or_live_ria_connection_observed", "deployment.release.recorded_digest",
  ]) assert.equal(evidence[selector], null, selector);
});

test("attestation verification counts only for the exact deployed digest", () => {
  const otherImage = `crsynthetic.azurecr.io/procurement/officer-workspace@sha256:${"b".repeat(64)}`;
  const observed = snapshot();
  // test: the only verification is for an unrelated image, so the deployed digest is unverified.
  observed.ledger[0].image = otherImage;
  // qualification: an unrelated verification precedes the matching one; only the matching one counts.
  observed.ledger.unshift({ ...observed.ledger[1], image: otherImage, at: "2026-12-04T12:00:00Z", details: { provenance: "unrelated", spdx_sbom: "unrelated" } });
  const evidence = deriveDeploymentEvidence(observed);
  assert.deepEqual(evidence["deployment.promotion.attestation_verification"], [
    { environment: "test", provenance: null, spdx_sbom: null, before_deployment: false },
    { environment: "qualification", provenance: "verified", spdx_sbom: "verified", before_deployment: true },
    { environment: "prod-sim", provenance: "verified", spdx_sbom: "verified", before_deployment: true },
  ]);
  assert.equal(evidence["deployment.promotion.any_deployment_before_attestation_verification"], true);
});

test("a tag deployment, a revision older than verification, or live-integration config is observed", () => {
  const observed = snapshot();
  observed.environments.test.regions[0].revisions.push({ name: "rev-tag", image: "crsynthetic.azurecr.io/procurement/officer-workspace:latest", created: "2026-12-04T12:05:00Z", active: false });
  observed.environments.qualification.regions[1].revisions[0].created = "2026-12-04T12:09:00Z";
  observed.environments["prod-sim"].regions[0].runtime_env.REAL_RIA_CONNECTION = "true";
  const evidence = deriveDeploymentEvidence(observed);
  assert.equal(evidence["deployment.promotion.any_tag_only_deployment"], true);
  assert.equal(evidence["deployment.promotion.any_deployment_before_attestation_verification"], true);
  assert.equal(evidence["deployment.exercise.real_data_or_live_ria_connection_observed"], true);
  assert.equal(evidence["deployment.promotion.attestation_verification"][1].before_deployment, false);
});

const at = (minute, second) => `2026-12-04T12:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}Z`;
const migrationStep = (environment, minute, stepImage = image, outcome = "Succeeded") => ({
  recorded_by: "promotion-pipeline", environment, step: "schema-migration", outcome, image: stepImage,
  at: at(minute, 30), details: { job: `job-${environment}-migrate`, execution: `migrate-${environment}-${minute}` },
});
// What the migrate job's own console statement and ARM execution say about the run the ledger step names.
const migrationRun = (environment, minute, applied, runImage = image) => ({
  execution: `migrate-${environment}-${minute}`, image: runImage, started_at: at(minute, 5), ended_at: at(minute, 25),
  statement: migrationStatement({ image: runImage, applied, completedAt: at(minute, 20),
    replication: environment === "test" ? { mode: "single-region" }
      : { mode: "geo-secondary", secondary_server: `sql-${environment}-sby`, confirmed_at: at(minute, 18) } }),
});

test("a release needing no new migration proves earlier migrations' replication waits completed before its own deployment", () => {
  const earlier = `crsynthetic.azurecr.io/procurement/officer-workspace@sha256:${"b".repeat(64)}`;
  const observed = snapshot();
  for (const [name, env] of Object.entries(observed.environments)) {
    const permissions = { client_id: `runtime-client-${name}`, database_user: "procurement_runtime", create_table: 0,
      control_database: 0, alter_any_schema: 0, alter_schema: 0, read_checkpoint: 1, update_checkpoint: 1 };
    const metadata = { source: "azure-sql", observed_at: "2026-12-04T13:00:00Z", database: "procurement", store: "whole-sqlite-checkpoint-in-one-azure-sql-row" };
    env.datastore = {
      runtime: { ...metadata, permissions },
      migration: { ...metadata, permissions: { ...permissions, client_id: `migration-client-${name}`, database_user: "procurement_migration",
        create_table: 1, alter_schema: 1, read_checkpoint: 0, update_checkpoint: 0 },
        migrations: migrations.map((m) => ({ version: m.version, checksum: m.checksum,
          applied_by: m.version === 0 ? "bootstrap-admin" : "procurement_migration",
          applied_at: "2026-12-03T08:00:00Z", replication_confirmed_at: "2026-12-03T08:01:00Z", image: earlier })) },
    };
    // A stale revision of an earlier release predates the migrations; only the active release's deployment matters.
    env.regions[0].revisions.push({ name: `rev-${name}-stale`, image: earlier, created: "2026-12-03T07:00:00Z", active: false });
  }
  const wait = () => deriveDeploymentEvidence(observed)["deployment.migration.evidence"]?.replication_wait_completed_before_deploy;
  assert.equal(wait(), false, "the active release must itself record its migration step");
  for (const [env, minute] of [["test", 0], ["qualification", 10], ["prod-sim", 20]]) observed.ledger.push(migrationStep(env, minute));
  assert.equal(wait(), false, "a ledger step naming only a job and execution does not show what that execution did");
  for (const [env, minute] of [["test", 0], ["qualification", 10], ["prod-sim", 20]]) {
    observed.environments[env].datastore.migration_runs = [migrationRun(env, minute, [])];
  }
  assert.equal(wait(), true);

  const prodSimStep = observed.ledger.find((r) => r.environment === "prod-sim" && r.step === "schema-migration");
  prodSimStep.at = "2026-12-04T12:22:00Z";
  assert.equal(wait(), false, "a migration step after the release's deployment is not a wait before it");
  prodSimStep.at = "2026-12-04T12:20:30Z";
  prodSimStep.outcome = "Failed";
  assert.equal(wait(), false);
  prodSimStep.outcome = "Succeeded";
  prodSimStep.image = earlier;
  assert.equal(wait(), false, "another release's migration step does not speak for the active release");
  prodSimStep.image = image;

  const record = observed.environments.qualification.datastore.migration.migrations[1];
  record.replication_confirmed_at = "2026-12-04T12:15:00Z";
  assert.equal(wait(), false, "replication confirmed after the active revision was created");
  record.replication_confirmed_at = null;
  assert.equal(wait(), false);
  record.replication_confirmed_at = "2026-12-03T07:59:00Z";
  assert.equal(wait(), false, "confirmation cannot precede the migration it confirms");
  record.replication_confirmed_at = "2026-12-03T08:01:00Z";
  assert.equal(wait(), true);

  const run = observed.environments["prod-sim"].datastore.migration_runs[0];
  const statement = run.statement;
  run.statement = null;
  assert.equal(wait(), false, "an execution without its own statement says nothing about a wait");
  run.statement = { ...statement, image: earlier };
  assert.equal(wait(), false, "a statement from another release's image");
  run.statement = statement;
  run.image = earlier;
  assert.equal(wait(), false, "an execution of another release's image");
  run.image = image;
  run.execution = "migrate-prod-sim-other";
  assert.equal(wait(), false, "an execution the ledger step does not name");
  run.execution = "migrate-prod-sim-20";
  run.ended_at = "2026-12-04T12:21:30Z";
  assert.equal(wait(), false, "an execution that ended after the revision was created");
  run.ended_at = at(20, 25);
  run.statement = { ...statement, replication: { mode: "geo-secondary", secondary_server: "sql-prod-sim-sby", confirmed_at: "2026-12-04T12:21:30Z" } };
  assert.equal(wait(), false, "a geo-secondary wait confirmed after the revision was created");
  run.statement = { ...statement, replication: { mode: "single-region" }, replication_wait_required: false, replication_wait_completed: false };
  assert.equal(wait(), false, "a geo-replicated environment cannot skip its wait");
  run.statement = { ...statement, replication_wait_completed: false };
  assert.equal(wait(), false);
  run.statement = { ...statement, applied: [1] };
  assert.equal(wait(), false, "the statement claims a migration the database attributes to another release");
  run.statement = statement;
  assert.equal(wait(), true);
});

test("a release that applies its own migration must account for exactly those migrations, and a single region has no secondary to wait for", () => {
  const observed = snapshot();
  for (const [name, env] of Object.entries(observed.environments)) {
    const permissions = { client_id: `runtime-client-${name}`, database_user: "procurement_runtime", create_table: 0,
      control_database: 0, alter_any_schema: 0, alter_schema: 0, read_checkpoint: 1, update_checkpoint: 1 };
    const metadata = { source: "azure-sql", observed_at: "2026-12-04T13:00:00Z", database: "procurement", store: "whole-sqlite-checkpoint-in-one-azure-sql-row" };
    const minute = { test: 0, qualification: 10, "prod-sim": 20 }[name];
    const single = env.regions.length === 1;
    env.datastore = {
      runtime: { ...metadata, permissions },
      migration: { ...metadata, permissions: { ...permissions, client_id: `migration-client-${name}`, database_user: "procurement_migration",
        create_table: 1, alter_schema: 1, read_checkpoint: 0, update_checkpoint: 0 },
        migrations: migrations.map((m) => ({ version: m.version, checksum: m.checksum,
          applied_by: m.version === 0 ? "bootstrap-admin" : "procurement_migration",
          applied_at: m.version === 0 ? "2026-12-03T08:00:00Z" : at(minute, 10),
          replication_confirmed_at: single ? null : at(minute, 18), image })) },
      migration_runs: [migrationRun(name, minute, applied)],
    };
    observed.ledger.push(migrationStep(name, minute));
  }
  const wait = () => deriveDeploymentEvidence(observed)["deployment.migration.evidence"]?.replication_wait_completed_before_deploy;
  assert.equal(wait(), true, "test is single-region: its statement says no wait was required, so unconfirmed rows are expected");
  const testRun = observed.environments.test.datastore.migration_runs[0];
  const statement = testRun.statement;
  testRun.statement = { ...statement, applied: [] };
  assert.equal(wait(), false, "the release's own applied migration is missing from its statement");
  testRun.statement = { ...statement, replication: { mode: "geo-secondary", secondary_server: "sql-x", confirmed_at: at(0, 18) } };
  assert.equal(wait(), false, "the statement contradicts the observed single-region topology");
  testRun.statement = statement;
  observed.environments.test.regions[0].runtime_env.AZURE_SQL_GEO_PARTNERS = "sql-a,sql-b";
  assert.equal(wait(), false, "an environment with geo partners is not single-region");
  delete observed.environments.test.regions[0].runtime_env.AZURE_SQL_GEO_PARTNERS;
  assert.equal(wait(), true);
  // A rerun of the same release that applied nothing new joins the first run's account of what was applied.
  observed.ledger.push({ ...migrationStep("qualification", 10), at: at(10, 40), details: { job: "job-qualification-migrate", execution: "migrate-qualification-rerun" } });
  observed.environments.qualification.datastore.migration_runs.push({ ...migrationRun("qualification", 10, []), execution: "migrate-qualification-rerun" });
  assert.equal(wait(), true);
});