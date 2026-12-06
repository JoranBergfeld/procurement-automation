# Regional health model assumptions

**Status:** Conditional; delegated partial implementation for
[#162](https://github.com/JoranBergfeld/procurement-automation/issues/162),
pending owner ratification.

1. The #131 five-minute 20-sample and >10% failure thresholds are useful
   starting indicators for regional health; treating 20 of 20 failures as
   unhealthy is a new provisional distinction. **Evidence:** the #131 rules
   use the first two thresholds; no measured workload validates the new
   distinction. **Impact:** low-volume outages are unknown and noise or
   under-detection may occur. **Validation owner:** procurement operations
   owner. **Trigger:** approved fault drills and review of observed traffic.
2. The flow dependency mapping in the
   [decision](../decisions/regional-health-model.md) is a useful candidate
   target model. **Evidence:** the listed resources exist or are target
   integrations; their availability is not measured by the existing broad
   request spans. **Inference:** the dependencies are necessary to the named
   flows. **Impact:** missing dependencies or overbroad mappings can mislead
   response. **Validation owner:** procurement application owner. **Trigger:**
   review against implemented journeys and private probe design.
3. The current action group provides an interim human escalation path.
   **Evidence:** #131 observed the action group executing; human receipt and
   regional independence were not demonstrated. **Impact:** an alert could
   fail to reach an available responder. **Validation owner:** procurement
   operations owner. **Trigger:** agreed 24/7 routing and a receipt/failover
   drill before operational acceptance.
4. Two failed five-minute probes in ten minutes mean a component or flow is
   unhealthy, and one means degraded. **Evidence:** the drills show the
   threshold raises the alert; no outage data calibrates it. **Impact:** a
   single transient failure pages at severity 3. **Validation owner:**
   procurement operations owner. **Trigger:** review of probe failure rates
   after promotion.
5. A successful authenticated read of a flow's page shows the flow is being
   served. **Inference:** reads share the app, identity, SQL and vault path with
   the writes. **Impact:** a write-only fault (for example a constraint or Foundry
   call failure) isn't seen by the probe. **Validation owner:** procurement
   application owner. **Trigger:** design of a safe bounded write probe.
6. X-Road and Fabric refresh aren't deployed, and the single-region test
   environment has no failover partner. **Evidence:** the X-Road adapter is a
   local prototype and Fabric refresh is operator-run. **Impact:** these
   components show `not-deployed` and their drills prove only the alert path.
   **Validation owner:** procurement application owner. **Trigger:** either
   integration is deployed, or a multi-region drill environment is approved.
7. Leaving test's flows unknown while its app is asleep is acceptable to avoid
   keeping a scale-to-zero app warm. **Impact:** test's region can't roll up to
   healthy while idle. **Validation owner:** procurement operations owner.
   **Trigger:** a cost decision on keeping test warm.
8. Loopback self probes don't wake or hold a scale-to-zero replica.
   **Evidence:** the requests go to `127.0.0.1` inside the replica and never
   reach the Container Apps ingress. **Inference:** the HTTP scale rule counts
   only ingress traffic, so the idle timer is unaffected. **Impact:** if wrong,
   test stays warm and costs more. **Validation owner:** unknown (procurement
   operations owner proposed). **Trigger:** after the next promotion, confirm
   test replicas drop to zero when idle.
9. A probe read may be slightly stale. **Evidence:** a read-only probe reads
   the latest checkpoint without the compare-and-swap fence that a commit
   provides. **Inference:** a few seconds of staleness doesn't change whether a
   flow is reachable and answers. **Impact:** a flow could be reported healthy
   from a checkpoint that was superseded moments earlier. **Validation owner:**
   unknown (procurement operations owner proposed). **Trigger:** health needs
   to reflect the freshest data, or the flows probed start writing.
