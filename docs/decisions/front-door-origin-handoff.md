# Front Door private-origin hand-off

**Status:** Live for [#132](https://github.com/JoranBergfeld/procurement-automation/issues/132) (closed). `test`, `qualification` and `prod-sim` are each served over HTTPS through their own landing-zone Front Door Premium profile with WAF, reaching a private Container Apps origin. People sign in with Microsoft Entra ([Entra sign-in](entra-sign-in.md)).

The landing-zone team owns Front Door Premium, WAF, public DNS and TLS. Procurement owns the Container Apps environments, application ingress, origin-side controls and approval of its environment's private endpoint connections.

| Environment | Front Door endpoint | FDID (`PROCUREMENT_FRONT_DOOR_ID`) |
|---|---|---|
| test | `afd-procurement-tst-ijge4whu3skd4-fgfxf7eehwbvbrdu.b02.azurefd.net` | `5e99a819-ee4b-4e2d-9cc1-cc7ea5866805` |
| qualification | `afd-procurement-qual-ijge4whu3skd4-fsekgqfucea9frau.b02.azurefd.net` | `f51afeb3-7e99-424b-97f2-53f55c313f06` |
| prod-sim | `afd-procurement-psim-ijge4whu3skd4-g3gye4hkc0b0djh2.b02.azurefd.net` | `9f1f6561-3f1b-4020-bc85-dd364e6e35e8` |

Each GitHub environment sets `PROCUREMENT_FRONT_DOOR_ORIGIN_MODE=enabled`, `PROCUREMENT_FRONT_DOOR_ID`, `PROCUREMENT_PUBLIC_BASE_URL` and `PROCUREMENT_AUTH_MODE=entra`. The promotion workflow passes these to azd (#245). FDIDs are not secrets.

## Release gate

The release gate was met before the routes were opened: Entra sign-in ([#130](https://github.com/JoranBergfeld/procurement-automation/issues/130)) is deployed, the origin-side FDID control (step 4) is enabled, and the owner approved exposure. For a new environment, apply the same gate: do not enable app ingress at the environment boundary, approve an origin connection or activate a route until Entra sign-in and the FDID control are configured for that environment. Never put the synthetic shared key in a browser or inject it at Front Door as a substitute for authentication.

`frontDoorOriginMode` (azd: `PROCUREMENT_FRONT_DOOR_ORIGIN_MODE`) defaults to `disabled` in the templates, which keeps app ingress inside the Container Apps environment; deployed environments set `enabled`. Reverting the value to `disabled` and redeploying the application phase closes the environment-boundary app ingress; coordinate disabling the Front Door route and verify rollback. The datastore phase deliberately leaves app revisions and ingress untouched.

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
4. Enforce the actual profile's `X-Azure-FDID` at the origin. The app does this through [`front-door-origin.ts`](../../procurement-system/src/officer-workspace/front-door-origin.ts), and only when `frontDoorOriginMode` is `enabled`. Enabled mode also requires `frontDoorId` (`PROCUREMENT_FRONT_DOOR_ID`), a GUID; the deployment fails if it is empty, and the app refuses to start if it is missing or invalid.
   - Requests whose header is exactly the configured ID, compared case-insensitively, continue to the existing guards.
   - A wrong, empty, list-valued or repeated header returns 403 before any other handling, including `/healthz` and requests with the synthetic key.
   - An **absent** header is treated as the internal path. Container Apps probes and the journey and campaign jobs call the app inside the environment without the header, and the environment accepts only approved private endpoints. Those requests still pass through the synthetic key guard. Front Door always adds the header, so a Front Door request cannot omit it. The control therefore rejects other Front Door profiles and misrouted requests; it does not authenticate users or prove the network path.
   - When disabled, the app receives no extra environment variables and ignores the header. On 2026-12-06, a what-if comparison against `rg-procurement-test-synthetic` produced identical changes for `main` and this control. The control is covered by deployment runtime tests; it is not verified end to end through Front Door.
5. Request one distinct public HTTPS hostname for each of test, qualification and prod-sim, e.g. `procurement-test.<approved-domain>`, `procurement-qualification.<approved-domain>` and `procurement-prod-sim.<approved-domain>`. These are placeholders, not approved or registered names. The landing-zone owner chooses the domain, manages DNS/certificates and WAF, and confirms final hostnames before #130 redirect URIs are configured.
6. Once all release gates are met, the platform team creates the private origins and coordinates the request description and profile identity with procurement. The procurement environment owner lists pending connections, independently matches each request to the agreed Front Door profile, and approves each matching **environment private endpoint connection** (not the managed endpoint resource). Verify `Approved` and allow for propagation. Never approve an unknown request. No approval is implied by this record.

```powershell
az network private-endpoint-connection list --subscription fa68ebb3-c4c4-4b3f-8c91-cbef4c119d77 --resource-group <resource-group> --name <managed-environment> --type Microsoft.App/managedEnvironments
az network private-endpoint-connection approve --subscription fa68ebb3-c4c4-4b3f-8c91-cbef4c119d77 --id <matching-environment-connection-resource-id>
```

## Deployed platform state

All three environments are live behind their Front Door endpoints (see the status table). The record below is the initial test inventory from 2026-12-06. It is kept for the approval provenance. The route has since been enabled, and app ingress has been opened at the environment boundary.

On 2026-12-06, the landing-zone team deployed test resources in its Connectivity subscription. A read-only ARM inventory (API `2025-04-15`) found the following.

**Front Door profile and edge**
- Profile: `afd-procurement-tst`, Premium SKU, in `rg-alz-edge-procurement-tst-swedencentral`.
- FDID: `5e99a819-ee4b-4e2d-9cc1-cc7ea5866805`. This value is not a secret.
- Endpoint: `afd-procurement-tst-ijge4whu3skd4-fgfxf7eehwbvbrdu.b02.azurefd.net`.
- WAF: Prevention mode with Default Rule Set 2.2.
- No custom domains or rule sets exist yet.

**Origin and route**
- Origin group `procurement-test` probes `GET /healthz` over HTTPS every 240 seconds.
- It has one origin, the Sweden Central test origin with priority 1. It targets `cae-procurement-tst-pri` (`managedEnvironments`, `swedencentral`).
- The origin uses `ca-procurement-tst-pri.redwave-ec4e0cc7.swedencentral.azurecontainerapps.io` as both hostname and origin host header. That is the expected external-ingress FQDN, which is not yet live: the app is still `.internal` with `external: false`. Re-check the FQDN after enabling app ingress.
- The only route, `health` (`/healthz`), is **disabled**. The endpoint returns 404.
- No qualification, prod-sim or standby origins exist yet.

**Private endpoint connection**
- The test environment has exactly one connection, with status `Approved`.
- Its private endpoint is in Front Door's managed subscription and resource group `eafd-Prod-swedencentral`.
- Its request message, "Landing zone procurement test Front Door", matches the origin.

**Approval provenance**
- The activity log shows Front Door's service principal creating the connection proxy at 09:33Z.
- The environment owner's own user account approved it from the procurement side. The first attempt failed; the retry succeeded at 09:42:47Z.
- Azure does not expose a direct link from that endpoint to the profile. The match is based on the request message, the managed subscription and the target environment.

Still to do:
- A custom domain to replace the generated `azurefd.net` hosts.
- The Front Door failover and rollback drills, tracked in [#250](https://github.com/JoranBergfeld/procurement-automation/issues/250).

The workspace still runs on synthetic data. This is not a production or compliance determination.

## Sources and unresolved dependencies

- [#132 ownership and request](https://github.com/JoranBergfeld/procurement-automation/issues/132); [#130 authentication prerequisite](https://github.com/JoranBergfeld/procurement-automation/issues/130).
- [Microsoft ACA Front Door tutorial](https://learn.microsoft.com/en-us/azure/container-apps/how-to-integrate-with-azure-front-door), [Front Door Private Link](https://learn.microsoft.com/en-us/azure/frontdoor/private-link), [origin security](https://learn.microsoft.com/en-us/azure/frontdoor/origin-security), [health probes](https://learn.microsoft.com/en-us/azure/frontdoor/health-probes).
- [Supporting research](../research/front-door-container-apps-private-link.md), [conditional assumptions](../assumptions/front-door-origin.md), [landing-zone restrictions](azure-landing-zone-workarounds.md), and [deployment envelope](azure-deployment-envelope.md). The latter names West Europe as a planned standby; France Central is the observed synthetic workaround, not a change to that planning decision.
