// azd preprovision hook: refuse anything but a synthetic environment and a digest-only image.
import { parseImageReference, PROMOTION_ORDER } from "../src/deployment/promotion.ts";
import { environmentResourceGroup } from "./environment-resources.mjs";

const env = process.env;
const problems = [];
if (!PROMOTION_ORDER.includes(env.AZURE_ENV_NAME)) problems.push(`AZURE_ENV_NAME must be one of ${PROMOTION_ORDER.join(", ")}`);
try {
  environmentResourceGroup(env.AZURE_ENV_NAME, env.AZURE_SUBSCRIPTION_ID, env.AZURE_RESOURCE_GROUP);
} catch (error) {
  problems.push(error.message);
}
try {
  parseImageReference(env.PROCUREMENT_IMAGE_REFERENCE ?? "");
} catch (error) {
  problems.push(error.message);
}
if (!env.PROCUREMENT_AGENT_VERSION) problems.push("PROCUREMENT_AGENT_VERSION is required");
if (env.PROCUREMENT_COST_CENTER && !env.PROCUREMENT_COST_CENTER.trim()) problems.push("PROCUREMENT_COST_CENTER must not be whitespace-only");
if (env.PROCUREMENT_RESOURCE_OWNER && !env.PROCUREMENT_RESOURCE_OWNER.trim()) problems.push("PROCUREMENT_RESOURCE_OWNER must not be whitespace-only");

if (problems.length) {
  process.stderr.write(`Refusing to provision:\n- ${problems.join("\n- ")}\n`);
  process.exit(1);
}
process.stdout.write(`Synthetic ${env.AZURE_ENV_NAME} provisioning of ${env.PROCUREMENT_IMAGE_REFERENCE}\n`);
