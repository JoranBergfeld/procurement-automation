# Front Door private-origin hand-off

**Status:** Conditional integration design for [#132](https://github.com/JoranBergfeld/procurement-automation/issues/132), not authorization to expose an application. The landing-zone team owns Front Door Premium, WAF, public DNS and TLS. Procurement owns the Container Apps environments, application ingress, origin-side controls and approval of its environment's private endpoint connections. The issue's earlier proposed approval split is superseded by this explicit environment-owner responsibility.

## Release gate

Do not enable application ingress at the environment boundary, approve an origin connection, activate a route, or publish a hostname for user access until [#130](https://github.com/JoranBergfeld/procurement-automation/issues/130) is merged **and deployed**, real-user authorization is verified, an origin-side FDID control is implemented and tested, and the owner approves exposure for the specific environment. The current mock identity and synthetic shared-key guard are not suitable for browser access. Never put the shared key in a browser or inject it at Front Door as a substitute for authentication.

`frontDoorOriginMode` is `disabled` by default, including in azd (`PROCUREMENT_FRONT_DOOR_ORIGIN_MODE=disabled`). In this mode, app ingress stays inside the Container Apps environment. After all gates are satisfied, the workload deployment operator can opt in with `PROCUREMENT_FRONT_DOOR_ORIGIN_MODE=enabled` for the relevant azd environment and redeploy the application phase; preserve that value in subsequent deployments. The equivalent Bicep parameter is `frontDoorOriginMode`. Reverting the value to `disabled` and redeploying the application phase closes the environment-boundary app ingress; coordinate disabling the Front Door route and verify rollback. The datastore phase deliberately leaves app revisions and ingress untouched.

Both settings retain an internal environment with `publicNetworkAccess: Disabled`. External **app** ingress means reachable at that private environment boundary, not a public ACA endpoint. It also makes the app reachable from other authorized network paths to that boundary, so Private Link is not itself proof that requests came from the selected Front Door profile. This change does not add a Front Door, WAF, route, or workload private endpoint.

## Origin inventory

Read-only Azure inventory on 2026-12-06 in subscription `fa68ebb3-c4c4-4b3f-8c91-cbef4c119d77`: all five environments have internal VIPs, public network access disabled and Consumption workload profiles; all apps have `external: false`. IDs below are relative to `/subscriptions/fa68ebb3-c4c4-4b3f-8c91-cbef4c119d77/resourceGroups/`.

| Environment | Region / priority | Resource group | App | Managed environment | Current internal app FQDN |
|---|---|---|---|---|---|
| test | Sweden Central / 1 | `rg-procurement-test-synthetic` | `ca-procurement-tst-pri` | `cae-procurement-tst-pri` | `ca-procurement-tst-pri.internal.redwave-ec4e0cc7.swedencentral.azurecontainerapps.io` |
| qualification | Sweden Central / 1 | `rg-procurement-qualification-synthetic` | `ca-procurement-qual-pri` | `cae-procurement-qual-pri` | `ca-procurement-qual-pri.internal.yellowflower-075a60f3.swedencentral.azurecontainerapps.io` |
| qualification | France Central / 2 | `rg-procurement-qualification-synthetic` | `ca-procurement-qual-sby` | `cae-procurement-qual-sby` | `ca-procurement-qual-sby.internal.wonderfulcliff-0e61f7cf.francecentral.azurecontainerapps.io` |
| prod-sim | Sweden Central / 1 | `rg-procurement-prod-sim-synthetic` | `ca-procurement-psim-pri` | `cae-procurement-psim-pri` | `ca-procurement-psim-pri.internal.kindpond-2e8a30ae.swedencentral.azurecontainerapps.io` |
| prod-sim | France Central / 2 | `rg-procurement-prod-sim-synthetic` | `ca-procurement-psim-sby` | `cae-procurement-psim-sby` | `ca-procurement-psim-sby.internal.happysand-cbdd4113.francecentral.azurecontainerapps.io` |

Append `/providers/Microsoft.App/managedEnvironments/<managed-environment>` to the resource-group path for the Private Link target resource ID; append `/providers/Microsoft.App/containerApps/<app>` for the app resource ID. These are current **internal** hostnames, not validated Front Door origin hostnames. After the release gate and enabling app ingress, re-read `properties.configuration.ingress.fqdn` from each app; its hostname may change. Give that returned hostname to the platform team as both `hostName` and `originHostHeader`, with HTTPS port 443 and certificate-name checking enabled. Never guess or reuse the pre-change `.internal` name.

```powershell
az containerapp show --subscription fa68ebb3-c4c4-4b3f-8c91-cbef4c119d77 --resource-group <resource-group> --name <app> --query properties.configuration.ingress.fqdn -o tsv
```

## Platform contract and sequence

1. Use a separate origin group and route per environment; do not route test traffic to qualification or prod-sim. For qualification and prod-sim set Sweden Central priority 1, France Central priority 2. Test has only the Sweden Central origin. Both regions are documented Front Door Private Link regions; select the region matching each origin. This provides a design for primary/standby, not evidence of failover or an RTO.
2. The Private Link target is the **managed environment resource ID**, target subresource `managedEnvironments`. The `privateLinkResources` API (`2025-07-01`) returned that exact group ID for all five environments on 2026-12-06. Reconfirm before use. Front Door creates the endpoint in its own managed network; do not create a duplicate customer endpoint for this connection. Private Link and the Front Door-managed endpoint have additional charges.
3. Configure HTTPS forwarding and an HTTPS **GET** probe to `/healthz`, port 443, using the app FQDN as host header. The existing endpoint returns only status and a synthetic-only marker, before the synthetic key guard; it does not disclose credentials or dependency details. It is process liveness, not SQL or application readiness. Front Door can route to all origins round-robin when all probes fail. Test scales to zero, so probe cold starts and probe frequency/cost require validation; do not infer availability from a successful probe.
4. Require the actual Front Door profile's `X-Azure-FDID` on user requests at a verified origin-side control, rejecting absent or wrong values from the Front Door path. This control is **not implemented** by this change. Header filtering alone is not network authentication, and native ACA ingress IP restrictions are not an FDID header filter. Preserve explicitly authorized internal job paths and verify the treatment of health probes and spoofed headers. Exchange the actual profile ID out of band after creation.
5. Request one distinct public HTTPS hostname for each of test, qualification and prod-sim, e.g. `procurement-test.<approved-domain>`, `procurement-qualification.<approved-domain>` and `procurement-prod-sim.<approved-domain>`. These are placeholders, not approved or registered names. The landing-zone owner chooses the domain, manages DNS/certificates and WAF, and confirms final hostnames before #130 redirect URIs are configured.
6. Once all release gates are met, the platform team creates the private origins and coordinates the request description and profile identity with procurement. The procurement environment owner lists pending connections, independently matches each request to the agreed Front Door profile, and approves each matching **environment private endpoint connection** (not the managed endpoint resource). Verify `Approved` and allow for propagation. Never approve an unknown request. No approval is implied by this record.

```powershell
az network private-endpoint-connection list --subscription fa68ebb3-c4c4-4b3f-8c91-cbef4c119d77 --resource-group <resource-group> --name <managed-environment> --type Microsoft.App/managedEnvironments
az network private-endpoint-connection approve --subscription fa68ebb3-c4c4-4b3f-8c91-cbef4c119d77 --id <matching-environment-connection-resource-id>
```

Before any public route is enabled, verify TLS and the intended hostname, private origin access and denial of direct/untrusted-origin requests, correct and incorrect FDID behavior, probe behavior, user role journeys and cross-tenant/role denials, failover and rollback. Qualification and prod-sim need separate approval. This remains a synthetic system, not a production or compliance determination.

## Sources and unresolved dependencies

- [#132 ownership and request](https://github.com/JoranBergfeld/procurement-automation/issues/132); [#130 authentication prerequisite](https://github.com/JoranBergfeld/procurement-automation/issues/130).
- [Microsoft ACA Front Door tutorial](https://learn.microsoft.com/en-us/azure/container-apps/how-to-integrate-with-azure-front-door), [Front Door Private Link](https://learn.microsoft.com/en-us/azure/frontdoor/private-link), [origin security](https://learn.microsoft.com/en-us/azure/frontdoor/origin-security), [health probes](https://learn.microsoft.com/en-us/azure/frontdoor/health-probes).
- [Supporting research](../research/front-door-container-apps-private-link.md), [conditional assumptions](../assumptions/front-door-origin.md), [landing-zone restrictions](azure-landing-zone-workarounds.md), and [deployment envelope](azure-deployment-envelope.md). The latter names West Europe as a planned standby; France Central is the observed synthetic workaround, not a change to that planning decision.
