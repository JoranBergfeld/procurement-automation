# Resource naming migration

**Status:** Conditional, unverified.

The application and campaign currently assume that the OpenAI and judge
endpoints belong to the same Foundry account and use the public Azure
`.openai.azure.com` and `.cognitiveservices.azure.com` hostnames. The existing
shared manifest and workflow defaults are evidence of the current synthetic
configuration, not proof this holds in another subscription or cloud.

If the assumption is false, derived endpoints can target the wrong account or
be unreachable; deployment and campaign execution must not proceed until
explicit endpoint configuration and access are verified. Validation owner:
the owner. Trigger: before promoting to a different Foundry account or Azure
subscription. See the [migration decision](../decisions/resource-naming-migration.md)
and [#155](https://github.com/JoranBergfeld/procurement-automation/issues/155).
