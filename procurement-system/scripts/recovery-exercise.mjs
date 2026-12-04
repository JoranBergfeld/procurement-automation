// DEPLOY-002 recovery exercise. --replay <log.jsonl> rebuilds evidence from a recorded or controlled-clock log;
// otherwise prints the plan, and --execute runs a real outage/failover against qualification.
import { appendFileSync, readFileSync } from "node:fs";
import { buildRecoveryEvidence, runRecoveryExercise } from "../src/deployment/recovery.ts";
import { args, clock, confirmSubscription, fail, runner } from "./cli.mjs";

const options = args({
  replay: { type: "string" }, log: { type: "string", default: "recovery-exercise.jsonl" }, exercise: { type: "string" },
  operator: { type: "string" }, "authorised-operators": { type: "string", default: "" },
  "business-owner": { type: "string" }, "approved-at": { type: "string" },
  "resource-group": { type: "string", default: "rg-procurement-qualification-synthetic" },
  "primary-app": { type: "string" }, "standby-journey-job": { type: "string" },
});
const report = (log) => process.stdout.write(`${JSON.stringify({ contract: "DEPLOY-002", evidence: buildRecoveryEvidence(log), synthetic_only: true, contract_approved: false }, null, 2)}\n`);
try {
  if (options.replay) {
    report(readFileSync(options.replay, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));
  } else {
    for (const required of ["exercise", "operator", "business-owner", "approved-at", "primary-app", "standby-journey-job"]) if (!options[required]) throw new Error(`--${required} is required`);
    const log = [];
    const input = {
      exercise: options.exercise, subscriptionId: options.subscription ?? "<subscription-id>", resourceGroup: options["resource-group"],
      operator: { id: options.operator, type: "human" }, authorisedOperators: options["authorised-operators"].split(",").filter(Boolean),
      approval: { business_owner_id: options["business-owner"], at: options["approved-at"] },
      primaryApp: options["primary-app"], standbyJourneyJob: options["standby-journey-job"], clock,
    };
    if (!options.execute) {
      await runRecoveryExercise({ ...input, record: () => {}, runner: async (c, a) => {
        process.stdout.write(`[dry-run] ${c} ${a.join(" ")}\n`);
        return { exitCode: 1, stdout: "", stderr: "dry run: not executed" };
      } }).catch(() => {});
      process.stdout.write("Dry run only: the exercise stops before injecting an outage. Re-run with --execute --subscription <id> after approval.\n");
    } else {
      await confirmSubscription(options.subscription);
      await runRecoveryExercise({ ...input, runner, record: (e) => { log.push(e); appendFileSync(options.log, `${JSON.stringify(e)}\n`); } }).catch((error) => process.stderr.write(`${error.message}\n`));
      report(log);
      process.stdout.write(`Primary revisions stay deactivated. Restore with: az containerapp revision activate --name ${options["primary-app"]} --revision <name> --resource-group ${options["resource-group"]} --subscription ${options.subscription}\n`);
    }
  }
} catch (error) {
  fail(error);
}
