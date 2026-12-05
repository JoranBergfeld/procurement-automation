#!/usr/bin/env node
// Prepares the pinned eForms SDK artefacts that the local notice validator executes.
//
// Downloads the SDK and SchXslt from Maven Central, verifies their SHA-256 against
// src/eforms/eforms-sdk.lock.json, and compiles the SDK's own static Schematron rules for each
// pinned notice subtype into a SaxonJS stylesheet export. Nothing is fetched at validation time.
//
//   node scripts/prepare-eforms-sdk.mjs [--with-examples] [--force]
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const lockPath = resolve(root, "src/eforms/eforms-sdk.lock.json");
const lockBytes = readFileSync(lockPath);
const lock = JSON.parse(lockBytes.toString("utf8"));
const target = resolve(process.env.EFORMS_SDK_DIR ?? join(root, ".eforms-sdk"));
const cache = join(target, ".cache");
const withExamples = process.argv.includes("--with-examples");
const force = process.argv.includes("--force");
const preparedBy = "prepare-eforms-sdk@1";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const log = (message) => process.stderr.write(`[eforms-sdk] ${message}\n`);

function write(path, bytes) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

// Minimal ZIP reader (stored and deflated entries), enough for Maven Central jars.
function readZip(buffer) {
  let end = buffer.length - 22;
  while (end >= 0 && buffer.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error("Not a ZIP archive");
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  const entries = new Map();
  for (let index = 0; index < count; index++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error("Corrupt ZIP central directory");
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const local = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    entries.set(name, () => {
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      const data = buffer.subarray(start, start + compressedSize);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return inflateRawSync(data);
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function pinned(name, { url, sha256: expected }) {
  const path = join(cache, `${name}-${expected.slice(0, 16)}.jar`);
  if (!existsSync(path) || sha256(readFileSync(path)) !== expected) {
    log(`downloading ${url}`);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Download failed (${response.status}) for ${url}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const actual = sha256(bytes);
    if (actual !== expected) throw new Error(`SHA-256 mismatch for ${url}: expected ${expected}, got ${actual}`);
    write(path, bytes);
  }
  return readZip(readFileSync(path));
}

function xslt3(args, heapMb) {
  execFileSync(process.execPath, [`--max-old-space-size=${heapMb}`, require.resolve("xslt3"), ...args], {
    cwd: cache, stdio: ["ignore", "inherit", "inherit"],
  });
}

function current() {
  try {
    const manifest = JSON.parse(readFileSync(join(target, "manifest.json"), "utf8"));
    if (manifest.prepared_by !== preparedBy || manifest.lock_sha256 !== sha256(lockBytes)) return null;
    const files = [...Object.keys(manifest.schemas), manifest.rule_text, ...Object.values(manifest.notice_subtypes).map((s) => s.stylesheet)];
    if (withExamples) files.push(...Object.values(lock.notice_subtypes).flatMap((s) => s.examples.flatMap((e) => [`examples/notices/${e}.xml`, `examples/reports/${e}.svrl`])));
    if (!files.every((file) => existsSync(join(target, file)))) return null;
    return Object.values(manifest.notice_subtypes).every((s) => sha256(readFileSync(join(target, s.stylesheet))) === s.stylesheet_sha256) ? manifest : null;
  } catch {
    return null;
  }
}

if (!force && current()) {
  log(`eForms SDK ${lock.sdk.version} artefacts are already prepared in ${target}`);
  process.exit(0);
}

const started = Date.now();
mkdirSync(cache, { recursive: true });
const sdk = await pinned("eforms-sdk", lock.sdk);
const schxslt = await pinned("schxslt", lock.schxslt);
const sdkFile = (path) => {
  const read = sdk.get(`eforms-sdk/${path}`);
  if (!read) throw new Error(`The pinned SDK does not contain ${path}`);
  return read();
};
if (sdkFile("VERSION").toString("utf8").trim() !== lock.sdk.version) throw new Error("The SDK archive does not carry the pinned version");

// Work area: the SDK's static Schematron and the SchXslt transpiler, unmodified.
const work = join(cache, "work");
rmSync(work, { recursive: true, force: true });
for (const [name, read] of sdk) {
  if (name.startsWith("eforms-sdk/schematrons/static/") && !name.endsWith("/")) write(join(work, name), read());
}
for (const [name, read] of schxslt) {
  if (name.startsWith("xslt/2.0/") && !name.endsWith("/")) write(join(work, "schxslt", name), read());
}

const schemas = {};
for (const [name, read] of sdk) {
  if (!name.startsWith("eforms-sdk/schemas/") || !name.endsWith(".xsd")) continue;
  const relative = name.slice("eforms-sdk/".length);
  const bytes = read();
  write(join(target, relative), bytes);
  schemas[relative] = sha256(bytes);
}
write(join(target, "SDK-LICENSE"), sdkFile("LICENSE"));

const ruleIds = new Set();
const subtypes = {};
for (const [subtype, { phase, schema }] of Object.entries(lock.notice_subtypes)) {
  if (!schemas[`schemas/${schema}`]) throw new Error(`The pinned SDK does not contain schema ${schema}`);
  log(`transpiling the SDK static Schematron phase ${phase} with SchXslt ${lock.schxslt.version}`);
  xslt3(["-xsl:work/schxslt/xslt/2.0/pipeline-for-svrl.xsl", "-s:work/eforms-sdk/schematrons/static/complete-validation.sch",
    `-o:work/${phase}.xsl`, `phase=${phase}`], 4096);
  const stylesheet = `schematron/${phase}.sef.json`;
  log(`compiling ${phase} for SaxonJS (this takes a few minutes)`);
  xslt3([`-xsl:work/${phase}.xsl`, `-export:work/${phase}.sef.json`, "-nogo"], 6144);
  write(join(target, stylesheet), readFileSync(join(work, `${phase}.sef.json`)));
  for (const match of readFileSync(join(work, `${phase}.xsl`), "utf8").matchAll(/rule\|text\|([A-Za-z0-9-]+)/g)) ruleIds.add(match[1]);
  subtypes[subtype] = { phase, schema: `schemas/${schema}`, stylesheet, stylesheet_sha256: sha256(readFileSync(join(target, stylesheet))) };
}

// English rule texts for the prepared rules, taken from the SDK's own translations.
const unescape = (text) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const ruleText = {};
for (const match of sdkFile("translations/rule_en.xml").toString("utf8").matchAll(/<entry key="rule\|text\|([^"]+)">([\s\S]*?)<\/entry>/g)) {
  if (ruleIds.has(match[1])) ruleText[match[1]] = unescape(match[2]);
}
write(join(target, "rule-text-en.json"), JSON.stringify(ruleText));

if (withExamples) {
  for (const { examples } of Object.values(lock.notice_subtypes)) {
    for (const example of examples) {
      write(join(target, "examples/notices", `${example}.xml`), sdkFile(`examples/notices/${example}.xml`));
      write(join(target, "examples/reports", `${example}.svrl`), sdkFile(`examples/reports/${example}.svrl`));
    }
  }
}

rmSync(work, { recursive: true, force: true });
write(join(target, "manifest.json"), JSON.stringify({
  prepared_by: preparedBy,
  lock_sha256: sha256(lockBytes),
  sdk: lock.sdk,
  schxslt: lock.schxslt,
  schematron_rule_set: "schematrons/static/complete-validation.sch",
  engine: Object.fromEntries(["saxon-js", "xslt3", "xmllint-wasm"].map((name) =>
    [name, JSON.parse(readFileSync(join(root, "node_modules", name, "package.json"), "utf8")).version])),
  notice_subtypes: subtypes,
  schemas,
  rule_text: "rule-text-en.json",
}, null, 2));
log(`prepared eForms SDK ${lock.sdk.version} in ${Math.round((Date.now() - started) / 1000)}s`);
