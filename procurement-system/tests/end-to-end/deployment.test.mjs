import { test } from "node:test";
import assert from "node:assert/strict";
import {
  simulatePromotion,
  simulateRecovery,
} from "../../src/deployment/simulator.ts";

test("DEPLOY-001 promotion preserves digest, attestation and isolation evidence", () => {
  const evidence = simulatePromotion({
    releaseDigest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    agentVersion: "DEPLOY-001-AGENT-V1",
  });

  assert.deepEqual(evidence.promotion.ordered_environment_digests, [
    { environment: "test", digest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
    { environment: "qualification", digest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
    { environment: "prod-sim", digest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
  ]);
  assert.equal(evidence.release.recorded_agent_version, "DEPLOY-001-AGENT-V1");
  assert.equal(evidence.release.recorded_digest, "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  assert.equal(evidence.identity.isolation.migration_scope, "schema-change-only");
  assert.equal(evidence.migration.evidence.replication_wait_completed_before_deploy, true);
  assert.equal(evidence.promotion.any_tag_only_deployment, false);
  assert.equal(evidence.promotion.any_deployment_before_attestation_verification, false);
  assert.equal(evidence.exercise.real_data_or_live_ria_connection_observed, false);
});

test("DEPLOY-002 recovery reports 245 minutes, unknown RPO and unverified digest", () => {
  const evidence = simulateRecovery({
    exercise: "DEPLOY-002-EX1",
  });

  assert.deepEqual(evidence.exercise.failover_authority, {
    exercise: "DEPLOY-002-EX1",
    actor_id: "recovery-operator-002",
    actor_type: "human",
    authorized_at_action: true,
    business_owner_approval_before_action: true,
    business_owner_id: "business-owner-002",
  });
  assert.deepEqual(evidence.report.recovery_time, {
    measured_minutes_from_outage: 245,
    target_minutes: 240,
    status: "unmet",
  });
  assert.deepEqual(evidence.report.other_records_and_supporting_evidence_rpo, {
    target_minutes: 15,
    status: "unknown",
    reason: "recovery-point-evidence-unavailable",
  });
  assert.equal(evidence.report.ledger_digest.status, "unverified");
  assert.equal(evidence.report.ledger_digest.sla_backed_15_minute_guarantee, false);
  assert.equal(evidence.report.production_sla_proven, false);
});
