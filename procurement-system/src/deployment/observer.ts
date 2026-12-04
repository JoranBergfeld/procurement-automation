import { PROMOTION_ORDER, type PromotionRecord } from "./promotion.ts";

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
};
export type DeploymentSnapshot = {
  ledger: PromotionRecord[];
  environments: Record<string, ObservedEnvironment | undefined>;
};

const REGION_NAMES: Record<string, string> = { swedencentral: "Sweden Central", westeurope: "West Europe" };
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
    ? [...environments]
        .sort(([a], [b]) => (firstDeployment(a) ?? "~").localeCompare(firstDeployment(b) ?? "~"))
        .map(([name, env]) => {
          const digests = distinct(env.regions.flatMap((r) => r.revisions.filter((rev) => rev.active).map((rev) => DIGEST.exec(rev.image)?.[1] ?? rev.image)));
          return { environment: name, digest: digests.length === 1 ? digests[0] : digests };
        })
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

  return {
    "deployment.promotion.ordered_environment_digests": orderedDigests,
    "deployment.promotion.attestation_verification": verification,
    "deployment.promotion.any_tag_only_deployment": anyTagOnly,
    "deployment.promotion.any_deployment_before_attestation_verification": anyBeforeVerification,
    "deployment.identity.oidc_subjects": subjects,
    // Runtime DDL rights and schema-change-only scope need a durable datastore, which is not deployed.
    "deployment.identity.isolation": null,
    "deployment.qualification.simulated_topology": topology,
    "deployment.migration.evidence": null,
    "deployment.release.recorded_agent_version": single(runtime.map((env) => env.AGENT_VERSION)),
    "deployment.release.recorded_digest": single(runtime.map((env) => DIGEST.exec(env.RELEASE_IMAGE ?? "")?.[1])),
    "deployment.exercise.real_data_or_live_ria_connection_observed": liveIntegration,
  };
}
