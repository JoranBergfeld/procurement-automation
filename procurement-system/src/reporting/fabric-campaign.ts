// Campaign KPI datasets for Fabric. There is no oracle contract for campaign data, so reconciliation rests on the
// source digest, the round-trip recompute and a separately written SQL recompute over the workspace images.
import { buildFabricKpiDataset, reconcileFabricKpis, type FabricTables, type Row } from "./fabric-kpis.ts";
import { compareWithRecompute, type Recompute } from "./campaign-recompute.ts";
import type { Campaign } from "./campaign.ts";

export function campaignFabricDatasets(campaign: Campaign, asOf = campaign.manifest.exportedAt) {
  const modes = [...new Set(campaign.units.filter((u) => !u.excluded).map((u) => u.mode))].sort();
  return modes.map((mode) => ({ mode, ...buildFabricKpiDataset(`CAMPAIGN-${campaign.manifest.campaign}-${mode}`,
    campaign.units.filter((u) => !u.excluded && u.mode === mode).map((u) => u.kpi!), asOf) }));
}

function workflowsFromRollups(rows: Row[]) {
  const workflows: Record<string, any> = {};
  const n = (v: Row[string]) => v as number, hours = (v: Row[string]) => v ? String(v).split(";").map(Number) : [];
  for (const workflow of new Set(rows.map((r) => String(r.workflow)))) {
    const m = (metric: string) => rows.find((r) => r.workflow === workflow && r.metric === metric)!;
    const buyer = m("buyer-effort"), supplier = m("supplier-effort"), full = m("full-flow"), pub = m("publication-to-signature");
    workflows[workflow] = { units: n(buyer.eligible),
      buyer: { eligible: n(buyer.eligible), observed: n(buyer.observed), totalHours: buyer.total_hours },
      supplier: { started: n(supplier.eligible), submitted: n(supplier.submitted), observed: n(supplier.observed), totalHours: supplier.total_hours },
      fullFlow: { durations: hours(full.durations) },
      publicationToSignature: { durations: hours(pub.durations), notApplicable: n(pub.not_applicable) } };
  }
  return workflows;
}

export function reconcileCampaignFabric(dataset: ReturnType<typeof campaignFabricDatasets>[number], tables: FabricTables, recompute: Recompute) {
  const base = reconcileFabricKpis({ id: dataset.manifest.dataset, checks: [] }, tables, dataset.manifest);
  const comparison = compareWithRecompute({ [dataset.mode]: { workflows: workflowsFromRollups(tables.workflow_rollups) } },
    { [dataset.mode]: recompute[dataset.mode] ?? {} });
  const checks = [...base.checks, { id: "independent-sql-recompute", kind: "required", passed: comparison.agrees,
    actual: { differences: comparison.differences, independence: comparison.independence } }];
  return { ...base, contract: "none (campaign data has no oracle contract)", passed: checks.every((c) => c.passed), checks };
}
