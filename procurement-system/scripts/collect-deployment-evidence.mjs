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
  const gaps = Object.entries(environments).filter(([, e]) => !e.complete).map(([name, e]) => ({ environment: name, error: e.error ?? "no regional apps observed" }));
  process.stdout.write(`${JSON.stringify({ contract: "DEPLOY-001", evidence, observation_gaps: gaps, synthetic_only: true, contract_approved: false }, null, 2)}\n`);
} catch (error) {
  fail(error);
}
