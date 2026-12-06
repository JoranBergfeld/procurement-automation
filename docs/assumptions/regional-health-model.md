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
