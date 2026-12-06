# Container base image and npm registry

**Status:** Implemented under delegation for [#159](https://github.com/JoranBergfeld/procurement-automation/issues/159); pending owner ratification.

## Decision and context

- Pin both stages to the same `node:24-bookworm-slim` OCI index digest. The tag remains visible; the digest fixes the image selected for each supported architecture. The digest was resolved from Docker Hub and independently hashed on 2026-12-06; its index includes `linux/amd64`, the release platform.
- Configure weekly Dependabot Docker version updates for `procurement-system/`. This is the narrow exception requested in #159 to the earlier [security-maintenance decision](security-maintenance-workflows.md#decisions) not to enable version-update pull requests. Updates require review and are not auto-merged.
- Use public npm registry URLs in the lockfile rather than the Azure Artifacts mirror. Preserve the locked package versions and existing integrity values; this changes the download source, not the dependency selection. A local npm configuration may still select its own registry proxy.
- Check repository Dockerfiles for digest-pinned `FROM` instructions on pull requests and before an authenticated promotion build. Pull-request CI also builds the release image without pushing it and checks the existing provenance workflow contract.

## Consequences and open questions

- Digest pinning does not by itself make the whole build reproducible or prove the base image is safe. Updates must be reviewed and merged to receive base-image fixes; the first actual Dependabot digest-update pull request remains to be observed after this configuration reaches the default branch.
- The current branch ruleset requires only `mixed-changes`. The new container check reports a failing pull-request check but is not yet a required merge check; the owner must add `container-image` to the ruleset if merge blocking is intended. The promotion workflow independently refuses unpinned Dockerfiles.
- The lockfile's existing integrity values include SHA-1 as well as SHA-512. This change does not upgrade the hashes or constitute a security approval of npm packages.
- A protected attested promotion is not dispatched by this change; the owner controls its environment gates. The public-registry choice and update-path assumptions are recorded [separately](../assumptions/container-base-and-registry.md).

## Evidence

The [pull-request image check](https://github.com/JoranBergfeld/procurement-automation/actions/runs/47641049885) built both Linux/amd64 stages and prepared the eForms SDK without publishing an image. It also ran the digest guard and release-workflow contract tests. This was not an attested promotion; later revisions have their own pull-request checks.

The development workstation could not reach npmjs.org directly because its TLS handshake failed. A fresh install through its configured registry proxy succeeded; the hosted image build also installed the public-lockfile dependencies.

## Sources

- [#159](https://github.com/JoranBergfeld/procurement-automation/issues/159) and [CI/CD pipeline and supply-chain security](https://github.com/JoranBergfeld/procurement-automation/issues/37)
- [Docker: pin base image versions](https://docs.docker.com/build/building/best-practices/#pin-base-image-versions)
- [GitHub: Dependabot configuration options](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference)
