# Microsoft Entra sign-in and accounts

**Status:** Implemented in code and infrastructure for [#130](https://github.com/JoranBergfeld/procurement-automation/issues/130), off by default (`authMode=mock`). The `test` app registration `procurement-test-sign-in` exists (client id `7873a435-e96f-4924-98e2-03342b9a7362`, redirect on the `test` Front Door host from [#132](https://github.com/JoranBergfeld/procurement-automation/issues/132), created 2026-12-06 with the registration script). `procurement-qualification-sign-in` (client id `0298510e-99ee-4bf1-85d6-64b4431e0434`) and `procurement-prod-sim-sign-in` (client id `1fec4b5e-530d-4d8e-af47-69589b185378`) were created 2026-12-06 with the same roles, without redirect URIs until their Front Door hosts exist. All three federated credentials trust the runtime identity in the release resource group (`id-procurement-<tst|qual|psim>-runtime`); rerun the registration script once the data scope split moves that identity to `<release resource group>-data`. Pilot users: one tenant-wide member account per role (`pilot-*`), each in one security group `sg-procurement-pilot-<role>`; each group holds its app role on all three service principals, so a user has the same role in every environment. Sign-in has not been switched on in any environment: the Front Door route is not yet open. The partial [case-scoped authorization decision](case-scoped-authorization.md) for #203 replaces the fixture-principal binding described by the original implementation and awaits owner ratification. Supporting assumptions: [Entra sign-in](../assumptions/entra-sign-in.md), [case-scoped authorization](../assumptions/case-scoped-authorization.md).

## Decision

### Owner decisions (from the issue thread)

- People sign in with Microsoft Entra ID in tenant `24eab5ed-cc38-4964-b9d4-e6c478353360`. Every account, bidding parties included, is a **member** user of that tenant. There are no guest invitations and no External ID tenant.
- Each environment (`test`, `qualification`, `prod-sim`) has one single-tenant app registration. This repository owns and deploys it, not the landing zone.
- Roles: procurement officer, platform administrator (new), institution administrator, bidding party, plus the existing roles. Institution and supplier scoping is enforced by the application.

### Implementation decisions

- **Authorization code flow with PKCE, server side.** The app requests `openid profile`, receives an ID token only (access tokens are not issued), validates signature, issuer, audience, tenant, nonce and lifetime, and keeps its own session (`__Host-procurement_session`, 8 h maximum, 30 min idle, stored as a hash).
- **No client secret.** The environment's runtime managed identity signs the client assertion through a federated credential on the app registration. The app refuses `ENTRA_CLIENT_SECRET` when deployed.
- **Two layers of authorization.** Entra app roles say what a person may be; the application provisions an Entra object id (`oid`) as a generated, non-fixture principal with one recorded role and organisation. Sign-in succeeds only if the account is active, the principal still maps to the recorded role, and the token holds that app role. Case routes additionally require the relevant case assignment. The service principal requires assignment, so unassigned users cannot obtain a token.
- **Role mapping and landing pages.**

  | Entra app role | Workspace |
  |---|---|
  | `Platform.Administrator` | Account administration; no case access |
  | `Institution.Administrator` | Organisation-scoped case assignment administration |
  | `Supplier.Representative` | Assigned supplier offers and case-specific confirmations |
  | `Procurement.Officer` | Assigned officer cases |
  | `Procurement.Staff` | Assigned cases, read only |
  | `Procurement.Reviewer` | Assigned cases; escalation decisions and separate-person evidence release |
  | `Procurement.Auditor` | Assigned case evidence |

  Agents, controllers, campaign actors and fixture identities cannot be bound to a person; they remain on the internal synthetic harness.
- **Platform administrator.** Provisions, disables and re-enables accounts, revokes sessions and assigns case roles on `/admin/accounts`. It sees no tender content and cannot change its own account. The first administrator is bootstrapped from `ENTRA_BOOTSTRAP_PLATFORM_ADMIN_OID` only while no recognized platform administrator is registered. Account changes, case assignments, refusals and sign-ins are written to an account audit log. Legacy fixture bindings are disabled and require explicit reprovisioning; see the [migration policy](case-scoped-authorization.md#legacy-binding-migration).
- **Multifactor for privileged roles.** With `ENTRA_PRIVILEGED_MFA=require-amr` (the app's default), platform and institution administrators are refused unless the ID token's `amr` claim shows multifactor. `tenant-policy` defers to Conditional Access instead. Deployments set `tenant-policy` through `PROCUREMENT_ENTRA_PRIVILEGED_MFA`, because this tenant's Conditional Access requires multifactor for all users and its ID tokens carry no `amr`.
- **Mock identities stay local.** `AUTH_MODE=mock` is the local, test and harness mode and is refused together with `NODE_ENV=production`. In Entra mode `/login` and `/campaign/*` return 404; fixture gateway traffic is refused at the product transport boundary and remaining gateway routes are not authorized. Synthetic, mock and `authorization` headers are stripped.
- **Jobs use an internal harness port.** In Entra mode the container exposes a second listener on port 3100 (`HARNESS_PORT`), mapped internally only (`additionalPortMappings` with `external: false`). It serves the same store with the existing fixture identities and still requires the synthetic access key. The journey and campaign jobs target `http://ca-<name>:3100`. Front Door reaches only port 3000.
- **Health probe stays open.** `/healthz` is answered before any sign-in logic and keeps the [Front Door origin contract](front-door-origin-handoff.md). The `X-Azure-FDID` check from #132 runs first on both listeners, so a request stamped by another Front Door profile is refused before sign-in.
- **Opt-in deployment.** `infrastructure/main.bicep` takes `authMode`, `entraClientId`, `publicBaseUrl`, `entraBootstrapPlatformAdminOid` and `entraPrivilegedMfa`. Entra mode fails the deployment without a client id and an `https` public base URL.

## Runbook

1. Register the app (needs the default right to create registrations and read access to the runtime identity):
   `node scripts/entra-app-registration.mjs --environment <env> --public-base-url https://<front-door-host> --apply`
   Without `--apply` it prints the plan. It is idempotent and derives stable app-role ids.
2. `azd env set PROCUREMENT_ENTRA_CLIENT_ID <appId>`, `PROCUREMENT_PUBLIC_BASE_URL https://<front-door-host>` and `PROCUREMENT_ENTRA_BOOTSTRAP_ADMIN_OID <object id of the first platform administrator>`.
3. Create member users and assign their app role (needs **User Administrator**). For the pilot, users instead inherit roles from the `sg-procurement-pilot-<role>` groups assigned on each service principal; the script remains for per-user assignment:
   `node scripts/entra-provision-user.mjs --environment <env> --upn <name>@<verified domain> --display-name "<name>" --role <App.Role> --apply`
   It refuses guest UPNs, forces a password change at first sign-in and prints the temporary password once, on standard error. Hand it over out of band.
4. `azd env set PROCUREMENT_AUTH_MODE entra` and promote through `attested-promotion.yml`.
5. The bootstrap administrator signs in and provisions each person's object id, Entra app role and organisation on `/admin/accounts`. The workspace generates the principal; do not enter a fixture identity.
6. A platform or permitted institution administrator grants the person's case role. A newly created case is not automatically assigned to its creator.
7. Reprovision any disabled legacy binding with the correct role and organisation, then grant case access explicitly. Enabling the old binding is refused. Unsupported workflows remain denied on the Entra listener.

## Consequences

- Deployed environments behave as before until step 4; nothing changes on merge.
- Enabling sign-in needs the Front Door host (#132) and a promotion; the pilot users and groups exist.
- The harness port is plain HTTP inside the Container Apps environment, protected by the internal-only mapping and the access key.
- Disabling an account or revoking sessions takes effect on the next request; case-assignment revocation also applies to an existing session on its next request. Disabling an account does not remove its case grants, so revoke them separately if they must not return on re-enablement. Entra-side disablement takes effect at the next sign-in, at most 8 hours later.
- Case authorization is partial and synthetic-only; real-data mode remains refused. See [#203](https://github.com/JoranBergfeld/procurement-automation/issues/203) and [#202](https://github.com/JoranBergfeld/procurement-automation/issues/202).

## Open questions

- Owner review of the role mapping, generated principal and case-assignment policy, legacy migration and unbindable harness identities.
- Whether the tenant enforces multifactor through Conditional Access (unreadable with the current role) and whether `amr` arrives as expected.
- Institution administrators can manage assignments within their scope, but cannot provision accounts. Complete case-route support and authorization coverage remain open.

## Sources

- Issue [#130](https://github.com/JoranBergfeld/procurement-automation/issues/130) and its tenant test comment.
- Code: `procurement-system/src/identity/`, `procurement-system/src/officer-workspace/server.ts`, `procurement-system/src/officer-workspace/runtime-guard.ts`, `procurement-system/infrastructure/modules/region.bicep`.
- Tests: `procurement-system/tests/end-to-end/entra-sign-in.test.mjs`, `procurement-system/tests/end-to-end/deployment-infrastructure.test.mjs`.
