import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ingestTedBaseline } from "../../src/reporting/ted-baseline.ts";
import { compareExternalBaseline } from "../../src/reporting/external-baseline.ts";

const asOf = "2026-12-06T12:00:00Z";
const procedure = "a18f1591-6ba8-4ec1-ae8a-7f57c33e4381";
const call = (overrides = {}) => ({
  "publication-number": "1-2026", "publication-date": "2026-11-20+01:00", "procedure-identifier": procedure,
  "procedure-type": "open", "estimated-value-proc": "80000", "estimated-value-cur-proc": "EUR",
  "contract-nature-main-proc": "services", "buyer-legal-type": ["regional-authority"], ...overrides,
});
const award = (overrides = {}) => ({
  "publication-number": "2-2026", "publication-date": "2026-12-01+01:00", "procedure-identifier": procedure, ...overrides,
});
const namespaces = `xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
  xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"
  xmlns:efac="http://data.europa.eu/p27/eforms-ubl-extension-aggregate-components/1"
  xmlns:efbc="http://data.europa.eu/p27/eforms-ubl-extension-basic-components/1"`;
const lot = (id) => `<cac:ProcurementProjectLot><cbc:ID>${id}</cbc:ID></cac:ProcurementProjectLot>`;
const statistics = (code, value) =>
  `<efac:ReceivedSubmissionsStatistics><efbc:StatisticsCode>${code}</efbc:StatisticsCode><efbc:StatisticsNumeric>${value}</efbc:StatisticsNumeric></efac:ReceivedSubmissionsStatistics>`;
const callXml = (lots = lot("LOT-1"), folder = "synthetic-procedure") =>
  `<ContractNotice xmlns="urn:oasis:names:specification:ubl:schema:xsd:ContractNotice-2" ${namespaces}><cbc:ContractFolderID>${folder}</cbc:ContractFolderID>${lots}</ContractNotice>`;
const awardXml = (stats = statistics("tenders", 3) + statistics("t-sme", 1), folder = "synthetic-procedure") =>
  `<ContractAwardNotice xmlns="urn:oasis:names:specification:ubl:schema:xsd:ContractAwardNotice-2" ${namespaces}><cbc:ContractFolderID>${folder}</cbc:ContractFolderID><efac:NoticeResult><efac:LotResult><efac:TenderLot><cbc:ID>LOT-1</cbc:ID></efac:TenderLot>${stats}</efac:LotResult></efac:NoticeResult></ContractAwardNotice>`;
const clock = () => new Date(asOf);
const noPace = async () => {};

function fakeTed({ calls = [call()], awards = [award()], callDocument = callXml(), awardDocument = awardXml(), searchPage } = {}) {
  const requests = [];
  const fetcher = async (url, init = {}) => {
    requests.push({ url: String(url), init });
    if (init.method === "POST") {
      const body = JSON.parse(init.body);
      const source = body.query.includes("notice-type=cn-standard") ? calls : awards;
      const offset = body.iterationNextToken ? Number(body.iterationNextToken.slice(1)) : 0;
      const data = searchPage?.(body, source, offset) ?? {
        notices: source.slice(offset, offset + body.limit), totalNoticeCount: source.length, timedOut: false,
        iterationNextToken: `p${offset + body.limit}`,
      };
      return Response.json(data);
    }
    return new Response(String(url).includes("/1-2026/") ? callDocument : awardDocument);
  };
  return { fetcher, requests };
}

test("TED iteration produces sourced candidate records and only linked single-lot statistics", async () => {
  const api = fakeTed();
  const snapshot = await ingestTedBaseline({ fetcher: api.fetcher, clock, pace: noPace, pageSize: 1 });
  assert.equal(snapshot.asOf, clock().toISOString());
  assert.equal(snapshot.records.length, 1);
  assert.equal(snapshot.records[0].agentUse, "unknown");
  assert.equal(snapshot.records[0].reference, "https://ted.europa.eu/en/notice/1-2026/html");
  assert.equal(snapshot.records[0].dimensions.valueBand, "EUR:50000-100000");
  assert.deepEqual([snapshot.records[0].metrics.bids.value, snapshot.records[0].metrics["sme-bids"].value,
    snapshot.records[0].metrics["sme-participation"].value], [3, 1, 1]);
  assert.equal(snapshot.records[0].metrics["publication-to-signature-hours"], undefined);
  assert.equal(snapshot.records[0].metrics["review-applications"], undefined);
  assert.equal(snapshot.diagnostics.singleLotResults, 1);
  assert.match(snapshot.source.licenceUrl, /legal-notice/);
  assert.match(snapshot.source.query, /cn-standard.*can-standard/);
  assert.match(snapshot.source.publicationDateBasis, /original publication and start are unverified/);
  assert.ok(api.requests.filter((request) => request.init.method === "POST").every((request) =>
    JSON.parse(request.init.body).paginationMode === "ITERATION" && !("page" in JSON.parse(request.init.body)) &&
    !JSON.parse(request.init.body).query.includes("SORT BY")));

  const system = { id: "system-case", dataset: "synthetic", publicationDate: "2026-11-21",
    dimensions: snapshot.records[0].dimensions, agentAssisted: true,
    metrics: { bids: { value: 2, eligible: 1, observed: 1, definition: "distinct-submitted-bidders" } } };
  const comparison = compareExternalBaseline(snapshot, [system]).find((row) => row.metric === "bids");
  assert.deepEqual([comparison.system_value, comparison.baseline_value, comparison.candidate_value, comparison.candidate_observed], [2, null, 3, 1]);
  assert.equal(comparison.no_agent_unknown, 1);
  assert.equal(comparison.verified_comparators, 0);
  assert.match(comparison.candidate_definition_status, /different/);
});

test("ambiguous multi-lot links and unpaired or repeated statistics remain unknown", async () => {
  const multiLot = fakeTed({ callDocument: callXml(lot("LOT-1") + lot("LOT-2")) });
  const multi = await ingestTedBaseline({ fetcher: multiLot.fetcher, clock, pace: noPace });
  assert.equal(multi.records[0].metrics.bids, undefined);
  assert.equal(multi.diagnostics.withheldAmbiguousLinks, 1);

  const duplicates = fakeTed({ awardDocument: awardXml(statistics("tenders", 4) + statistics("tenders", 5) + statistics("t-sme", 0)) });
  const partial = await ingestTedBaseline({ fetcher: duplicates.fetcher, clock, pace: noPace });
  assert.equal(partial.records[0].metrics.bids, undefined);
  assert.equal(partial.records[0].metrics["sme-bids"].value, 0);
  assert.equal(partial.records[0].metrics["sme-participation"].value, 0);

  const wrongNamespace = fakeTed({ awardDocument: awardXml("<ReceivedSubmissionsStatistics><StatisticsCode>tenders</StatisticsCode><StatisticsNumeric>4</StatisticsNumeric></ReceivedSubmissionsStatistics>") });
  const unrecognised = await ingestTedBaseline({ fetcher: wrongNamespace.fetcher, clock, pace: noPace });
  assert.equal(unrecognised.records[0].metrics.bids, undefined);

  const inconsistent = fakeTed({ awardDocument: awardXml(statistics("tenders", 1) + statistics("t-sme", 2)) });
  const withheld = await ingestTedBaseline({ fetcher: inconsistent.fetcher, clock, pace: noPace });
  assert.equal(withheld.records[0].metrics.bids, undefined);
  assert.equal(withheld.records[0].metrics["sme-bids"], undefined);
  assert.equal(withheld.diagnostics.withheldInconsistentStatistics, 1);

  const conflicting = fakeTed({ calls: [call(), call({ "publication-number": "3-2026", "buyer-legal-type": ["different"] })] });
  const changed = await ingestTedBaseline({ fetcher: conflicting.fetcher, clock, pace: noPace });
  assert.equal(changed.records.length, 1);
  assert.equal(changed.records[0].dimensions.buyerType, null);
  assert.equal(changed.records[0].metrics.bids, undefined);
  assert.equal(changed.diagnostics.withheldAmbiguousLinks, 1);

  const earlierAward = fakeTed({ awards: [award({ "publication-date": "2026-11-19+01:00" })] });
  const outOfOrder = await ingestTedBaseline({ fetcher: earlierAward.fetcher, clock, pace: noPace });
  assert.equal(outOfOrder.records[0].metrics.bids, undefined);
  assert.equal(outOfOrder.diagnostics.withheldAmbiguousLinks, 1);
});

test("incomplete iteration, API errors and prohibited XML fail rather than creating a partial baseline", async () => {
  const incomplete = fakeTed({ searchPage: (_body, source, offset) => ({
    notices: offset ? [] : source.slice(0, 1), totalNoticeCount: source.length + 1, timedOut: false, iterationNextToken: "p1",
  }) });
  await assert.rejects(ingestTedBaseline({ fetcher: incomplete.fetcher, clock, pace: noPace }), /before all notices/);
  const repeated = fakeTed({ searchPage: (_body, source) => ({
    notices: source.slice(0, 1), totalNoticeCount: 2, timedOut: false, iterationNextToken: "p1",
  }) });
  await assert.rejects(ingestTedBaseline({ fetcher: repeated.fetcher, clock, pace: noPace }), /token is missing or repeated/);
  await assert.rejects(ingestTedBaseline({ fetcher: async () => new Response(null, { status: 429 }), clock, pace: noPace }), /HTTP 429/);
  const unsafe = fakeTed({ callDocument: "<!DOCTYPE a><ContractNotice/>" });
  await assert.rejects(ingestTedBaseline({ fetcher: unsafe.fetcher, clock, pace: noPace }), /prohibited declaration/);
  const invalidXml = fakeTed({ callDocument: "<root/>" });
  await assert.rejects(ingestTedBaseline({ fetcher: invalidXml.fetcher, clock, pace: noPace }), /Unexpected TED notice XML root/);
  await assert.rejects(ingestTedBaseline({ fetcher: incomplete.fetcher, clock, through: "2026-12-07" }), /not in the future/);
});

test("ambiguous or unavailable matching dimensions are not guessed", async () => {
  const source = fakeTed({ calls: [call({ "buyer-legal-type": ["regional-authority", "central-government"],
    "estimated-value-cur-proc": "USD" })], awards: [] });
  const snapshot = await ingestTedBaseline({ fetcher: source.fetcher, clock, pace: noPace });
  assert.equal(snapshot.records[0].dimensions.buyerType, null);
  assert.equal(snapshot.records[0].dimensions.valueBand, null);
  assert.equal(snapshot.records[0].metrics.bids, undefined);
});

test("the CLI refuses repository snapshots and existing files before making a request", () => {
  const script = new URL("../../scripts/ingest-ted-baseline.mjs", import.meta.url);
  const inside = new URL("../../test-snapshot.json", import.meta.url);
  const run = (output) => spawnSync(process.execPath, [fileURLToPath(script), `--output=${output}`],
    { encoding: "utf8" });
  const rejected = run(fileURLToPath(inside));
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /outside the repository/);

  const dir = mkdtempSync(join(tmpdir(), "ted-baseline-"));
  try {
    const file = join(dir, "snapshot.json");
    writeFileSync(file, "existing");
    const duplicate = run(file);
    assert.notEqual(duplicate.status, 0);
    assert.match(duplicate.stderr, /already exists/);
  } finally {
    rmSync(join(dir, "snapshot.json"));
    rmdirSync(dir);
  }
});
