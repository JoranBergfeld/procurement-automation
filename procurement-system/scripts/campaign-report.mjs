// Turns a tender campaign export into the KPI, outcomes and business-case reports.
//   node scripts/campaign-report.mjs --manifest=<campaign-manifest.json> [--costs=<azure-cost-actuals.json>]
//     [--cost-model=<programme-costs.json>] [--as-of=<instant>] [--out=<dir>]
// Exits non-zero when the separate SQL recompute disagrees with the KPI calculator.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { campaignBusinessCase, campaignKpis, campaignOutcomes, loadCampaign } from "../src/reporting/campaign.ts";
import { compareWithRecompute, recomputeCampaignKpis } from "../src/reporting/campaign-recompute.ts";
import { campaignProgrammeCosts, parseProgrammeCostModel } from "../src/reporting/programme-costs.ts";

const option = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const manifestPath = option("manifest");
if (!manifestPath) { console.error("usage: node scripts/campaign-report.mjs --manifest=<file> [--costs=<file>] [--cost-model=<file>] [--as-of=<instant>] [--out=<dir>]"); process.exit(2); }
const campaign = loadCampaign(resolve(manifestPath));
const asOf = option("as-of") ?? campaign.manifest.exportedAt;
const costs = option("costs") ? JSON.parse(readFileSync(resolve(option("costs")), "utf8")) : null;
const costModel = option("cost-model") ? parseProgrammeCostModel(JSON.parse(readFileSync(resolve(option("cost-model")), "utf8"))) : null;
const out = resolve(option("out") ?? "campaign-report");
mkdirSync(out, { recursive: true });

const kpis = campaignKpis(campaign, asOf);
const recompute = compareWithRecompute(kpis.datasets, recomputeCampaignKpis(resolve(manifestPath), asOf));
const { provenance, ...outcomes } = campaignOutcomes(campaign, asOf);
const businessCase = campaignBusinessCase(campaign, costs, asOf);
const programmeCosts = campaignProgrammeCosts(campaign, resolve(manifestPath), costModel, asOf);
const write = (name, value) => writeFileSync(resolve(out, name), JSON.stringify(value, null, 2) + "\n");
write("kpis.json", { ...kpis, independentRecompute: recompute });
write("outcomes.json", outcomes);
write("outcomes-audit.json", { ...outcomes, provenance });
write("business-case.json", businessCase);
write("programme-costs.json", programmeCosts);

// Elapsed times are kept in hours in the data; a synthetic run lasts seconds, so the summary shows short ones in seconds.
const elapsed = (hours) => hours.map((h) => h < 1 ? `${Math.round(h * 3600)} s` : `${Math.round(h * 100) / 100} h`);
const cell = (value) => value === null || value === undefined ? "n/a" : Array.isArray(value) ? value.join("; ") || "none" : String(value);
const table = (head, rows) => [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");
const money = (value, currency) => value === null || value === undefined ? "unknown" : `${Number(value.toPrecision(10))} ${currency ?? "(currency unknown)"}`;
const lines = [`# Campaign ${campaign.manifest.campaign}: KPI, outcomes and business-case summary`, "",
  `One synthetic campaign${campaign.manifest.profile ? ` (profile ${campaign.manifest.profile})` : ""}; not measurements of Estonian procurement. As of ${asOf}. ` +
    `${campaign.units.length} declared runs, ${campaign.units.filter((u) => !u.excluded).length} measured.`,
  "Scripted and model-driven runs of one tender are separate rows and must not be added together.", "",
  "## KPIs by mode and workflow", "",
  table(["Mode", "Workflow", "Runs", "Buyer effort observed/eligible", "Buyer hours (measured + labelled estimate)", "Cost per procedure or call-off", "Started responses", "Supplier effort observed",
    "Full flow, elapsed", "Publication to signature, elapsed", "Signed runs", "Publication not applicable"],
  Object.entries(kpis.datasets).flatMap(([mode, d]) => Object.entries(d.workflows).map(([workflow, w]) => [mode, workflow, w.units,
    `${w.buyer.observed}/${w.buyer.eligible}`, w.buyer.totalHours === null ? "unknown" : `${w.buyer.measuredHours} + ${w.buyer.estimatedHours}`,
    money(programmeCosts.datasets[mode]?.workflows[workflow]?.costPerProcedure, programmeCosts.currency),
    w.supplier.started, `${w.supplier.observed}/${w.supplier.started}`, elapsed(w.fullFlow.durations), elapsed(w.publicationToSignature.durations),
    `${w.fullFlow.eligibleSigned}/${w.units}`, w.publicationToSignature.notApplicable]))), "",
  "## KPIs by recorded agent arm", "",
  "Arms are descriptive synthetic assignments, not evidence of matching or causal attribution. Unclassified runs are excluded from these rows.", "",
  table(["Persona mode", "Agent arm", "Workflow", "Runs", "Buyer effort observed/eligible", "Buyer hours (measured + labelled estimate)",
    "Supplier effort observed/started", "Supplier hours (measured + labelled estimate)", "Full flow, elapsed",
    "Publication to signature, elapsed", "Signed runs"],
    Object.entries(kpis.agentArms).flatMap(([mode, arms]) => Object.entries(arms).flatMap(([arm, d]) =>
      Object.entries(d.workflows).map(([workflow, w]) => [mode, arm, workflow, w.units,
        `${w.buyer.observed}/${w.buyer.eligible}`, w.buyer.totalHours === null ? "unknown" : `${w.buyer.measuredHours} + ${w.buyer.estimatedHours}`,
        `${w.supplier.observed}/${w.supplier.started}`, w.supplier.totalHours === null ? "unknown" : `${w.supplier.measuredHours} + ${w.supplier.estimatedHours}`,
        elapsed(w.fullFlow.durations), elapsed(w.publicationToSignature.durations), `${w.fullFlow.eligibleSigned}/${w.units}`])))), "",
  kpis.agentArmUnclassified.length ? table(["Unclassified run", "Persona mode", "Reason"],
    kpis.agentArmUnclassified.map((u) => [u.id, u.mode, u.reason])) : "No unclassified runs.", "",
  `${programmeCosts.allocationMethod} Cost figures use declared coverage and may include estimates or parameters, not audited actuals or per-case invoices; see programme-costs.json for sources, missing costs and unallocated records.`, "",
  "## Inference by case and government agent", "",
  table(["Mode", "Case", "Agent", "Usage observed / attempted runs", "Input tokens observed", "Output tokens observed", "Estimated inference cost"],
    programmeCosts.units.flatMap((unit) => Object.entries(unit.inference.byAgent).map(([agent, metric]) =>
      [unit.mode, unit.caseReference, agent, `${metric.usageReportedRuns}/${metric.attemptedRuns}`, metric.observedInputTokens,
        metric.observedOutputTokens, money(metric.amount, programmeCosts.currency)]))), "",
  `Separate SQL recompute: ${recompute.agrees ? "agrees" : `DISAGREES (${recompute.differences.length} differences)`}. ${recompute.independence}`, "",
  "## Competition and agent runs", "",
  table(["Mode", "Workflow", "Buyer context", "Competitive runs with observed bids", "Competition unknown", "Bidders per run", "Exactly one bidder", "SME participation",
    "Agent runs", "Approved", "Rejected", "Awaiting decision", "Failed or held"],
  Object.entries(outcomes.outcomes).flatMap(([mode, workflows]) => Object.entries(workflows).flatMap(([workflow, buyers]) =>
    Object.entries(buyers).map(([buyer, v]) => [mode, workflow, buyer, v.competition.applicable, v.competition.unknownApplicability,
      Object.values(v.competition.bidderCountsByUnit), v.competition.exactlyOneFraction, v.competition.sme.participationFraction,
      v.agent.runs, v.agent.approved, v.agent.rejected, v.agent.pendingDecision, v.agent.failed + v.agent.held + v.agent.blocked])))), "",
  "Disputes: unknown (the workspace has no review-application register). Agent compute time is not human effort.", "",
  "## Guardrail checks", "",
  table(["Mode", "Rule", "Applicable", "Results", "Pass", "Breach", "Inconclusive", "Missing evidence", "Not performed", "Compliance"],
    Object.entries(outcomes.guardrails).flatMap(([mode, g]) => Object.entries(g.checks).map(([rule, c]) => [mode, rule, c.applicable, c.resultsReturned,
      c.passes, c.breaches, c.inconclusive, c.missingEvidence, c.notPerformed, c.complianceAssessment]))), "",
  "## Business case", "",
  table(["Mode", "Workflow", "Buyer context", "Buyer hours", "Buyer coverage %", "Supplier hours", "Supplier coverage %", "Comparator"],
    businessCase.classes.map((c) => [c.mode, c.workflow, c.buyerContext, c.buyerEffort.reportedActiveHours, c.buyerEffort.coveragePercent,
      c.supplierEffort.reportedActiveHours, c.supplierEffort.coveragePercent, c.comparison.comparator])), "",
  `Azure cost actuals: ${costs ? `${costs.total} ${costs.currency}, ${costs.period.from} to ${costs.period.to}` : "unknown"}. ` +
    "Cash savings, attribution, ROI, payback and NPV: unknown.", "", `Conclusion: ${businessCase.conclusion}`, "",
  "## Runs: what the campaign declared and what the image shows", "",
  table(["Run", "Mode", "Scenario", "Journey status (declared)", "Planned ending (declared)", "Observed ending (declared)", "Signed award in the image"],
    kpis.runs.map((r) => [r.id, r.mode, r.scenario, r.journeyStatus, r.plannedEnding, r.observedEnding, r.signedAwardInImage === null ? "excluded" : r.signedAwardInImage ? "yes" : "no"])), "",
  "## Excluded runs", "", kpis.excludedUnits.length ? table(["Run", "Mode", "Reason"], kpis.excludedUnits.map((u) => [u.id, u.mode, u.reason])) : "None.", "",
  "## Limitations", "", ...kpis.limitations.map((l) => `- ${l}`), ""];
writeFileSync(resolve(out, "summary.md"), lines.join("\n"));
console.log(`[campaign-report] wrote kpis.json, outcomes.json, outcomes-audit.json, business-case.json, programme-costs.json and summary.md to ${out}`);
console.log(`[campaign-report] SQL recompute ${recompute.agrees ? "agrees with" : "DISAGREES with"} the calculator`);
if (!recompute.agrees) process.exitCode = 1;
