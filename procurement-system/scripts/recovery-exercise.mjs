// Recovery exercise on real infrastructure.
//   --sql-failover         fails the SQL failover group over and back around a regional journey (see README). Its
//                          evidence is measured on a real clock and is not bound to contract DEPLOY-002, which is
//                          judged on the product's controlled-clock exercise in the local simulation.
//   --replay <log.jsonl>   rebuilds evidence from a recorded log.
//   otherwise              the earlier workflow-only exercise: prints the plan, and --execute deactivates the primary app.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildRecoveryEvidence, runRecoveryExercise } from "../src/deployment/recovery.ts";
import { buildRegionalRecoveryEvidence, runRegionalRecoveryExercise } from "../src/deployment/regional-recovery.ts";
import { containerAppsPlatform, containerInstancePlatform } from "../src/deployment/recovery-platforms.ts";
import { recoveryCampaignEvidence } from "../src/deployment/recovery-observations.ts";
import { args, clock, confirmSubscription, fail, runner } from "./cli.mjs";
import { environmentResourceGroup } from "./environment-resources.mjs";

const options = args({
  replay: { type: "string" }, log: { type: "string", default: "recovery-exercise.jsonl" }, exercise: { type: "string" },
  operator: { type: "string" }, "operator-type": { type: "string" }, "authorised-operators": { type: "string", default: "" },
  "business-owner": { type: "string" }, "approved-at": { type: "string" },
  "resource-group": { type: "string", default: process.env.AZURE_RESOURCE_GROUP ?? "" },
  "primary-app": { type: "string" }, "standby-journey-job": { type: "string" },
  "sql-failover": { type: "boolean", default: false }, environment: { type: "string", default: "qualification" },
  platform: { type: "string", default: "container-apps" }, "platform-config": { type: "string" },
  "failover-group": { type: "string" }, "primary-server": { type: "string" }, "standby-server": { type: "string" },
  "no-failback": { type: "boolean", default: false },
  evidence: { type: "string", default: "recovery-evidence.json" },
  "campaign-evidence-dir": { type: "string" }, "application-version": { type: "string", default: "not-recorded" },
});
const report = (log) => process.stdout.write(`${JSON.stringify({ contract: "DEPLOY-002", evidence: buildRecoveryEvidence(log), synthetic_only: true, contract_approved: false }, null, 2)}\n`);
const parse = (path) => readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

function regionalReport(log, logPath, operator) {
  const evidence = { evidence_kind: "measured-real-clock-drill", exercise_kind: "regional-sql-failover", contract: null,
    not_judged: "measured evidence outside contract DEPLOY-002, which is judged on a controlled clock", evidence: buildRegionalRecoveryEvidence(log), synthetic_only: true };
  const logText = readFileSync(logPath, "utf8");
  writeFileSync(options.evidence, `${JSON.stringify(evidence, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(evidence, null, 2)}\nEvidence: ${options.evidence}\nLog: ${logPath}\n`);
  if (options["campaign-evidence-dir"]) {
    const opened = log.find((e) => e.type === "exercise-opened"), initiated = log.find((e) => e.type === "failover-initiated");
    const stopped = log.find((e) => e.type === "exercise-stopped");
    const files = recoveryCampaignEvidence(log, {
      campaignId: opened?.exercise ?? "unknown-exercise", operator, operatorType: initiated?.actor_type ?? "unknown",
      environment: opened?.environment ?? options.environment, applicationVersion: options["application-version"], logText,
      // The journey is complete when the drill ran to its end; what it then observed is for the oracle to judge.
      restored: log.some((e) => e.type === "workflow-restored") && !stopped, reason: stopped?.reason ?? "the exercise did not restore the workflow",
    });
    for (const [path, text] of Object.entries(files)) {
      const target = join(options["campaign-evidence-dir"], ...path.split("/"));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
    process.stdout.write(`Measured evidence laid out for the oracle step's unjudged listing: ${options["campaign-evidence-dir"]}\n`);
  }
}

try {
  options["resource-group"] = environmentResourceGroup(options.environment, options.subscription, options["resource-group"]);
  if (options.replay && options["sql-failover"]) {
    const log = parse(options.replay);
    regionalReport(log, options.replay, log.find((e) => e.type === "failover-initiated")?.actor_id ?? "unknown");
  } else if (options.replay) {
    report(parse(options.replay));
  } else if (options["sql-failover"]) {
    for (const required of ["exercise", "operator", "operator-type", "business-owner", "approved-at"]) if (!options[required]) throw new Error(`--${required} is required`);
    if (!["human", "agent"].includes(options["operator-type"])) throw new Error("--operator-type must be human or agent, whichever actually runs this exercise");
    if (!options.execute) {
      process.stdout.write([
        `Dry run. With --execute --subscription <id> this exercise will, in ${options["resource-group"]}:`,
        "  1. check that the designated primary SQL server holds the primary role;",
        "  2. run the primary region's journey, which must acknowledge a marker offer;",
        "  3. stop the primary application tier and fail the SQL failover group over to the standby without data loss;",
        "  4. run the standby region's journey until it succeeds, and require the marker offer and its evidence there;",
        options["no-failback"] ? "  5. leave SQL failed over (--no-failback)." : "  5. fail back, restore the primary tier and run the primary journey again.",
        "Nothing was changed.", "",
      ].join("\n"));
    } else {
      await confirmSubscription(options.subscription);
      const common = { runner, subscriptionId: options.subscription, resourceGroup: options["resource-group"] };
      let platform, servers;
      if (options.platform === "container-instances") {
        for (const required of ["platform-config", "failover-group", "primary-server", "standby-server"]) if (!options[required]) throw new Error(`--${required} is required for --platform container-instances`);
        platform = containerInstancePlatform({ ...common, config: JSON.parse(readFileSync(options["platform-config"], "utf8")) });
        servers = { primary: options["primary-server"], standby: options["standby-server"], failoverGroup: options["failover-group"] };
      } else {
        const discovered = await containerAppsPlatform(common);
        platform = discovered;
        servers = discovered.servers;
      }
      const log = [];
      const result = await runRegionalRecoveryExercise({
        exercise: options.exercise, environment: options.environment, subscriptionId: options.subscription, resourceGroup: options["resource-group"],
        operator: { id: options.operator, type: options["operator-type"] }, authorisedOperators: options["authorised-operators"].split(",").filter(Boolean),
        approval: { business_owner_id: options["business-owner"], at: options["approved-at"] },
        failoverGroup: servers.failoverGroup, primaryServer: servers.primary, standbyServer: servers.standby,
        platform, runner, clock, failback: !options["no-failback"],
        record: (e) => { log.push(e); appendFileSync(options.log, `${JSON.stringify(e)}\n`); process.stderr.write(`${e.at ?? ""} ${e.type}${e.phase ? ` ${e.phase}` : ""}${e.status ? ` ${e.status}` : ""}\n`); },
      }).catch((error) => { process.stderr.write(`${error.message}\n`); return { status: "error", reason: error.message }; });
      process.stderr.write(`Exercise result: ${result.status} (${result.reason})\n`);
      if (log.length) regionalReport(log, options.log, options.operator);
      if (result.status !== "restored") process.exitCode = 1;
    }
  } else {
    for (const required of ["exercise", "operator", "business-owner", "approved-at", "primary-app", "standby-journey-job"]) if (!options[required]) throw new Error(`--${required} is required`);
    const log = [];
    const input = {
      exercise: options.exercise, subscriptionId: options.subscription ?? "<subscription-id>", resourceGroup: options["resource-group"],
      operator: { id: options.operator, type: options["operator-type"] ?? "human" }, authorisedOperators: options["authorised-operators"].split(",").filter(Boolean),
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
