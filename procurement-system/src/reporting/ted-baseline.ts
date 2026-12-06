import { isKpiTimestamp } from "../officer-workspace/kpis.ts";
import { baselineStartDate, periodForDate, valueBand, type BaselineSnapshot, type ExternalRecord, type MatchDimensions } from "./external-baseline.ts";

const searchUrl = "https://api.ted.europa.eu/v3/notices/search";
const noticeUrl = (number: string) => `https://ted.europa.eu/en/notice/${number}`;
const licenceUrl = "https://ted.europa.eu/en/legal-notice";
const callFields = ["publication-number", "publication-date", "procedure-identifier", "procedure-type", "estimated-value-proc",
  "estimated-value-cur-proc", "contract-nature-main-proc", "buyer-legal-type"];
const awardFields = ["publication-number", "publication-date", "procedure-identifier"];

type Notice = { number: string; date: string; procedure: string | null; fields: Record<string, unknown> };
type Options = { through?: string; fetcher?: typeof fetch; clock?: () => Date; pageSize?: number; pace?: () => Promise<void> };
type XmlProcessor = (typeof import("saxon-js"))["default"];

const cac = "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2";
const cbc = "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2";
const efac = "http://data.europa.eu/p27/eforms-ubl-extension-aggregate-components/1";
const efbc = "http://data.europa.eu/p27/eforms-ubl-extension-basic-components/1";
const element = (name: string, namespace: string) => `*[local-name()='${name}' and namespace-uri()='${namespace}']`;

function oneText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  const entries = Array.isArray(value) ? value : [value];
  if (entries.some((entry) => typeof entry !== "string" || !entry.trim())) throw new Error(`Invalid TED ${field}`);
  const values = [...new Set(entries.map((entry: string) => entry.trim()))];
  return values.length === 1 ? values[0] : null;
}

function estimate(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  const entries = Array.isArray(value) ? value : [value];
  const numbers = entries.map((entry) => {
    if ((typeof entry !== "number" && (typeof entry !== "string" || !/^\d+(?:\.\d+)?$/.test(entry))) ||
      !Number.isFinite(Number(entry)) || Number(entry) < 0) throw new Error("Invalid TED estimated procedure value");
    return Number(entry);
  });
  const values = [...new Set(numbers)];
  return values.length === 1 ? values[0] : null;
}

function notice(input: unknown, through: string): Notice {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid TED notice");
  const fields = input as Record<string, unknown>;
  const number = fields["publication-number"];
  const published = fields["publication-date"];
  if (typeof number !== "string" || !/^\d{1,8}-\d{4}$/.test(number)) throw new Error("Invalid TED publication number");
  if (typeof published !== "string" || !/^\d{4}-\d\d-\d\d(?:[+-]\d\d:\d\d)?$/.test(published))
    throw new Error("Invalid TED publication date");
  const date = published.slice(0, 10);
  if (!periodForDate(date) || date < baselineStartDate || date > through) throw new Error("TED returned a notice outside the requested period");
  const identifier = fields["procedure-identifier"];
  if (identifier !== null && identifier !== undefined &&
    (typeof identifier !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(identifier)))
    throw new Error("Invalid TED procedure identifier");
  return { number, date, procedure: typeof identifier === "string" ? identifier.toLowerCase() : null, fields };
}

function matchingDimensions(item: Notice): MatchDimensions {
  const currency = oneText(item.fields["estimated-value-cur-proc"], "estimated-value-cur-proc");
  const nature = oneText(item.fields["contract-nature-main-proc"], "contract-nature-main-proc");
  return {
    procedureType: oneText(item.fields["procedure-type"], "procedure-type"),
    valueBand: currency === "EUR" ? valueBand(estimate(item.fields["estimated-value-proc"])) : null,
    contractNature: nature === "supplies" || nature === "services" || nature === "works" ? nature : null,
    buyerType: oneText(item.fields["buyer-legal-type"], "buyer-legal-type"),
    period: periodForDate(item.date),
  };
}

async function search(fetcher: typeof fetch, query: string, fields: string[], pageSize: number, through: string): Promise<Notice[]> {
  const items: Notice[] = [];
  const numbers = new Set<string>(), tokens = new Set<string>();
  let token: string | undefined, expected: number | undefined;
  for (;;) {
    const body = { query, fields, limit: pageSize, scope: "ALL", paginationMode: "ITERATION",
      ...(token ? { iterationNextToken: token } : {}) };
    const response = await fetcher(searchUrl, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error(`TED search failed: HTTP ${response.status}`);
    const page: unknown = await response.json();
    if (!page || typeof page !== "object" || Array.isArray(page)) throw new Error("Invalid TED search response");
    const data = page as Record<string, unknown>;
    if (!Array.isArray(data.notices) || !Number.isInteger(data.totalNoticeCount) ||
      (data.totalNoticeCount as number) < 0 || data.timedOut !== false)
      throw new Error("Incomplete or timed-out TED search response");
    if (expected !== undefined && expected !== data.totalNoticeCount) throw new Error("TED iteration changed its total");
    expected = data.totalNoticeCount as number;
    if (!data.notices.length) {
      if (items.length !== expected) throw new Error(`TED iteration ended before all notices were retrieved (${items.length}/${expected})`);
      return items;
    }
    if (typeof data.iterationNextToken !== "string" || !data.iterationNextToken || tokens.has(data.iterationNextToken))
      throw new Error("TED iteration token is missing or repeated");
    token = data.iterationNextToken;
    tokens.add(token);
    for (const raw of data.notices) {
      const item = notice(raw, through);
      if (numbers.has(item.number)) throw new Error("TED iteration returned a duplicate notice");
      numbers.add(item.number);
      items.push(item);
    }
    if (items.length > expected) throw new Error("TED iteration returned more notices than its total");
  }
}

function groups(notices: Notice[]): Map<string, Notice[]> {
  const byProcedure = new Map<string, Notice[]>();
  for (const item of notices) if (item.procedure) {
    const group = byProcedure.get(item.procedure) ?? [];
    group.push(item);
    byProcedure.set(item.procedure, group);
  }
  return byProcedure;
}

function selectedDimensions(items: Notice[]): MatchDimensions {
  const all = items.map(matchingDimensions);
  const same = (field: keyof MatchDimensions) =>
    all[0][field] !== null && all.every((item) => item[field] === all[0][field]) ? all[0][field] : null;
  return { procedureType: same("procedureType"), valueBand: same("valueBand"), contractNature: same("contractNature"),
    buyerType: same("buyerType"), period: periodForDate(items[0].date) };
}

function xmlValues(processor: XmlProcessor, expression: string, context: unknown): unknown[] {
  const value = processor.XPath.evaluate(expression, context, { resultForm: "array" });
  if (!Array.isArray(value)) throw new Error("Unexpected TED XML query result");
  return value;
}

function strings(processor: XmlProcessor, expression: string, context: unknown): string[] {
  const values = xmlValues(processor, expression, context);
  if (values.some((value) => typeof value !== "string")) throw new Error("Unexpected TED XML value");
  return values as string[];
}

async function xml(fetcher: typeof fetch, number: string, pace: () => Promise<void>, processor: XmlProcessor): Promise<unknown> {
  await pace();
  const response = await fetcher(`${noticeUrl(number)}/xml`, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`TED notice XML failed: HTTP ${response.status}`);
  const content = await response.text();
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(content)) throw new Error("TED notice XML contains a prohibited declaration");
  return processor.XPath.evaluate("parse-xml($content)", null, { params: { content } });
}

function singleLotCounts(processor: XmlProcessor, call: unknown, award: unknown): { bids: number | null; sme: number | null } | null {
  const root = (document: unknown) => strings(processor, "/*/concat(local-name(.), '|', namespace-uri(.))", document)[0];
  if (root(call) !== "ContractNotice|urn:oasis:names:specification:ubl:schema:xsd:ContractNotice-2" ||
    root(award) !== "ContractAwardNotice|urn:oasis:names:specification:ubl:schema:xsd:ContractAwardNotice-2")
    throw new Error("Unexpected TED notice XML root");
  const folder = `/*/${element("ContractFolderID", cbc)}/string(.)`;
  const callFolders = strings(processor, folder, call), awardFolders = strings(processor, folder, award);
  if (callFolders.length !== 1 || awardFolders.length !== 1 || !callFolders[0] || callFolders[0] !== awardFolders[0]) return null;
  const lots = strings(processor, `/*/${element("ProcurementProjectLot", cac)}/${element("ID", cbc)}/string(.)`, call);
  const results = xmlValues(processor, `//${element("NoticeResult", efac)}/${element("LotResult", efac)}`, award);
  if (lots.length !== 1 || results.length !== 1) return null;
  const result = results[0];
  const resultLots = strings(processor, `./${element("TenderLot", efac)}/${element("ID", cbc)}/string(.)`, result);
  if (resultLots.length !== 1 || !lots[0] || resultLots[0] !== lots[0]) return null;
  const statistics = xmlValues(processor, `./${element("ReceivedSubmissionsStatistics", efac)}`, result);
  const count = (code: string) => {
    const matching = statistics.filter((entry) => {
      const codes = strings(processor, `./${element("StatisticsCode", efbc)}/string(.)`, entry);
      return codes.length === 1 && codes[0] === code;
    });
    if (matching.length !== 1) return null;
    const values = strings(processor, `./${element("StatisticsNumeric", efbc)}/string(.)`, matching[0]);
    if (values.length !== 1 || !/^\d+$/.test(values[0])) return null;
    const value = Number(values[0]);
    return Number.isSafeInteger(value) ? value : null;
  };
  return { bids: count("tenders"), sme: count("t-sme") };
}

export async function ingestTedBaseline(options: Options = {}): Promise<BaselineSnapshot & { diagnostics: Record<string, number> }> {
  const clock = options.clock ?? (() => new Date()), started = clock();
  if (!Number.isFinite(started.getTime())) throw new Error("Invalid ingestion clock");
  const through = options.through ?? started.toISOString().slice(0, 10);
  const pageSize = options.pageSize ?? 100;
  if (!periodForDate(through) || through < baselineStartDate || through > started.toISOString().slice(0, 10))
    throw new Error("TED through-date must be post-reform and not in the future");
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new Error("Invalid TED page size");
  const query = (kind: string) => `buyer-country=EST AND notice-type=${kind} AND publication-date >= ${baselineStartDate.replaceAll("-", "")}` +
    ` AND publication-date <= ${through.replaceAll("-", "")}`;
  const callQuery = query("cn-standard"), awardQuery = query("can-standard");
  const fetcher = options.fetcher ?? fetch;
  const calls = await search(fetcher, callQuery, callFields, pageSize, through);
  const awards = await search(fetcher, awardQuery, awardFields, pageSize, through);
  const callGroups = groups(calls), awardGroups = groups(awards);
  const diagnostics: Record<string, number> = {
    callNotices: calls.length, awardNotices: awards.length, callsWithoutProcedure: calls.filter((item) => !item.procedure).length,
    awardsWithoutProcedure: awards.filter((item) => !item.procedure).length, procedures: callGroups.size,
    proceduresWithAward: 0, singleLotResults: 0, bidsObserved: 0, smeBidsObserved: 0,
    withheldAmbiguousLinks: 0, withheldInconsistentStatistics: 0,
  };
  const records: ExternalRecord[] = [];
  let processor: XmlProcessor | undefined;
  const pace = options.pace ?? (() => new Promise<void>((resolve) => setTimeout(resolve, 750)));
  for (const [id, sourceCalls] of callGroups) {
    const ordered = [...sourceCalls].sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number));
    const first = ordered[0];
    const record: ExternalRecord = { id, reference: `${noticeUrl(first.number)}/html`, publicationDate: first.date,
      dimensions: selectedDimensions(ordered), agentUse: "unknown", metrics: {} };
    const sourceAwards = awardGroups.get(id) ?? [];
    if (sourceAwards.length) {
      diagnostics.proceduresWithAward++;
      if (sourceCalls.length !== 1 || sourceAwards.length !== 1 || sourceAwards[0].date < first.date)
        diagnostics.withheldAmbiguousLinks++;
      else {
        processor ??= (await import("saxon-js")).default;
        const call = await xml(fetcher, first.number, pace, processor);
        const award = await xml(fetcher, sourceAwards[0].number, pace, processor);
        const result = singleLotCounts(processor, call, award);
        if (!result) diagnostics.withheldAmbiguousLinks++;
        else {
          diagnostics.singleLotResults++;
          if (result.bids !== null && result.sme !== null && result.sme > result.bids)
            diagnostics.withheldInconsistentStatistics++;
          else {
            if (result.bids !== null) {
              diagnostics.bidsObserved++;
              record.metrics.bids = { value: result.bids, eligibility: "eligible", definition: "published-tenders-received-single-lot" };
            }
            if (result.sme !== null) {
              diagnostics.smeBidsObserved++;
              record.metrics["sme-bids"] = { value: result.sme, eligibility: "eligible", definition: "published-sme-tenders-single-lot" };
              record.metrics["sme-participation"] = { value: result.sme > 0 ? 1 : 0, eligibility: "eligible",
                definition: "procedure-with-published-sme-tender-single-lot" };
            }
          }
        }
      }
    }
    records.push(record);
  }
  const asOf = clock().toISOString();
  if (!isKpiTimestamp(asOf) || asOf < started.toISOString()) throw new Error("Invalid ingestion completion time");
  return { asOf, source: { id: "TED", url: "https://ted.europa.eu/", licence: "Procurement notices reusable unless otherwise noted; third-party and personal-data rights may apply",
    licenceUrl, query: `Calls: ${callQuery}; awards: ${awardQuery}`, version: "TED Search API v3; public-baseline adapter v1",
    publicationDateBasis: "Earliest retrieved post-reform standard contract notice; original publication and start are unverified" },
  records, diagnostics };
}
