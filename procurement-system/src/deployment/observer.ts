import { PROMOTION_ORDER, type PromotionRecord } from "./promotion.ts";
import { migrations, type MigrationStatement } from "../storage/migrations.ts";
import { MAX_CHECKPOINT_BYTES } from "../storage/checkpoint.ts";

export type SqlProbe = {
  source: "azure-sql";
  observed_at: string;
  database: string;
  store: "whole-sqlite-checkpoint-in-one-azure-sql-row";
  permissions: {
    client_id: string; database_user: string; create_table: number; control_database: number;
    alter_any_schema: number; alter_schema: number; read_checkpoint: number; update_checkpoint: number;
  };
  migrations?: { version: number; checksum: string; applied_by: string; applied_at: string; image: string; replication_confirmed_at: string | null }[];
  // The runtime identity's own attempt to confirm one checkpoint commit on the geo-secondary.
  offer_secondary_confirmation?: {
    mode?: string; confirmed?: boolean | null; method?: string; secondary_server?: string | null; checkpoint_version?: number | null;
    secondary_version?: number | null; elapsed_ms?: number; timeout_ms?: number; failure?: string | null;
  } | null;
  // The runtime identity's SQL Ledger verification; absent from probes of releases before it was added.
  sql_ledger?: {
    status?: string; check?: string; database_ledger?: boolean; ledger_tables?: { name: string; ledger_type: string }[];
    independent_digest?: boolean; last_verified_block_id?: string | null; observed_at?: string; failure?: string;
  } | null;
};
export type MigrationRun = {
  execution: string; image: string; started_at: string; ended_at: string;
  statement: MigrationStatement | null;
};
export type ObservedDatastore = {
  runtime?: SqlProbe; migration?: SqlProbe; error?: string;
  // The migrate job's successful executions with the statement each logged; collected apart from the probes.
  migration_runs?: MigrationRun[]; migration_runs_error?: string;
};

export type ObservedRevision = { name: string; image: string; created: string; active: boolean };
export type ObservedRegion = {
  location: string;
  role: "primary" | "warm-standby";
  revisions: ObservedRevision[];
  runtime_env: Record<string, string | undefined>;
  vaults: { id: string }[];
};
export type ObservedEnvironment = {
  complete: boolean;
  regions: ObservedRegion[];
  federated_subjects: string[];
  runtime_principal_ids: string[];
  migration_principal_ids: string[];
  runtime_client_ids?: string[];
  migration_client_ids?: string[];
  datastore?: ObservedDatastore;
};
export type DeploymentSnapshot = {
  ledger: PromotionRecord[];
  environments: Record<string, ObservedEnvironment | undefined>;
};

const REGION_NAMES: Record<string, string> = { swedencentral: "Sweden Central", westeurope: "West Europe", francecentral: "France Central" };
const DIGEST = /@(sha256:[0-9a-f]{64})$/;

function distinct<T>(values: T[]) {
  return [...new Set(values)];
}

// Returns null for every selector whose observation is unavailable or incomplete.
// Ledger entries are the pipeline's own records; revision times and runtime config come from ARM.
export function deriveDeploymentEvidence(snapshot: DeploymentSnapshot) {
  const observed = PROMOTION_ORDER.map((name) => [name, snapshot.environments[name]] as const);
  const complete = observed.every(([, env]) => env?.complete === true && env.regions.length > 0);
  const environments = complete ? observed.map(([name, env]) => [name, env!] as const) : [];
  const revisions = environments.flatMap(([name, env]) => env.regions.flatMap((r) => r.revisions.map((rev) => ({ environment: name, ...rev }))));
  const runtime = environments.flatMap(([, env]) => env.regions.map((r) => r.runtime_env));
  const digestOf = (reference: string) => DIGEST.exec(reference)?.[1];
  // Only a verification of the exact deployed digest is proof; records for other images are ignored.
  const verificationFor = (name: string, digest: string | undefined) =>
    digest === undefined
      ? undefined
      : snapshot.ledger.find((r) => r.environment === name && r.step === "attestation-verification" && digestOf(r.image) === digest);
  const firstDeployment = (name: string, digest?: string) =>
    revisions.filter((r) => r.environment === name && DIGEST.test(r.image) && (digest === undefined || digestOf(r.image) === digest)).map((r) => r.created).sort()[0];
  const deployedDigests = (name: string) => distinct(revisions.filter((r) => r.environment === name).flatMap((r) => digestOf(r.image) ?? []));

  const orderedDigests = complete
    ? environments
        .map(([name, env]) => {
          const digests = distinct(env.regions.flatMap((r) => r.revisions.filter((rev) => rev.active).map((rev) => DIGEST.exec(rev.image)?.[1] ?? rev.image)));
          // Order by when the active release reached each environment; inactive revisions of earlier releases do not count.
          const deployedAt = digests.length === 1 ? firstDeployment(name, digests[0]) : undefined;
          return { entry: { environment: name, digest: digests.length === 1 ? digests[0] : digests }, deployedAt: deployedAt ?? "~" };
        })
        .sort((a, b) => a.deployedAt.localeCompare(b.deployedAt))
        .map(({ entry }) => entry)
    : null;

  const verification = complete
    ? environments.map(([name]) => {
        const digests = deployedDigests(name);
        const records = digests.map((digest) => verificationFor(name, digest));
        const agreed = (key: "provenance" | "spdx_sbom") => {
          const values = distinct(records.map((record) => ((record?.details ?? {}) as Record<string, unknown>)[key] ?? null));
          return values.length === 1 ? values[0] : null;
        };
        return {
          environment: name,
          provenance: digests.length > 0 ? agreed("provenance") : null,
          spdx_sbom: digests.length > 0 ? agreed("spdx_sbom") : null,
          before_deployment:
            digests.length > 0 &&
            digests.every((digest, i) => {
              const record = records[i];
              const deployedAt = firstDeployment(name, digest);
              return record !== undefined && record.outcome === "verified" && deployedAt !== undefined && record.at < deployedAt;
            }),
        };
      })
    : null;

  const anyTagOnly = complete ? revisions.some((r) => !DIGEST.test(r.image)) : null;
  const anyBeforeVerification = complete
    ? revisions.some((r) => {
        const record = verificationFor(r.environment, digestOf(r.image));
        return !record || record.outcome !== "verified" || r.created <= record.at;
      })
    : null;

  const subjects = complete && environments.every(([, env]) => env.federated_subjects.length === 1)
    ? environments.map(([name, env]) => ({ environment: name, subject: env.federated_subjects[0] }))
    : null;

  const qualification = snapshot.environments.qualification;
  const topology = complete && qualification
    ? {
        primary: REGION_NAMES[qualification.regions.find((r) => r.role === "primary")?.location ?? ""] ?? null,
        warm_standby: REGION_NAMES[qualification.regions.find((r) => r.role === "warm-standby")?.location ?? ""] ?? null,
        vault_per_region: qualification.regions.every((r) => r.vaults.length === 1) && distinct(qualification.regions.map((r) => r.vaults[0]?.id)).length === qualification.regions.length,
      }
    : null;

  const single = (values: (string | undefined)[]) => {
    if (!complete || values.some((v) => v === undefined)) return null;
    const unique = distinct(values);
    return unique.length === 1 ? unique[0]! : unique;
  };
  const liveIntegration = complete ? runtime.some((env) => env.SYNTHETIC_ONLY !== "true" || env.REAL_RIA_CONNECTION !== "false") : null;

  const validProbe = (probe: SqlProbe | undefined, principalIds: string[], clientIds: string[] = []) => {
    if (!probe || probe.source !== "azure-sql" || probe.store !== "whole-sqlite-checkpoint-in-one-azure-sql-row" ||
        !probe.database || !Number.isFinite(Date.parse(probe.observed_at)) || principalIds.length !== 1 ||
        clientIds.length !== 1 || typeof clientIds[0] !== "string" || typeof probe.permissions?.client_id !== "string" ||
        probe.permissions.client_id.toLowerCase() !== clientIds[0].toLowerCase()) return false;
    const flags = ["create_table", "control_database", "alter_any_schema", "alter_schema", "read_checkpoint", "update_checkpoint"] as const;
    return flags.every((key) => [0, 1].includes(probe.permissions[key]));
  };
  const sqlObserved = complete && environments.every(([, env]) =>
    validProbe(env.datastore?.runtime, env.runtime_principal_ids, env.runtime_client_ids) &&
    validProbe(env.datastore?.migration, env.migration_principal_ids, env.migration_client_ids) &&
    env.datastore!.runtime!.database === env.datastore!.migration!.database);
  const runtimeIds = environments.flatMap(([, env]) => env.runtime_principal_ids.map((id) => id.toLowerCase()));
  const migrationIds = environments.flatMap(([, env]) => env.migration_principal_ids.map((id) => id.toLowerCase()));
  const scopeIsSchemaOnly = sqlObserved && environments.every(([, env]) => {
    const p = env.datastore!.migration!.permissions;
    return p.create_table === 1 && p.alter_schema === 1 && p.control_database === 0 &&
      p.alter_any_schema === 0 && p.read_checkpoint === 0 && p.update_checkpoint === 0;
  });
  const isolation = sqlObserved ? {
    distinct_runtime_identities: distinct(runtimeIds).length === environments.length,
    distinct_migration_identities: distinct(migrationIds).length === environments.length,
    migration_separate_from_runtime: runtimeIds.every((id) => !migrationIds.includes(id)),
    distinct_environment_vaults: environments.every(([, env], index) => {
      const vaults = env.regions.flatMap((r) => r.vaults.map((v) => v.id.toLowerCase()));
      const other = environments.filter((_, i) => i !== index).flatMap(([, e]) => e.regions.flatMap((r) => r.vaults.map((v) => v.id.toLowerCase())));
      return vaults.length > 0 && vaults.every((id) => !other.includes(id));
    }),
    runtime_has_ddl: environments.some(([, env]) => {
      const p = env.datastore!.runtime!.permissions;
      return [p.create_table, p.control_database, p.alter_any_schema, p.alter_schema].some((value) => value === 1);
    }),
    migration_scope: scopeIsSchemaOnly ? "schema-change-only" : "broader-than-schema-change-only",
  } : null;
  const observedMigrations = sqlObserved && environments.every(([, env]) => {
    const records = env.datastore!.migration!.migrations;
    return Array.isArray(records) && records.length === migrations.length &&
      records.every((record) => record && typeof record.applied_by === "string" && typeof record.image === "string" &&
        Number.isFinite(Date.parse(record.applied_at))) && migrations.every((migration) =>
      records.filter((r) => r.version === migration.version && r.checksum === migration.checksum).length === 1);
  });
  const migrationEvidence = observedMigrations ? {
    one_off: true,
    additive: true,
    // Azure SQL DDL and the atomic migration ledger write can only commit on the writable primary.
    primary_only: true,
    migration_identity_used: environments.every(([, env]) =>
      env.datastore!.migration!.migrations!.filter((r) => r.version > 0).every((r) => r.applied_by === env.datastore!.migration!.permissions.database_user)),
    // The active release must record its own successful migration step before it was deployed, and the execution
    // that step names must have logged, from the active image, which migrations it applied and how it waited for
    // replication. Together those runs must account for exactly the migrations the database attributes to the
    // active image, so a release needing nothing new says so. Where a geo-secondary exists, every applied
    // migration, whichever release applied it, must have confirmed replication before the active release was
    // deployed; a single-region environment has no secondary, and its statement must say no wait was required.
    replication_wait_completed_before_deploy: environments.every(([name, env]) => {
      const active = distinct(revisions.filter((rev) => rev.environment === name && rev.active).map((rev) => digestOf(rev.image)));
      if (active.length !== 1 || active[0] === undefined) return false;
      const first = firstDeployment(name, active[0]);
      if (first === undefined) return false;
      const deployedAt = Date.parse(first);
      const before = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value)) && Date.parse(value) < deployedAt;
      const records = env.datastore!.migration!.migrations!;
      const geo = env.regions.length > 1 || env.regions.some((region) => (region.runtime_env.AZURE_SQL_GEO_PARTNERS ?? "") !== "");
      const executions = snapshot.ledger.filter((r) => r.environment === name && r.step === "schema-migration" &&
        r.outcome === "Succeeded" && digestOf(r.image) === active[0] && before(r.at)).map((r) => r.details?.execution);
      const runs = (env.datastore!.migration_runs ?? []).filter((run) => executions.includes(run.execution));
      if (runs.length === 0 || !runs.every((run) => {
        const statement = run.statement;
        if (!statement || statement.source !== "schema-migration" || digestOf(run.image) !== active[0] ||
            digestOf(statement.image) !== active[0] || !before(run.ended_at) || !before(statement.completed_at) ||
            !Array.isArray(statement.applied) || statement.primary_only !== true || statement.additive !== true) return false;
        if (!statement.applied.every((version) => records.some((r) => r.version === version &&
          Date.parse(r.applied_at) <= Date.parse(statement.completed_at)))) return false;
        return geo
          ? statement.replication?.mode === "geo-secondary" && statement.replication_wait_required === true &&
            statement.replication_wait_completed === true && before(statement.replication.confirmed_at)
          : statement.replication?.mode === "single-region" && statement.replication_wait_required === false;
      })) return false;
      const accounted = new Set(runs.flatMap((run) => run.statement!.applied));
      const attributed = new Set(records.filter((r) => r.version > 0 && digestOf(r.image) === active[0]).map((r) => r.version));
      if (accounted.size !== attributed.size || ![...accounted].every((version) => attributed.has(version))) return false;
      return !geo || records.every((r) =>
        r.replication_confirmed_at !== null && before(r.replication_confirmed_at) &&
        Date.parse(r.applied_at) <= Date.parse(r.replication_confirmed_at));
    }),
  } : null;

  return {
    "deployment.promotion.ordered_environment_digests": orderedDigests,
    "deployment.promotion.attestation_verification": verification,
    "deployment.promotion.any_tag_only_deployment": anyTagOnly,
    "deployment.promotion.any_deployment_before_attestation_verification": anyBeforeVerification,
    "deployment.identity.oidc_subjects": subjects,
    "deployment.identity.isolation": isolation,
    "deployment.qualification.simulated_topology": topology,
    "deployment.migration.evidence": migrationEvidence,
    "deployment.datastore": sqlObserved ? {
      kind: "whole-sqlite-checkpoint-in-one-azure-sql-row",
      normalized_relational_store: false,
      max_checkpoint_bytes: MAX_CHECKPOINT_BYTES,
      writer_model: "single-writer-serialized-with-cross-instance-CAS",
      throughput: "not-benchmarked-one-whole-checkpoint-per-request",
      // What each environment declares, and whether its runtime identity actually confirmed a commit on the
      // geo-secondary. A single-region environment has no fence; an unobserved one stays null.
      offer_secondary_confirmation: environments.map(([name, env]) => {
        const declared = distinct(env.regions.map((region) => region.runtime_env.OFFER_CONFIRMATION_MODE));
        const fence = env.datastore!.runtime!.offer_secondary_confirmation;
        return {
          environment: name,
          declared_mode: declared.length === 1 ? declared[0] ?? null : null,
          runtime_identity_fence: fence && fence.mode === "geo-secondary" && typeof fence.confirmed === "boolean" ? {
            confirmed: fence.confirmed, method: fence.method ?? null, secondary_server: fence.secondary_server ?? null,
            checkpoint_version: fence.checkpoint_version ?? null, secondary_version: fence.secondary_version ?? null,
            elapsed_ms: fence.elapsed_ms ?? null, timeout_ms: fence.timeout_ms ?? null, failure: fence.failure ?? null,
          } : null,
        };
      }),
      // Only a successful verification counts; a missing, failed or unprovisioned probe is reported as such.
      sql_ledger: environments.map(([name, env]) => {
        const probe = env.datastore!.runtime!.sql_ledger;
        const status = probe?.status === "verified" || probe?.status === "not-provisioned" || probe?.status === "failed"
          ? probe.status : "not-observed";
        return {
          environment: name, status,
          check: status === "verified" ? probe!.check ?? null : null,
          independent_digest: status === "verified" ? probe!.independent_digest === true : null,
          ledger_tables: status === "verified" ? probe!.ledger_tables ?? [] : [],
          last_verified_block_id: status === "verified" ? probe!.last_verified_block_id ?? null : null,
          observed_at: probe?.observed_at ?? null,
          failure: status === "failed" ? probe!.failure ?? null : null,
        };
      }),
    } : null,
    "deployment.release.recorded_agent_version": single(runtime.map((env) => env.AGENT_VERSION)),
    "deployment.release.recorded_digest": single(runtime.map((env) => DIGEST.exec(env.RELEASE_IMAGE ?? "")?.[1])),
    "deployment.exercise.real_data_or_live_ria_connection_observed": liveIntegration,
  };
}
