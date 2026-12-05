// Child process entry point: validates one notice with the prepared eForms SDK schema and Schematron rules.
// Input (stdin, JSON): { sdkDir, noticeSubtype, xml }. Output (stdout, JSON): SdkRun.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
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

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const unescape = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const attribute = (tag: string, name: string) => unescape(new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1] ?? "");

async function validate(sdkDir: string, noticeSubtype: string, xml: string): Promise<SdkRun> {
  const lockBytes = readFileSync(new URL("./eforms-sdk.lock.json", import.meta.url));
  const lock = JSON.parse(lockBytes.toString("utf8")) as { sdk: { version: string; sha256: string } };
  let manifest: Manifest;
  try {
    manifest = JSON.parse(readFileSync(join(sdkDir, "manifest.json"), "utf8")) as Manifest;
  } catch {
    return { executed: false, reason: `No prepared eForms SDK ${lock.sdk.version} artefacts are available.` };
  }
  if (manifest.lock_sha256 !== sha256(lockBytes) || manifest.sdk.version !== lock.sdk.version || manifest.sdk.sha256 !== lock.sdk.sha256) {
    return { executed: false, reason: `The prepared eForms SDK artefacts do not match the pinned SDK ${lock.sdk.version}.` };
  }
  const rules = manifest.notice_subtypes[noticeSubtype];
  if (!rules) return { executed: false, reason: `No pinned eForms SDK rules are prepared for notice subtype ${noticeSubtype}.` };
  const processor = (JSON.parse(readFileSync(join(dirname(createRequire(import.meta.url).resolve("saxon-js")), "package.json"), "utf8")) as { version: string }).version;
  if (processor !== manifest.engine["saxon-js"]) {
    return { executed: false, reason: `The rules were compiled for SaxonJS ${manifest.engine["saxon-js"]}, not ${processor}.` };
  }
  const stylesheet = readFileSync(join(sdkDir, rules.stylesheet));
  if (sha256(stylesheet) !== rules.stylesheet_sha256) {
    return { executed: false, reason: "The compiled eForms SDK rules do not match their recorded hash." };
  }
  const schemas = Object.entries(manifest.schemas).map(([path, hash]) => ({ path, hash, contents: readFileSync(join(sdkDir, path), "utf8") }));
  if (schemas.some((schema) => sha256(schema.contents) !== schema.hash)) {
    return { executed: false, reason: "The eForms SDK schemas do not match their recorded hashes." };
  }

  const file = (schema: { path: string; contents: string }) => ({ fileName: schema.path.replace(/^schemas\//, ""), contents: schema.contents });
  const outcome = await validateXML({
    xml: [{ fileName: "notice.xml", contents: xml }],
    schema: schemas.filter((schema) => schema.path === rules.schema).map(file),
    preload: schemas.filter((schema) => schema.path !== rules.schema).map(file),
    initialMemoryPages: 512, maxMemoryPages: 8192,
  });
  const xsd = { valid: outcome.valid, errors: outcome.errors.slice(0, 20).map((error) => error.message.slice(0, 500)) };

  const svrl = String(SaxonJS.transform({
    stylesheetInternal: JSON.parse(stylesheet.toString("utf8")), sourceText: xml, destination: "serialized",
  }, "sync").principalResult);
  const activePatterns = svrl.match(/<svrl:active-pattern\b/g)?.length ?? 0;
  const firedRules = svrl.match(/<svrl:fired-rule\b/g)?.length ?? 0;
  if (!activePatterns || !firedRules) return { executed: false, reason: "No eForms SDK rule applied to the notice." };
  const ruleText = JSON.parse(readFileSync(join(sdkDir, manifest.rule_text), "utf8")) as Record<string, string>;
  const failed: FailedAssert[] = [...svrl.matchAll(/<svrl:failed-assert\b([^>]*)>([\s\S]*?)<\/svrl:failed-assert>/g)].map(([, tag, body]) => {
    const id = attribute(tag, "id");
    const text = unescape(/<svrl:text[^>]*>([\s\S]*?)<\/svrl:text>/.exec(body)?.[1] ?? "").trim();
    return { id, role: attribute(tag, "role") || "ERROR", location: attribute(tag, "location").slice(0, 400), text: ruleText[id] ?? text };
  });
  return {
    executed: true, sdk_version: manifest.sdk.version, sdk_sha256: manifest.sdk.sha256, notice_subtype: noticeSubtype,
    phase: rules.phase, rule_set: manifest.schematron_rule_set, stylesheet_sha256: rules.stylesheet_sha256, engine: manifest.engine,
    xsd, schematron: { active_patterns: activePatterns, fired_rules: firedRules, failed_asserts: failed },
  };
}

const chunks: Buffer[] = [];
for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
let result: SdkRun;
try {
  const { sdkDir, noticeSubtype, xml } = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { sdkDir: string; noticeSubtype: string; xml: string };
  result = await validate(sdkDir, noticeSubtype, xml);
} catch (error) {
  result = { executed: false, reason: `The eForms SDK engine failed: ${String(error instanceof Error ? error.message : error).split("\n")[0].slice(0, 300)}` };
}
process.stdout.write(JSON.stringify(result), () => process.exit(0));
