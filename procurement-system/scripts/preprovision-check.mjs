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
const costAlertsMode = env.PROCUREMENT_COST_ALERTS_MODE || "disabled";
if (!["disabled", "enabled"].includes(costAlertsMode)) problems.push("PROCUREMENT_COST_ALERTS_MODE must be disabled or enabled");
if (costAlertsMode === "enabled") {
  if (!/^[A-Za-z]{3}$/.test(env.PROCUREMENT_COST_CURRENCY ?? "")) problems.push("PROCUREMENT_COST_CURRENCY must be an ISO 4217 code when cost alerts are enabled");
  for (const name of ["PROCUREMENT_COST_DAILY_THRESHOLD", "PROCUREMENT_COST_ANOMALY_PERCENT", "PROCUREMENT_COST_ANOMALY_FLOOR"]) {
    if (!/^[1-9]\d{0,8}$/.test(env[name] ?? "")) problems.push(`${name} must be a positive whole number when cost alerts are enabled`);
  }
  if (Number(env.PROCUREMENT_COST_ANOMALY_PERCENT) <= 100) problems.push("PROCUREMENT_COST_ANOMALY_PERCENT must exceed 100");
}

if (problems.length) {
  process.stderr.write(`Refusing to provision:\n- ${problems.join("\n- ")}\n`);
  process.exit(1);
}
process.stdout.write(`Synthetic ${env.AZURE_ENV_NAME} provisioning of ${env.PROCUREMENT_IMAGE_REFERENCE}\n`);
