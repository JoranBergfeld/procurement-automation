import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const plan = JSON.parse(await readFile(resolve(root, "infrastructure", "network-address-plan.json"), "utf8"));

function parse(cidr) {
  const [address, bits] = cidr.split("/");
  const octets = address.split(".").map(Number);
  assert.equal(octets.length, 4, `${cidr} is an IPv4 CIDR`);
  const start = octets.reduce((value, octet) => value * 256 + octet, 0);
  const size = 2 ** (32 - Number(bits));
  assert.equal(start % size, 0, `${cidr} starts on its own boundary`);
  return { cidr, start, end: start + size - 1 };
}

// Mirrors Bicep's cidrSubnet(network, newBits, index).
function cidrSubnet(network, newBits, index) {
  const { start } = parse(network);
  const first = start + index * 2 ** (32 - newBits);
  return `${[24, 16, 8, 0].map((shift) => Math.floor(first / 2 ** shift) % 256).join(".")}/${newBits}`;
}

const environments = Object.entries(plan.environments);
const reserved = Object.values(plan.reserved).flat();

test("every deployable environment has one /16 per region", () => {
  assert.deepEqual(environments.map(([name]) => name).sort(), ["prod-sim", "qualification", "test"]);
  for (const [name, spaces] of environments) {
    assert.equal(spaces.length, 2, `${name} has a primary and a standby address space`);
    for (const space of spaces) assert.match(space, /^10\.\d+\.0\.0\/16$/, `${name} uses a private /16`);
  }
});

test("no two address spaces overlap, across environments, regions and reserved ranges", () => {
  const ranges = [...environments.flatMap(([, spaces]) => spaces), ...reserved].map(parse);
  for (let i = 0; i < ranges.length; i++) {
    for (let j = i + 1; j < ranges.length; j++) {
      assert.ok(ranges[i].end < ranges[j].start || ranges[j].end < ranges[i].start,
        `${ranges[i].cidr} overlaps ${ranges[j].cidr}`);
    }
  }
});

test("no address space overlaps ranges Azure Container Apps reserves", () => {
  const containerApps = ["169.254.0.0/16", "172.30.0.0/16", "172.31.0.0/16", "192.0.2.0/24", "100.100.0.0/16"].map(parse);
  for (const range of environments.flatMap(([, spaces]) => spaces).map(parse)) {
    for (const blocked of containerApps) {
      assert.ok(range.end < blocked.start || blocked.end < range.start, `${range.cidr} overlaps ${blocked.cidr}`);
    }
  }
});

test("test keeps its existing ranges, so its deployed network is unchanged", () => {
  assert.deepEqual(plan.environments.test, ["10.40.0.0/16", "10.41.0.0/16"]);
  assert.equal(cidrSubnet("10.40.0.0/16", 23, 0), "10.40.0.0/23");
  assert.equal(cidrSubnet("10.40.0.0/16", 27, 16), "10.40.2.0/27");
});

test("the environment module derives its subnets from the plan", async () => {
  const module = await readFile(resolve(root, "infrastructure", "modules", "environment.bicep"), "utf8");
  assert.match(module, /loadJsonContent\('\.\.\/network-address-plan\.json'\)\.environments\[environmentName\]/);
  assert.match(module, /addressPrefixes: \[addressSpaces\[i\]\]/);
  assert.match(module, /cidrSubnet\(addressSpaces\[i\], 23, 0\)/);
  assert.match(module, /cidrSubnet\(addressSpaces\[i\], 27, 16\)/);
  assert.doesNotMatch(module, /10\.\$\{/, "no address is computed from a literal octet");
});

test("the reserved validation ranges match the validation template", async () => {
  const validation = await readFile(resolve(root, "infrastructure", "datastore-validation.bicep"), "utf8");
  assert.match(validation, /'10\.\$\{80 \+ i\}\.0\.0\/16'/);
  assert.deepEqual(plan.reserved["datastore-validation"], ["10.80.0.0/16", "10.81.0.0/16"]);
});
