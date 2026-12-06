// Fails when deployable code or a workflow hard-codes a live Azure resource name, ID or endpoint (issue #155).
// Live names belong in the manifests; code derives them. Node built-ins only, because the seeded-defect lane
// runs without node_modules.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MANIFESTS = [
  "procurement-system/infrastructure/resource-adoptions.json",
  "procurement-system/infrastructure/shared-resources.json",
  "procurement-system/infrastructure/sre-agent.parameters.json",
];
export const ALLOWLIST = "procurement-system/scripts/resource-literal-allowlist.json";
const SCANNED = [/^\.github\/workflows\//, /^procurement-system\/(infrastructure|scripts|src)\//];
const EXCLUDED = [/\.md$/i, /(^|\/)tests?\//, /\.test\.[cm]?[jt]s$/, /(^|\/)test_[^/]*\.py$/, /(^|\/)fixtures?\//];

const HOSTS = ["azurecr\\.io", "cognitiveservices\\.azure\\.com", "services\\.ai\\.azure\\.com", "openai\\.azure\\.com",
  "database\\.windows\\.net", "vault\\.azure\\.net", "azuresre\\.ai", "azurecontainerapps\\.io"];
export const PATTERNS = [
  { name: "subscription resource ID", regex: /\/subscriptions\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi },
  { name: "synthetic resource group", regex: /\brg-procurement-[a-z0-9-]+-synthetic\b/g },
  // A literal first label marks a concrete host; interpolated hosts start with } or ) and DNS zones with privatelink.
  { name: "Azure service host", regex: new RegExp(`(?<![\\w.}$)-])(?!privatelink\\.)[a-z0-9][a-z0-9-]*(?:\\.[a-z0-9-]+)*\\.(?:${HOSTS.join("|")})\\b`, "gi") },
];

const strings = (value) => (value && typeof value === "object" ? Object.values(value).flatMap(strings) : typeof value === "string" ? [value] : []);

// Every subscription, group, suffix and resource name recorded in a manifest is forbidden elsewhere.
export function manifestTokens(manifests) {
  const tokens = new Set();
  for (const manifest of manifests) {
    for (const scope of Object.keys({ ...manifest.environments, ...manifest.validation })) for (const part of scope.split("/")) tokens.add(part);
    for (const adoption of Object.values(manifest.environments ?? {})) for (const suffix of [adoption.suffix, adoption.secondarySqlSuffix]) if (suffix) tokens.add(suffix);
    for (const validation of Object.values(manifest.validation ?? {})) for (const name of validation.serverNames ?? []) tokens.add(name);
    const named = [manifest.foundry, ...(manifest.retirements ?? []), ...(manifest.targets ?? [])].filter(Boolean);
    for (const entry of named) {
      for (const value of [entry.resourceGroup, entry.accountName, entry.parameters?.registryName, entry.parameters?.accountName]) if (value) tokens.add(value);
    }
    for (const [key, parameter] of Object.entries(manifest.parameters ?? {})) if (/Name$|Groups$/.test(key)) for (const value of strings(parameter.value)) tokens.add(value);
  }
  return [...tokens].filter((token) => token.length >= 6);
}

export function findLiterals(content, tokens) {
  const found = [];
  for (const token of tokens) {
    const regex = new RegExp(`(?<![A-Za-z0-9])${token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9])`, "gi");
    for (const match of content.matchAll(regex)) found.push({ kind: "manifest name", text: match[0], index: match.index });
  }
  for (const { name, regex } of PATTERNS) for (const match of content.matchAll(regex)) found.push({ kind: name, text: match[0], index: match.index });
  // One location is one literal, even when several rules match it.
  const unique = new Map();
  for (const item of found.sort((a, b) => a.index - b.index || b.text.length - a.text.length)) {
    if (![...unique.values()].some((kept) => item.index >= kept.index && item.index < kept.index + kept.text.length)) unique.set(item.index, item);
  }
  return [...unique.values()].map((item) => ({ ...item, line: content.slice(0, item.index).split("\n").length }));
}

export const scanned = (path) => SCANNED.some((rule) => rule.test(path)) && !EXCLUDED.some((rule) => rule.test(path)) && !MANIFESTS.includes(path) && path !== ALLOWLIST;

// The allowlist pins an exact count per file, so a new literal fails and a removed one must shrink the entry.
export function checkLiterals({ files, read, tokens, allowlist }) {
  const allowed = new Map(allowlist.map((entry) => [entry.path, entry]));
  const problems = [];
  for (const entry of allowlist) if (!entry.reason?.trim()) problems.push(`${entry.path}: the allowlist entry needs a reason`);
  for (const path of files.filter(scanned)) {
    const literals = findLiterals(read(path), tokens);
    const limit = allowed.get(path)?.count ?? 0;
    allowed.delete(path);
    if (literals.length > limit) {
      problems.push(...literals.map((literal) => `${path}:${literal.line}: hard-coded ${literal.kind} "${literal.text}"`));
      if (limit) problems.push(`${path}: ${literals.length} literals, allowlisted ${limit}`);
    } else if (literals.length < limit) {
      problems.push(`${path}: ${literals.length} literals but allowlisted ${limit}; lower the allowlist count`);
    }
  }
  for (const path of allowed.keys()) problems.push(`${path}: allowlisted but not scanned; remove the entry`);
  return problems;
}

export function checkRepository(root) {
  const files = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split(/\r?\n/).filter(Boolean);
  const read = (path) => readFileSync(resolve(root, path), "utf8");
  const tokens = manifestTokens(MANIFESTS.map((path) => JSON.parse(read(path))));
  return checkLiterals({ files, read, tokens, allowlist: JSON.parse(read(ALLOWLIST)) });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const problems = checkRepository(root);
  for (const problem of problems) console.error(problem);
  if (problems.length) {
    console.error(`Move live names into ${MANIFESTS.join(", ")} or justify them in ${ALLOWLIST}.`);
    process.exit(1);
  }
  console.log("No hard-coded live resource names outside the manifests and the allowlist.");
}
