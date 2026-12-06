# Azure Front Door to Container Apps over Private Link

- **Supporting research:** [issue #132](https://github.com/JoranBergfeld/procurement-automation/issues/132); sources read 2026-12-06. This is not a deployment authorization or a platform decision.
- **Finding:** Microsoft documents a Front Door **Premium** private origin directly targeting a Container Apps **workload profiles environment**, including an internal environment with public network access disabled. The app's own ingress visibility, approval, origin hostname, health and security controls still matter. No deployment or connectivity was tested. [ACA tutorial][aca], [internal VNet tutorial][internal], [Front Door Private Link][pl]

## Resource and ingress requirements

- Register `Microsoft.Cdn`; Standard Front Door does not support Private Link origins. ACA private endpoints require public network access disabled and support both Consumption and Dedicated **workload profiles**; they incur Private Link and dedicated private-endpoint infrastructure charges. This is not support for a legacy Consumption-only environment. [ACA tutorial][aca], [ACA private endpoints][aca-pe]
- Microsoft explicitly describes `internal` VIP + `publicNetworkAccess: Disabled` + Private Link, with optional zone redundancy and a custom VNet. An internal environment requires `vnetConfiguration.infrastructureSubnetId`. Its accessibility level cannot be changed after creation. Microsoft also documents a separate example without a customer VNet or customer-created private endpoint. [Internal VNet tutorial][internal], [environment schema][env-schema], [ingress overview][ingress], [ACA tutorial][aca]
- For the **direct app FQDN** route, enable HTTP ingress and use app ingress `external: true`: this publishes the app at the environment boundary, not necessarily to the internet. An internal environment still has no public endpoint. With `external: false`, the app's FQDN is reachable only inside the environment; the internal load balancer returns 404. Environment-level HTTP routes can separately expose an internally configured app; this is a distinct pattern, not an assurance that its app FQDN works via Front Door. ACA private endpoints support inbound HTTP, not arbitrary TCP. [Ingress overview][ingress], [environment routing][routing], [ACA tutorial][aca]
- Issue #132's [region module](../../procurement-system/infrastructure/modules/region.bicep) currently sets the environment `internal: true`, `publicNetworkAccess: 'Disabled'` and app `ingressExternal: false`. Thus the documented direct-app pattern needs an explicitly reviewed ingress change; it is not solved by adding Front Door alone. These source settings are not proof of the live deployment. [Ingress overview][ingress]

## API/Bicep contract

The following is an illustrative **origin properties fragment**, not a deployment. The parent is an origin group under a `Premium_AzureFrontDoor` profile; a Front Door endpoint and route to the group are also required. The `2024-02-01` origin schema supports these fields; the Microsoft ACA CLI example uses the **app FQDN** for both host fields, the **environment resource ID** for Private Link, and `managedEnvironments` as the target subresource. [Origin schema][origin-schema], [ACA tutorial][aca]

```bicep
resource origin 'Microsoft.Cdn/profiles/originGroups/origins@2024-02-01' = {
  parent: originGroup
  name: 'aca'
  properties: {
    hostName: appFqdn
    originHostHeader: appFqdn
    enabledState: 'Enabled'
    httpsPort: 443
    enforceCertificateNameCheck: true
    sharedPrivateLinkResource: {
      privateLink: { id: environmentResourceId }
      groupId: 'managedEnvironments'
      privateLinkLocation: frontDoorPrivateLinkRegion
      requestMessage: 'Front Door ACA request'
    }
  }
}
```

`sharedPrivateLinkResource.status` describes connection state; setting it on the origin is not the environment owner's approval. The environment schema **2026-07-01** includes `properties.publicNetworkAccess` and `vnetConfiguration.internal`; the published **2025-01-01** schema omits `publicNetworkAccess`, while **2025-07-01** includes it. Check the actual API version/module schema rather than assuming every version exposes the property. [Origin schema][origin-schema], [environment schema][env-schema], [2025-01 schema][env-old], [2025-07 schema][env-2025]

Set the origin host header explicitly: ARM deployments leaving it blank forward the incoming hostname, which can misroute ACA ingress. For HTTPS forwarding and probes, the origin must present a trusted complete certificate chain matching the origin hostname; Microsoft recommends keeping certificate-name checks enabled. Front Door terminates and re-encrypts TLS and does **not** support mTLS from Front Door to an origin. [Origins][origin], [TLS][tls], [Front Door Private Link][pl]

## Endpoint ownership and approval

1. Front Door creates its private endpoint in a **Front Door-managed regional network**, not a customer-owned endpoint. The environment receives a pending connection request; it cannot carry private traffic before approval. [Front Door Private Link][pl]
2. The ACA environment/service owner, or a principal authorized on that resource, reviews the request under **Container Apps environment → Settings → Networking → private endpoint connections** and approves the matching request; wait for `Approved` and propagation. Microsoft's ACA tutorial warns that Front Door might create multiple requests: review and approve each matching request. The tutorial also lists connections using `az network private-endpoint-connection list --name <environment> --resource-group <group> --type Microsoft.App/managedEnvironments`, then approves using `az network private-endpoint-connection approve --id <connection-resource-id>`; this is the **environment's connection ID**, not the Front Door-managed endpoint ID. [ACA tutorial][aca], [internal VNet tutorial][internal]
3. Generic Microsoft Private Link RBAC guidance identifies provider-resource `privateEndpointConnections/read` and `/write` for manual approval. Verify exact ACA provider operations and scope in the target tenant; Front Door's managed endpoint is not evidence that the approver owns its subscription. Automatic approval exists generically, but the Front Door ACA procedure explicitly uses approval; do not assume automation bypasses it. [Private Link RBAC][rbac], [Private Link management][manage], [Front Door Private Link][pl]

The internal-VNet tutorial also creates a **separate customer VNet private endpoint** and private DNS for VNet clients. Its diagram describes traffic arriving at that workload endpoint, whereas the general Front Door documentation says Front Door creates its own endpoint in its managed network. Do not assume the customer endpoint, subnet or DNS zone is the Front Door-managed endpoint, or that it is always required for Front Door: the simpler ACA Front Door tutorial creates no customer endpoint. Validate customer-side DNS separately for other private clients. [Internal VNet tutorial][internal], [ACA tutorial][aca], [Front Door Private Link][pl]

## Origin restrictions and probes

- Disable ACA public network access and govern other private paths; private networking alone does not establish that all traffic came from one Front Door profile. Microsoft says Front Door adds `X-Azure-FDID`, whose value must match the profile's unique Front Door ID; use it as an additional origin check, rejecting absent/wrong values. Its guidance for public IP origins combines the header with network filtering because the Front Door backend IP ranges are shared. The header is not a secret or a substitute for restricting reachable paths. ACA's documented native ingress restrictions are IPv4 CIDR allow/deny rules, not an ACA-specific FDID header rule; application or another verified origin-side control is needed. Verify header behavior and spoofing resistance end-to-end before treating it as a control. [Origin security][security], [ACA IP restrictions][ip]
- HTTP/HTTPS health probes follow the same private path as traffic; use a working path/method returning **200**, with a compatible hostname and protocol. HEAD is the default for new profiles; GET is supported. Probe ports are the same as origin traffic, and probe volume can be high across edge locations. A single-origin group can disable probes; with multiple enabled origins it cannot. If **all** origins fail probing, Front Door nevertheless distributes requests round-robin among them. [Health probes][health], [Front Door Private Link][pl]
- The current [runtime guard](../../procurement-system/src/officer-workspace/runtime-guard.ts) returns 200 for `/healthz` before the synthetic key check and requires the key for other paths. This shows a potential probe path, not readiness or proof that HEAD, host routing, FDID filtering, TLS and private connectivity work together. Do not treat the health endpoint, probe user agent or an unauthenticated header as user authorization. [Health probes][health]

## Regions, resilience and open qualifications

- `privateLinkLocation` selects the **Front Door regional private-link cluster**, not necessarily the ACA resource region. Microsoft lists **Sweden Central**, **France Central**, and **West Europe** as supported Front Door Private Link regions. France Central is the observed synthetic standby; West Europe remains the planning candidate. If an origin's region is not listed, Microsoft says to use a nearest supported region, adding a cross-region hop and latency. This listing is not proof of subscription capacity, policy permission or a procurement-data residency guarantee; Front Door edge, processing, logging and support paths require separate boundary review. [Front Door Private Link][pl], [deployment envelope](../decisions/azure-deployment-envelope.md)
- Use multiple private origins in the same group with distinct Private Link regions for regional-cluster redundancy; use separate application instances for origin redundancy. Multiple regional paths to the **same** app do not survive loss of that app or its ACA region. Priorities select healthy primary/backup origins; no recovery objective or actual failover is established here. An origin group cannot mix public and private origins. When converting existing origins, Microsoft says to remove all but one, enable and approve it, then add the others. [Front Door Private Link][pl], [origins][origin], [health probes][health]
- Within one profile, origins with the same resource ID, group ID and Private Link region normally share one endpoint; changing any of those or the profile creates additional endpoints requiring approval. Avoid different origin ports on the same tuple: Microsoft warns of routing issues. Each Front Door regional cluster has a documented **7,200 requests/second per profile** limit; excess receives 429. [Front Door Private Link][pl]
- Microsoft sources conflict on the ACA subresource spelling: the Front Door tutorial uses **`managedEnvironments`**, while the generic ACA private endpoint DNS table says **`managedEnvironment`**. Read-only queries of all five deployed environments' `privateLinkResources` with API `2025-07-01` returned **`managedEnvironments`** on 2026-12-06. Reconfirm before use; do not silently treat the spellings as interchangeable. The HTTPS probe's FDID behavior, internal-app environment-route variant, exact approval permissions, regional quota/policy and actual failover remain unverified. [ACA tutorial][aca], [ACA private endpoints][aca-pe], [Private Link management][manage]

[aca]: https://learn.microsoft.com/en-us/azure/container-apps/how-to-integrate-with-azure-front-door
[internal]: https://learn.microsoft.com/en-us/azure/container-apps/front-door-custom-virtual-network-private-link
[aca-pe]: https://learn.microsoft.com/en-us/azure/container-apps/private-endpoints-with-dns
[pl]: https://learn.microsoft.com/en-us/azure/frontdoor/private-link
[ingress]: https://learn.microsoft.com/en-us/azure/container-apps/ingress-overview
[routing]: https://learn.microsoft.com/en-us/azure/container-apps/rule-based-routing
[env-schema]: https://learn.microsoft.com/en-us/azure/templates/microsoft.app/2026-07-01/managedenvironments
[env-old]: https://learn.microsoft.com/en-us/azure/templates/microsoft.app/2025-01-01/managedenvironments
[env-2025]: https://learn.microsoft.com/en-us/azure/templates/microsoft.app/2025-07-01/managedenvironments
[origin-schema]: https://learn.microsoft.com/en-us/azure/templates/microsoft.cdn/2024-02-01/profiles/origingroups/origins
[origin]: https://learn.microsoft.com/en-us/azure/frontdoor/origin
[tls]: https://learn.microsoft.com/en-us/azure/frontdoor/end-to-end-tls
[security]: https://learn.microsoft.com/en-us/azure/frontdoor/origin-security
[ip]: https://learn.microsoft.com/en-us/azure/container-apps/ip-restrictions
[health]: https://learn.microsoft.com/en-us/azure/frontdoor/health-probes
[rbac]: https://learn.microsoft.com/en-us/azure/private-link/rbac-permissions
[manage]: https://learn.microsoft.com/en-us/azure/private-link/manage-private-endpoint
