// Read-only DEPLOY-001 evidence: reads ARM state and the promotion ledger, then derives contract selectors.
import { existsSync, readFileSync } from "node:fs";
import { collectEnvironment } from "../src/deployment/collector.ts";
import { deriveDeploymentEvidence } from "../src/deployment/observer.ts";
import { PROMOTION_ORDER } from "../src/deployment/promotion.ts";
import { args, confirmSubscription, fail, runner } from "./cli.mjs";

const options = args({ ledger: { type: "string", default: "promotion-ledger.jsonl" }, environments: { type: "string", default: PROMOTION_ORDER.join(",") } });
try {
  await confirmSubscription(options.subscription);
  const ledger = existsSync(options.ledger) ? readFileSync(options.ledger, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const environments = {};
  for (const environment of options.environments.split(",")) environments[environment] = await collectEnvironment({ runner, subscriptionId: options.subscription, environment });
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
  }
  process.stdout.write(`${JSON.stringify({ contract: "DEPLOY-001", evidence, observation_gaps: gaps, synthetic_only: true, contract_approved: false }, null, 2)}\n`);
} catch (error) {
  fail(error);
}
