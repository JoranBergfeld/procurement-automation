import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixturePattern = /\b(?:(?:SYN[-_]|SYNTH[-_]|SYNTHETIC-)[A-Za-z0-9][A-Za-z0-9_-]*|CASE-00[0-9][A-Za-z0-9_-]*|(?:supplier|officer)-case-00[0-9][A-Za-z0-9_-]*|SIM-NEG-[0-9][A-Za-z0-9_-]*|(?:AWARD|REVIEW|NEG|KPI|OUTCOME|VALUE|GEO|geo)-00[12]|(?:agent|officer|supplier|admin|auditor|reviewer|staff|org|case|tender)-(?:amber-pine|silver-birch|cedar|river|amber|silver)[A-Za-z0-9_-]*|(?:reviewer|auditor)-trans-[A-Za-z0-9_-]+|(?:gateway-(?:log|route)-auditor|offer-exercise-controller|auditor-geo-001|Amber Pine|Silver Birch)|(?:platform-admin|ops-(?:admin|reviewer|auditor|trace-reader|kpi-reader))-00[0-9][A-Za-z0-9_-]*|(?:KPI00[12]|VALUE-00[12]|TRANS00[12])-[A-Za-z0-9][A-Za-z0-9_-]*|(?:OPEN|CALL|PROC)-SYN-[A-Za-z0-9_-]+|case-[act](?![A-Za-z0-9_-]))\b/g;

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

export function assertFixtureBoundary(sourceRoot) {
  const actual = fixtureReferences(sourceRoot);
  const violations = Object.entries(actual).flatMap(([path, entries]) =>
    Object.entries(entries).map(([fixture, count]) => `${path}: ${fixture} (${count})`));
  if (violations.length) throw new Error(`Fixture identifiers found in product sources:\n${violations.join("\n")}`);
}

function main(args) {
  if (args.some((arg) => arg !== "--strict")) throw new Error("Unknown fixture-boundary option");
  assertFixtureBoundary(join(root, "src"));
  console.log("Fixture boundary passed: no recognized fixture identifiers in product sources.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
