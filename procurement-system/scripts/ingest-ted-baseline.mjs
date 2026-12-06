import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ingestTedBaseline } from "../src/reporting/ted-baseline.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = Object.fromEntries(process.argv.slice(2).map((arg) => {
  const match = /^--(output|through)=(.+)$/.exec(arg);
  if (!match) throw new Error(`Unknown argument: ${arg}`);
  return [match[1], match[2]];
}));
if (!args.output) throw new Error("Provide --output=<path outside the repository>");
const output = resolve(args.output);
const fromRoot = relative(root, output);
if (!fromRoot || (!fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot)))
  throw new Error("The baseline snapshot must be written outside the repository");
if (existsSync(output)) throw new Error("The baseline snapshot already exists; choose a new output path");

const snapshot = await ingestTedBaseline({ through: args.through });
await writeFile(output, `${JSON.stringify(snapshot, null, 2)}\n`, { flag: "wx" });
console.log(JSON.stringify({ asOf: snapshot.asOf, source: snapshot.source.id, ...snapshot.diagnostics }));
