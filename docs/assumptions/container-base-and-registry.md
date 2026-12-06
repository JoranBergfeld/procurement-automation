# Container base image and npm registry

**Status:** Conditional; pending owner ratification and the first Dependabot update. Decision: [container base image and npm registry](../decisions/container-base-and-registry.md).

| Assumption | Evidence and uncertainty | Impact if false |
|---|---|---|
| Public npm is an acceptable source for this repository's current synthetic build, with no mandatory enterprise mirror or additional supplier approval. | The repository and issue are public, and [#159](https://github.com/JoranBergfeld/procurement-automation/issues/159) asks for this choice. No owner-approved registry policy was identified. This is not a compliance determination. | The lockfile and build environment need an approved source before use under that policy. |
| Dependabot will notice a changed digest for the existing Docker tag and propose updating both Dockerfile stages. | Docker documents scheduled Docker tag and digest updates, but this repository's new configuration has not yet produced a digest-update pull request. | The pinned image can miss security fixes until a maintainer updates it manually or repairs the update path. |

**Validation owner:** repository owner. **Triggers:** ratify the source choice before applying a different enterprise policy or using the system beyond the synthetic profile; inspect the first Docker digest-update pull request after the configuration is merged.

## Sources

- [#159](https://github.com/JoranBergfeld/procurement-automation/issues/159)
- [Container base image and npm registry decision](../decisions/container-base-and-registry.md)
- [Docker: pin base image versions](https://docs.docker.com/build/building/best-practices/#pin-base-image-versions)
