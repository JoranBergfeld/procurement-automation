// Read-only DEPLOY-001 evidence: reads ARM state and the promotion ledger, then derives contract selectors.
import { existsSync } from "node:fs";
import { collectEnvironment, readLedgers } from "../src/deployment/collector.ts";
import { deriveDeploymentEvidence } from "../src/deployment/observer.ts";
import { PROMOTION_ORDER } from "../src/deployment/promotion.ts";
import { args, confirmSubscription, fail, runner } from "./cli.mjs";
import { environmentResourceGroup } from "./environment-resources.mjs";

const options = args({
  ledger: { type: "string", multiple: true },
  environments: { type: "string", default: PROMOTION_ORDER.join(",") },
  // environment=group for environments outside the adoption manifest, e.g. a fresh subscription.
  "resource-group": { type: "string", multiple: true },
});
const configuredGroups = Object.fromEntries((options["resource-group"] ?? []).map((entry) => entry.split("=", 2)));
try {
  await confirmSubscription(options.subscription);
  // --ledger may repeat; named ledgers must exist. Without it, the default ledger is read when present.
  const ledger = readLedgers(options.ledger ?? (existsSync("promotion-ledger.jsonl") ? ["promotion-ledger.jsonl"] : []));
  const environments = {};
  for (const environment of options.environments.split(",")) {
    let resourceGroup;
    try {
      resourceGroup = environmentResourceGroup(environment, options.subscription, configuredGroups[environment]);
    } catch (error) {
      environments[environment] = { complete: false, regions: [], federated_subjects: [], runtime_principal_ids: [], migration_principal_ids: [], error: error.message };
      continue;
    }
    environments[environment] = await collectEnvironment({ runner, subscriptionId: options.subscription, environment, resourceGroup });
  }
  const evidence = deriveDeploymentEvidence({ ledger, environments });
  const gaps = [...new Set([...PROMOTION_ORDER, ...Object.keys(environments)])]
    .filter((name) => !environments[name]?.complete || environments[name].regions.length === 0)
    .map((name) => ({
      environment: name,
      error: environments[name]
        ? environments[name].error ?? "no regional apps observed"
        : "required environment observation not collected",
    }));
  for (const [environment, observed] of Object.entries(environments)) {
    if (observed.datastore?.error) gaps.push({ environment, error: observed.datastore.error });
    if (observed.datastore?.migration_runs_error) gaps.push({ environment, error: observed.datastore.migration_runs_error });
  }
  process.stdout.write(`${JSON.stringify({ contract: "DEPLOY-001", evidence, observation_gaps: gaps, synthetic_only: true, contract_approved: false }, null, 2)}\n`);
} catch (error) {
  fail(error);
}
