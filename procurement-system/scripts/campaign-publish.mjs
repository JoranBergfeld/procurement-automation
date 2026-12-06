#!/usr/bin/env node
// Combines the per-profile oracle outputs of one campaign workflow run into a single content-free result.
// Profiles are listed separately and never merged into one verdict. A profile that did not run or produced no
// result is reported as such; it is never counted as a pass.
import { existsSync, readdirSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  profiles: { type: "string" }, attempt: { type: "string" }, output: { type: "string" }, environment: { type: "string" },
  requested: { type: "string" }, commit: { type: "string" }, "ci-local-job": { type: "string" }, "deployed-job": { type: "string" },
} });
for (const name of ["profiles", "output", "environment", "requested", "commit"]) {
  if (!values[name]) throw new Error(`--${name} is required`);
}

const read = async (path) => existsSync(path) ? JSON.parse(await readFile(path, "utf8")) : null;
await mkdir(values.output, { recursive: true });
const profiles = {};
const visible = [];
for (const profile of ["ci-local", "deployed"]) {
  const requested = values.requested === "both" || values.requested === profile;
  const directory = join(values.profiles, `campaign-oracle-${profile}-${values.attempt ?? "1"}`);
  const oracle = await read(join(directory, "campaign-oracle-result.json"));
  // The oracle-side entry point is authoritative when the commit has one; the product-side step is the fallback.
  const oracleSide = join(directory, "oracle-campaign");
  const authoritative = [];
  for (const campaign of existsSync(oracleSide) ? readdirSync(oracleSide) : []) {
    for (const entry of (await read(join(oracleSide, campaign, "visible-results.json"))) ?? []) authoritative.push({ ...entry, campaign_id: entry.campaign_id ?? campaign });
  }
  const judgedBy = authoritative.length ? "oracle.campaign" : "campaign_oracle";
  const entries = authoritative.length ? authoritative : (await read(join(directory, "visible-results.json"))) ?? [];
  const job = values[`${profile}-job`] ?? "unknown";
  // Run and stage statuses, reasons and operation names of the profile, published next to the result.
  const outcomes = requested && existsSync(join(directory, "stage-outcomes.json")) ? `stage-outcomes-${profile}.json` : null;
  if (outcomes) await copyFile(join(directory, "stage-outcomes.json"), join(values.output, outcomes));
  profiles[profile] = !requested ? { status: "not-requested" } : {
    // Evidence that only the oracle-side entry point reads, such as the browser journeys, still makes the profile judged.
    status: !oracle && !authoritative.length ? "no-result" : oracle?.evidence_found || authoritative.length ? "judged" : "no-evidence",
    workflow_job: job, visible_results_judged_by: judgedBy, stage_outcomes: outcomes,
    ...(profile === "deployed" ? { run: await read(join(directory, "deployed-run.json")) } : {}),
    oracle,
  };
  for (const entry of entries) visible.push({ ...entry, campaign_profile: profile, judged_by: judgedBy });
}

const result = {
  synthetic_only: true, content_free: true, commit: values.commit, environment: values.environment,
  requested_profiles: values.requested,
  not_a_qualification: "Advisory. A finished job or a green workflow is not a pass; each profile's results are listed separately.",
  profiles,
};
await writeFile(join(values.output, "campaign-result.json"), JSON.stringify(result, null, 2));
// The held-out workflow reads this list: scenario_id, contract_sha256 and status per oracle result.
await writeFile(join(values.output, "visible-results.json"), JSON.stringify(visible, null, 2));
console.log(JSON.stringify({ environment: values.environment, profiles: Object.fromEntries(Object.entries(profiles).map(([name, value]) =>
  [name, { status: value.status, status_counts: value.oracle?.status_counts ?? null }])) }));
