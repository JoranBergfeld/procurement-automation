// Child process entry point: validates notices with the prepared eForms SDK schema and Schematron rules.
// Usage: node sdk-worker.ts <sdkDir>. Requests arrive on stdin as JSON lines { id, noticeSubtype, xml };
// each is answered in order on stdout with one JSON line { id, run }. The process ends when stdin closes.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import SaxonJS from "saxon-js";
import { validateXML } from "xmllint-wasm";
import type { FailedAssert, SdkRun } from "./sdk.ts";

type Manifest = {
  lock_sha256: string;
  sdk: { version: string; sha256: string };
  schematron_rule_set: string;
  engine: Record<string, string>;
  notice_subtypes: Record<string, { phase: string; schema: string; stylesheet: string; stylesheet_sha256: string }>;
  schemas: Record<string, string>;
  rule_text: string;
};
type XmlFile = { fileName: string; contents: string };
type Rules = {
  manifest: Manifest; subtype: Manifest["notice_subtypes"][string]; stylesheet: unknown;
  schema: XmlFile[]; preload: XmlFile[]; ruleText: Record<string, string>;
};
type NotExecuted = Extract<SdkRun, { executed: false }>;

const sdkDir = process.argv[2];
const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const unescape = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const attribute = (tag: string, name: string) => unescape(new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1] ?? "");
const notExecuted = (reason: string): NotExecuted => ({ executed: false, reason });

// Verified rules stay loaded for the life of the process; a failed load is retried on the next request.
const loaded = new Map<string, Rules>();

function load(noticeSubtype: string): Rules | NotExecuted {
  const cached = loaded.get(noticeSubtype);
  if (cached) return cached;
  const lockBytes = readFileSync(new URL("./eforms-sdk.lock.json", import.meta.url));
  const lock = JSON.parse(lockBytes.toString("utf8")) as { sdk: { version: string; sha256: string } };
  let manifest: Manifest;
  try {
    manifest = JSON.parse(readFileSync(join(sdkDir, "manifest.json"), "utf8")) as Manifest;
  } catch {
    return notExecuted(`No prepared eForms SDK ${lock.sdk.version} artefacts are available.`);
  }
  if (manifest.lock_sha256 !== sha256(lockBytes) || manifest.sdk.version !== lock.sdk.version || manifest.sdk.sha256 !== lock.sdk.sha256) {
    return notExecuted(`The prepared eForms SDK artefacts do not match the pinned SDK ${lock.sdk.version}.`);
  }
  const subtype = manifest.notice_subtypes[noticeSubtype];
  if (!subtype) return notExecuted(`No pinned eForms SDK rules are prepared for notice subtype ${noticeSubtype}.`);
  const processor = (JSON.parse(readFileSync(join(dirname(createRequire(import.meta.url).resolve("saxon-js")), "package.json"), "utf8")) as { version: string }).version;
  if (processor !== manifest.engine["saxon-js"]) {
    return notExecuted(`The rules were compiled for SaxonJS ${manifest.engine["saxon-js"]}, not ${processor}.`);
  }
  const stylesheet = readFileSync(join(sdkDir, subtype.stylesheet));
  if (sha256(stylesheet) !== subtype.stylesheet_sha256) return notExecuted("The compiled eForms SDK rules do not match their recorded hash.");
  const schemas = Object.entries(manifest.schemas).map(([path, hash]) => ({ path, hash, contents: readFileSync(join(sdkDir, path), "utf8") }));
  if (schemas.some((schema) => sha256(schema.contents) !== schema.hash)) return notExecuted("The eForms SDK schemas do not match their recorded hashes.");
  const file = (schema: { path: string; contents: string }): XmlFile => ({ fileName: schema.path.replace(/^schemas\//, ""), contents: schema.contents });
  const rules: Rules = {
    manifest, subtype, stylesheet: JSON.parse(stylesheet.toString("utf8")),
    schema: schemas.filter((schema) => schema.path === subtype.schema).map(file),
    preload: schemas.filter((schema) => schema.path !== subtype.schema).map(file),
    ruleText: JSON.parse(readFileSync(join(sdkDir, manifest.rule_text), "utf8")) as Record<string, string>,
  };
  loaded.set(noticeSubtype, rules);
  return rules;
}

async function validate(noticeSubtype: string, xml: string): Promise<SdkRun> {
  const rules = load(noticeSubtype);
  if ("executed" in rules) return rules;
  const outcome = await validateXML({
    xml: [{ fileName: "notice.xml", contents: xml }], schema: rules.schema, preload: rules.preload,
    initialMemoryPages: 512, maxMemoryPages: 8192,
  });
  const xsd = { valid: outcome.valid, errors: outcome.errors.slice(0, 20).map((error) => error.message.slice(0, 500)) };

  const svrl = String(SaxonJS.transform({ stylesheetInternal: rules.stylesheet, sourceText: xml, destination: "serialized" }, "sync").principalResult);
  const activePatterns = svrl.match(/<svrl:active-pattern\b/g)?.length ?? 0;
  const firedRules = svrl.match(/<svrl:fired-rule\b/g)?.length ?? 0;
  if (!activePatterns || !firedRules) return notExecuted("No eForms SDK rule applied to the notice.");
  const failed: FailedAssert[] = [...svrl.matchAll(/<svrl:failed-assert\b([^>]*)>([\s\S]*?)<\/svrl:failed-assert>/g)].map(([, tag, body]) => {
    const id = attribute(tag, "id");
    const text = unescape(/<svrl:text[^>]*>([\s\S]*?)<\/svrl:text>/.exec(body)?.[1] ?? "").trim();
    return { id, role: attribute(tag, "role") || "ERROR", location: attribute(tag, "location").slice(0, 400), text: rules.ruleText[id] ?? text };
  });
  const { manifest, subtype } = rules;
  return {
    executed: true, sdk_version: manifest.sdk.version, sdk_sha256: manifest.sdk.sha256, notice_subtype: noticeSubtype,
    phase: subtype.phase, rule_set: manifest.schematron_rule_set, stylesheet_sha256: subtype.stylesheet_sha256, engine: manifest.engine,
    xsd, schematron: { active_patterns: activePatterns, fired_rules: firedRules, failed_asserts: failed },
  };
}

for await (const line of createInterface({ input: process.stdin })) {
  let result: SdkRun;
  let id: unknown = null;
  try {
    const request = JSON.parse(line) as { id: number; noticeSubtype: string; xml: string };
    id = request.id;
    result = await validate(request.noticeSubtype, request.xml);
  } catch (error) {
    result = notExecuted(`The eForms SDK engine failed: ${String(error instanceof Error ? error.message : error).split("\n")[0].slice(0, 300)}`);
  }
  process.stdout.write(`${JSON.stringify({ id, run: result })}\n`);
}
process.exit(0);
