# Application monitoring assumptions

**Status:** Conditional; implementation under delegated #131 execution, not
owner ratification.

## Assumptions and impact

1. The initial catalogue's 10%/20-run failure threshold, 60-second p95 and
   5/10-minute windows are useful starting noise controls. No measured production
   workload or SLO validates them. If false, alerts can miss low-volume failures
   or over-page legitimate slow workflows. Validation owner: procurement product
   owner. Trigger: review real per-workflow distributions before operational
   acceptance; revisit after workload or model changes.
2. A 30-day retention and 1 GB/day component cap suit the synthetic environment.
   This is an implementation choice, not a financial approval or legal retention
   determination. If false, monitoring could stop early or cost more than
   expected. Owner: procurement product owner. Trigger: first usage/cost review
   and before non-synthetic use.
3. Sanitized Entra-authenticated public monitoring egress is permitted by the
   Sandbox. Existing private workload dependencies do not prove this. Platform
   AMPLS/DNS is not available as a confirmed prerequisite. If false, do not
   weaken controls: require an approved private monitoring path before
   promotion. Owner: landing-zone team. Trigger: ARM policy validation and live
   managed-identity ingestion.

   The gated promotion on 2026-12-06 failed before monitoring resources were
   created: ARM denied the federated deployer's publisher role-assignment writes.
   The SQL/DNS portion succeeded. This demonstrates a missing deployer RBAC
   prerequisite, not a monitoring-network deny or proof of permitted ingestion.
   The owner destination secret existed but resolved empty in the reusable
   workflow; secret inheritance and protected-step resolution remain unverified
   until the next approved run. Validation owner for scoped RBAC delegation:
   landing-zone/RBAC owner. Trigger: before redispatching the attested promotion.
   See the runbook for the immutable run and release reference.

   After the scoped allowlist was extended, promotion 47635938456 succeeded in
   all three environments. Managed-identity ingestion over public Entra-
   authenticated endpoints was observed in every workspace, so this assumption
   is **validated for the synthetic Sandbox**. It is not validated for
   non-synthetic use, which still needs an approved network posture. Owner
   destination resolution was also verified: the action group exists and
   executed on drill transitions.
4. Lifecycle telemetry plus process heartbeat is an adequate first operational
   stuck-run signal. It is not authoritative persisted lifecycle state and can
   lose events on process failure or exporter failure. If false, add a
   privacy-reviewed durable-state observer, not payload logging. Owner:
   procurement application maintainer. Trigger: fault drills and the first
   missed or false stuck alert.
5. A 30-minute post-deployment grace is long enough for a replaced always-on
   replica to start emitting heartbeats and for its last 10-minute gap to clear,
   and short enough that a delayed outage report is acceptable. Evidence: on
   the first monitored deployment, qualification fired for 16 minutes and
   prod-sim fired about 17 minutes after deployment; the later standby-region
   deployment fired for 21 minutes in each environment. Inference: no fire on
   these deployments lasted longer than 21 minutes, so 30 minutes leaves margin. If
   false, deployments still page (grace too short) or real outages report late
   (too long). Owner: procurement product owner. Trigger: the next promotion's
   alert history, and any page within 45 minutes of a deployment.
6. The drills are representative of the live faults they stand in for. They
   use the real client, runtime and request wrapper, but loopback stubs replace
   the model and the business handler, and the stuck drill's process exit
   stands in for a crashed or killed replica. A real model slowdown, a hang
   inside the platform or an ingress-level availability failure can produce
   telemetry these drills do not. If false, a live rule could miss a real fault
   its twin catches. Owner: procurement application maintainer. Trigger: the
   first real incident of each kind; compare its spans with the drill's.

## Evidence versus inference

#132's repository inspection found no shared action group or monitoring private
DNS foundation. The application already has private jobs, runtime and journey
identities and a 30-day workspace. Those facts support reuse of current
resources, not notification delivery or network-policy permission. Thresholds
come from #131's proposal, not research findings or settled SLOs.

The standalone monitoring module's ARM validation succeeded against the test
resource group on 2026-12-06. This supports deployability without a deny-policy
exception, but does not establish final policy-modified properties or successful
managed-identity ingestion.

Canonical ticket: [#131](https://github.com/JoranBergfeld/procurement-automation/issues/131).
Supporting [implementation decision](../decisions/application-insights-and-alerts.md);
validation evidence belongs in the [runbook](../operations/application-insights.md).
