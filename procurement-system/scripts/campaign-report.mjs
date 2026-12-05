// Turns a tender campaign export into the KPI, outcomes and business-case reports.
//   node scripts/campaign-report.mjs --manifest=<campaign-manifest.json> [--costs=<azure-cost-actuals.json>] [--as-of=<instant>] [--out=<dir>]
// Exits non-zero when the separate SQL recompute disagrees with the KPI calculator.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { campaignBusinessCase, campaignKpis, campaignOutcomes, loadCampaign } from "../src/reporting/campaign.ts";
import { compareWithRecompute, recomputeCampaignKpis } from "../src/reporting/campaign-recompute.ts";

const option = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const manifestPath = option("manifest");
if (!manifestPath) { console.error("usage: node scripts/campaign-report.mjs --manifest=<file> [--costs=<file>] [--as-of=<instant>] [--out=<dir>]"); process.exit(2); }
const campaign = loadCampaign(resolve(manifestPath));
const asOf = option("as-of") ?? campaign.manifest.exportedAt;
const costs = option("costs") ? JSON.parse(readFileSync(resolve(option("costs")), "utf8")) : null;
const out = resolve(option("out") ?? "campaign-report");
mkdirSync(out, { recursive: true });

const kpis = campaignKpis(campaign, asOf);
const recompute = compareWithRecompute(kpis.datasets, recomputeCampaignKpis(resolve(manifestPath), asOf));
const { provenance, ...outcomes } = campaignOutcomes(campaign, asOf);
const businessCase = campaignBusinessCase(campaign, costs, asOf);
const write = (name, value) => writeFileSync(resolve(out, name), JSON.stringify(value, null, 2) + "\n");
write("kpis.json", { ...kpis, independentRecompute: recompute });
write("outcomes.json", outcomes);
write("outcomes-audit.json", { ...outcomes, provenance });
write("business-case.json", businessCase);

const cell = (value) => value === null || value === undefined ? "n/a" : Array.isArray(value) ? value.join("; ") || "none" : String(value);
const table = (head, rows) => [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");
const lines = [`# Campaign ${campaign.manifest.campaign}: KPI, outcomes and business-case summary`, "",
  `Synthetic tender runs only. As of ${asOf}. ${campaign.units.length} declared runs, ${campaign.units.filter((u) => !u.excluded).length} measured.`,
  "Scripted and model-driven runs of one tender are separate rows and must not be added together.", "",
  "## KPIs by mode and workflow", "",
  table(["Mode", "Workflow", "Runs", "Buyer effort observed/eligible", "Buyer hours (measured + labelled estimate)", "Started responses", "Supplier effort observed",
    "Full flow hours", "Publication to signature hours", "Not applicable"],
  Object.entries(kpis.datasets).flatMap(([mode, d]) => Object.entries(d.workflows).map(([workflow, w]) => [mode, workflow, w.units,
    `${w.buyer.observed}/${w.buyer.eligible}`, w.buyer.totalHours === null ? "unknown" : `${w.buyer.measuredHours} + ${w.buyer.estimatedHours}`,
    w.supplier.started, `${w.supplier.observed}/${w.supplier.started}`, w.fullFlow.durations, w.publicationToSignature.durations,
    w.publicationToSignature.notApplicable]))), "",
  `Separate SQL recompute: ${recompute.agrees ? "agrees" : `DISAGREES (${recompute.differences.length} differences)`}. ${recompute.independence}`, "",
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
  "## Excluded runs", "", kpis.excludedUnits.length ? table(["Run", "Mode", "Reason"], kpis.excludedUnits.map((u) => [u.id, u.mode, u.reason])) : "None.", "",
  "## Limitations", "", ...kpis.limitations.map((l) => `- ${l}`), ""];
writeFileSync(resolve(out, "summary.md"), lines.join("\n"));
console.log(`[campaign-report] wrote kpis.json, outcomes.json, outcomes-audit.json, business-case.json and summary.md to ${out}`);
console.log(`[campaign-report] SQL recompute ${recompute.agrees ? "agrees with" : "DISAGREES with"} the calculator`);
if (!recompute.agrees) process.exitCode = 1;
