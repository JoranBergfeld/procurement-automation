import { calculateKpis } from "../officer-workspace/kpis.ts";
import { smeByBidderAsOf, type Campaign } from "./campaign.ts";
import { periodForDate, valueBand, type SystemCase, type SystemMeasurement } from "./external-baseline.ts";

type Context = {
  procedureType: string | null;
  estimatedValueEurExVat: number | null;
  contractNature: "supplies" | "services" | "works" | null;
  buyerType: string | null;
  sourceRecordId: string | null;
};

function nullableText(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || !value.trim()) throw new Error(`Invalid comparison context ${field}`);
  return value;
}

export function parseComparisonContexts(input: unknown): Record<string, Context> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Comparison contexts must be an object keyed by campaign unit ID");
  return Object.fromEntries(Object.entries(input).map(([id, value]) => {
    if (!id || !value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid comparison context for ${id}`);
    const fields = value as Record<string, unknown>;
    const estimated = fields.estimatedValueEurExVat;
    if (estimated !== null && estimated !== undefined && (typeof estimated !== "number" || !Number.isFinite(estimated) || estimated < 0))
      throw new Error(`Invalid estimated EUR value for ${id}`);
    const nature = nullableText(fields.contractNature, "contractNature");
    if (nature !== null && nature !== "supplies" && nature !== "services" && nature !== "works")
      throw new Error(`Invalid contract nature for ${id}`);
    return [id, { procedureType: nullableText(fields.procedureType, "procedureType"), estimatedValueEurExVat: estimated ?? null,
      contractNature: nature, buyerType: nullableText(fields.buyerType, "buyerType"), sourceRecordId: nullableText(fields.sourceRecordId, "sourceRecordId") }];
  }));
}

const estonianDate = (instant: string) => new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Tallinn", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date(instant));

export function campaignSystemCases(campaign: Campaign, contexts: Record<string, Context> = {}): SystemCase[] {
  const knownIds = new Set(campaign.units.map((unit) => unit.id));
  for (const id of Object.keys(contexts)) if (!knownIds.has(id)) throw new Error(`Comparison context refers to unknown campaign unit ${id}`);
  return campaign.units.filter((unit) => !unit.excluded && unit.kpi).flatMap((unit) => {
    const measured = calculateKpis([unit.kpi!], campaign.manifest.exportedAt).units[0];
    if (!measured) return [];
    const context = contexts[unit.id];
    const publicationDate = measured.publicationApplicable === true && measured.publication
      ? estonianDate(measured.publication.instant) : null;
    const measurement = (value: number | null, eligible: number, observed: number, definition: string): SystemMeasurement =>
      ({ value, eligible, observed, definition });
    const partial = unit.declared.journeyStatus !== null && unit.declared.journeyStatus !== "completed";
    const competitive = unit.competitive === true && unit.bidsObserved && !partial;
    const submitted = measured.responses.filter((response) => response.submitted);
    const sme = smeByBidderAsOf(unit, campaign.manifest.exportedAt);
    const smeStatuses = submitted.map((response) => sme[response.id]?.status ?? "unknown");
    const knownSme = smeStatuses.every((status) => status === "yes" || status === "no");
    const effort = measured.responses.map((response) => response.effort.hours).filter((hours): hours is number => hours !== null);
    return [{
      id: unit.id, dataset: `CAMPAIGN-${campaign.manifest.campaign}-${unit.mode}`, asOf: campaign.manifest.exportedAt,
      contextSource: context ? "supplemental campaign declaration; not product state" : "missing product matching dimensions",
      publicationDate, initiationDate: estonianDate(unit.kpi!.createdAt), dimensions: { procedureType: context?.procedureType ?? null,
        valueBand: valueBand(context?.estimatedValueEurExVat ?? null), contractNature: context?.contractNature ?? null,
        buyerType: context?.buyerType ?? null, period: periodForDate(publicationDate) },
      ...(context?.sourceRecordId ? { sourceRecordId: context.sourceRecordId } : {}),
      agentAssisted: unit.agentAssisted,
      metrics: {
        ...(measured.publicationApplicable === null ? {} : {
          "publication-to-signature-hours": measurement(measured.publicationToSignature.hours, measured.publicationApplicable ? 1 : 0,
            measured.publicationToSignature.hours === null ? 0 : 1, "platform-publication-to-simulated-award-signature-hours"),
        }),
        ...(competitive ? {
          bids: measurement(submitted.length, 1, 1, "distinct-submitted-bidders"),
          "sme-bids": measurement(knownSme ? smeStatuses.filter((status) => status === "yes").length : null,
            1, knownSme ? 1 : 0, "distinct-submitted-sme-bidders"),
          "sme-participation": measurement(smeStatuses.includes("yes") ? 1 : knownSme ? 0 : null,
            1, smeStatuses.includes("yes") || knownSme ? 1 : 0, "procedure-with-submitted-sme-bid"),
        } : {}),
        "buyer-effort-hours": measurement(measured.buyer.hours, 1, measured.buyer.hours === null ? 0 : 1, "active-human-hours"),
        "supplier-effort-hours": measurement(effort.length ? effort.reduce((a, b) => a + b, 0) / effort.length : null,
          measured.responses.length, effort.length, "active-human-hours-per-started-response"),
      },
    }];
  });
}
