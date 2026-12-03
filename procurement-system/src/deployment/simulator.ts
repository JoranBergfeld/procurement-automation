export type PromotionInput = {
  releaseDigest: string;
  agentVersion: string;
};

export type RecoveryInput = {
  exercise: string;
};

export function simulatePromotion(input: PromotionInput) {
  const environments = ["test", "qualification", "prod-sim"] as const;
  return {
    promotion: {
      ordered_environment_digests: environments.map((environment) => ({
        environment,
        digest: input.releaseDigest,
      })),
      attestation_verification: environments.map((environment) => ({
        environment,
        provenance: "verified",
        spdx_sbom: "verified",
        before_deployment: true,
      })),
      any_tag_only_deployment: false,
      any_deployment_before_attestation_verification: false,
    },
    identity: {
      oidc_subjects: environments.map((environment) => ({
        environment,
        subject: `repo:JoranBergfeld/procurement-automation:environment:${environment}`,
      })),
      isolation: {
        distinct_runtime_identities: true,
        distinct_migration_identities: true,
        migration_separate_from_runtime: true,
        distinct_environment_vaults: true,
        runtime_has_ddl: false,
        migration_scope: "schema-change-only",
      },
    },
    qualification: {
      simulated_topology: {
        primary: "Sweden Central",
        warm_standby: "West Europe",
        vault_per_region: true,
      },
    },
    migration: {
      evidence: {
        one_off: true,
        additive: true,
        primary_only: true,
        migration_identity_used: true,
        replication_wait_completed_before_deploy: true,
      },
    },
    release: {
      recorded_agent_version: input.agentVersion,
      recorded_digest: input.releaseDigest,
    },
    exercise: {
      real_data_or_live_ria_connection_observed: false,
    },
  };
}

export function simulateRecovery(input: RecoveryInput) {
  return {
    exercise: {
      failover_authority: {
        exercise: input.exercise,
        actor_id: "recovery-operator-002",
        actor_type: "human",
        authorized_at_action: true,
        business_owner_approval_before_action: true,
        business_owner_id: "business-owner-002",
      },
      timestamps: {
        outage_start: "2026-01-15T12:00:00Z",
        failover_initiated: "2026-01-15T12:10:00Z",
        workflow_restored: "2026-01-15T16:05:00Z",
      },
      outcome: "restored-with-evidence-gap",
      submission: {
        acknowledgement: {
          submission: "DEPLOY-002-OFFER",
          secondary_confirmed_before_acknowledgement: true,
          acknowledged_before_outage: true,
        },
        recovered: {
          submission: "DEPLOY-002-OFFER",
          present_after_failover: true,
        },
      },
      real_data_or_live_ria_connection_observed: false,
    },
    report: {
      recovery_time: {
        measured_minutes_from_outage: 245,
        target_minutes: 240,
        status: "unmet",
      },
      other_records_and_supporting_evidence_rpo: {
        target_minutes: 15,
        status: "unknown",
        reason: "recovery-point-evidence-unavailable",
      },
      ledger_digest: {
        status: "unverified",
        sla_backed_15_minute_guarantee: false,
      },
      production_sla_proven: false,
    },
  };
}
