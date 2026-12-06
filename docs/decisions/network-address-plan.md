# Network address plan per environment

**Status:** Decided by the repository owner on 2026-12-06. Implemented in
code; not yet rolled out to `qualification` or `prod-sim`.

## Decision

Every environment gets its own virtual network address space in each region.
No two environments overlap.

| Environment | Primary region | Warm standby region |
|---|---|---|
| `test` | `10.40.0.0/16` | `10.41.0.0/16` |
| `qualification` | `10.50.0.0/16` | `10.51.0.0/16` |
| `prod-sim` | `10.60.0.0/16` | `10.61.0.0/16` |
| Reserved: `datastore-validation.bicep` | `10.80.0.0/16` | `10.81.0.0/16` |

Inside each address space the subnets stay as they were: the Container Apps
subnet is the first `/23` (`x.y.0.0/23`) and the private-endpoint subnet is
the `/27` directly after it (`x.y.2.0/27`).

The plan is kept in
[`procurement-system/infrastructure/network-address-plan.json`](../../procurement-system/infrastructure/network-address-plan.json).
`modules/environment.bicep` reads it and derives the subnets with
`cidrSubnet`. A test checks that no ranges overlap, that none overlaps the
ranges Azure Container Apps reserves, and that `test` keeps its current
ranges.

## Context

Before this change every environment used `10.40.0.0/16` for its primary
region and `10.41.0.0/16` for its standby region. The environments are in
separate resource groups and are not peered to each other, so this worked.
It would block any later connection to a shared hub network or between
environments, because peered networks cannot overlap.

The
[landing-zone workarounds](azure-landing-zone-workarounds.md) record that the
Sandbox subscription denies peering to another subscription and that a hub
network is a platform prerequisite not yet provided. This plan does not
create a hub. It removes one reason the workload could not join one.

## Consequences

- `test` keeps its ranges, so its next deployment changes nothing.
- `qualification` and `prod-sim` change ranges. Azure does not allow
  changing the address prefix of a subnet that a Container Apps environment
  or a private endpoint uses, and a Container Apps environment cannot move
  to another subnet. Rolling this out to those two environments therefore
  means recreating their networks, Container Apps environments and private
  endpoints: delete and redeploy the environment's resource group, or deploy
  it to a new resource group and switch over. A plain redeployment over the
  existing resources fails.
- Each `/16` leaves room for more subnets in the same region later.
- A hub network, when provided, must avoid these ranges, or this plan must
  change with it.

## Open questions

- When to recreate `qualification` and `prod-sim`. This record does not
  schedule it.
- Whether the landing-zone IP address management should own these ranges
  once a hub exists.

## Sources

- [Azure Container Apps: virtual network configuration](https://learn.microsoft.com/azure/container-apps/custom-virtual-networks):
  subnet size cannot be changed after the environment is created, and the
  address ranges the platform reserves.
