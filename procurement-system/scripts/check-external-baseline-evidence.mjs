// Assesses the evidence file written by `fabric-kpis.mjs apply` against the #149 report criterion.
//   node scripts/check-external-baseline-evidence.mjs <fabric-kpi-evidence.json>
// Reads a local file only; it does not contact Fabric or Azure. Passing evidence does not settle the listed owner gates.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { assessBaselineReportEvidence } from "../src/reporting/fabric-baseline.ts";

const path = process.argv[2];
if (!path) { console.error("usage: node scripts/check-external-baseline-evidence.mjs <evidence.json>"); process.exit(2); }
const result = assessBaselineReportEvidence(JSON.parse(readFileSync(resolve(path), "utf8")));
console.log(JSON.stringify(result, null, 2));
if (!result.evidencePassed) process.exitCode = 1;
