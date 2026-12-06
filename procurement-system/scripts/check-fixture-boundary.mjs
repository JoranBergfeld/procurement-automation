import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixturePattern = /\b(?:(?:SYN[-_]|SYNTH[-_]|SYNTHETIC-)[A-Za-z0-9][A-Za-z0-9_-]*|CASE-00[0-9][A-Za-z0-9_-]*|(?:supplier|officer)-case-00[0-9][A-Za-z0-9_-]*|SIM-NEG-[0-9][A-Za-z0-9_-]*|(?:agent|officer|supplier|admin|auditor|reviewer|staff|org|case|tender)-(?:amber-pine|silver-birch|cedar|river|amber|silver)[A-Za-z0-9_-]*)\b/g;

export function fixtureReferences(sourceRoot) {
  const result = {};
  function visit(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(directory, entry.name);
      const name = relative(sourceRoot, path).split(sep).join("/");
      if (entry.isDirectory()) {
        if (name !== "campaign" && name !== "test-seeds") visit(path);
      } else if (entry.isFile() && /\.(?:ts|tsx|js|jsx|mjs|cjs|json)$/.test(entry.name)) {
        const counts = {};
        for (const match of readFileSync(path, "utf8").matchAll(fixturePattern)) counts[match[0]] = (counts[match[0]] ?? 0) + 1;
        if (Object.keys(counts).length) result[name] = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
      }
    }
  }
  visit(sourceRoot);
  return result;
}

export function compareReferences(actual, baseline) {
  const differences = [];
  for (const path of new Set([...Object.keys(actual), ...Object.keys(baseline)])) {
    for (const fixture of new Set([...Object.keys(actual[path] ?? {}), ...Object.keys(baseline[path] ?? {})])) {
      const found = actual[path]?.[fixture] ?? 0;
      const allowed = baseline[path]?.[fixture] ?? 0;
      if (found !== allowed) differences.push({ path, fixture, found, allowed });
    }
  }
  return differences;
}

export function baselineIncreases(baseline, previous) {
  return compareReferences(baseline, previous).filter(({ found, allowed }) => found > allowed);
}

function main(args) {
  const strict = args.includes("--strict");
  const update = args.includes("--update-baseline");
  const baseIndex = args.indexOf("--base-baseline");
  const basePath = baseIndex < 0 ? undefined : args[baseIndex + 1];
  const remainingArgs = baseIndex < 0 ? args : args.filter((_, index) => index !== baseIndex && index !== baseIndex + 1);
  if ((baseIndex >= 0 && (!basePath || basePath.startsWith("--"))) ||
      remainingArgs.some((arg) => !["--strict", "--update-baseline"].includes(arg)) ||
      (update && (strict || basePath))) throw new Error("Unknown or conflicting fixture-boundary options");
  const baselinePath = join(root, "fixture-boundary-baseline.json");
  const actual = fixtureReferences(join(root, "src"));
  if (update) {
    writeFileSync(baselinePath, `${JSON.stringify(actual, null, 2)}\n`);
    console.log("Updated fixture-boundary baseline; remaining exceptions are not acceptance evidence.");
    return;
  }
  const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
  const differences = compareReferences(actual, baseline);
  for (const { path, fixture, found, allowed } of differences) {
    console.error(`${path}: ${fixture}: found ${found}, baseline ${allowed}`);
  }
  const increases = basePath ? baselineIncreases(baseline, JSON.parse(readFileSync(basePath, "utf8"))) : [];
  for (const { path, fixture, found, allowed } of increases) {
    console.error(`${path}: ${fixture}: baseline increased from ${allowed} to ${found}`);
  }
  const remaining = Object.values(actual).reduce((sum, entries) => sum + Object.values(entries).reduce((a, b) => a + b, 0), 0);
  if (differences.length || increases.length || (strict && remaining)) {
    throw new Error("Fixture boundary is not satisfied. Remove new references; update the baseline only after removing existing exceptions.");
  }
  console.log(`Fixture boundary ratchet passed; ${remaining} legacy references remain in ${Object.keys(actual).length} files.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
