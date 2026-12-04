import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveDeploymentEvidence } from "../../src/deployment/observer.ts";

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
