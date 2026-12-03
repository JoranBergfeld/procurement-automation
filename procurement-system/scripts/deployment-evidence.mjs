import {
  simulatePromotion,
  simulateRecovery,
} from "../src/deployment/simulator.ts";

const scenario = process.argv[2] ?? "DEPLOY-001";
const syntheticDigest =
  "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

if (scenario === "DEPLOY-001") {
  process.stdout.write(JSON.stringify(simulatePromotion({
    releaseDigest: syntheticDigest,
    agentVersion: "DEPLOY-001-AGENT-V1",
  }), null, 2) + "\n");
} else if (scenario === "DEPLOY-002") {
  process.stdout.write(JSON.stringify(simulateRecovery({
    exercise: "DEPLOY-002-EX1",
  }), null, 2) + "\n");
} else {
  process.stderr.write("Usage: node scripts/deployment-evidence.mjs DEPLOY-001|DEPLOY-002\n");
  process.exit(2);
}
