// A second, separately written computation of the campaign KPIs: SQL over the workspace images.
// It deliberately shares no code with the KPI calculator or the campaign adapter, so a defect in either shows up
// as a difference. It reads the same images and uses the same reading of what each table means.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

type Totals = { units: number; buyer: { eligible: number; observed: number; totalHours: number | null };
  supplier: { started: number; submitted: number; observed: number; totalHours: number | null };
  fullFlowHours: number[]; publicationToSignatureHours: number[]; publicationNotApplicable: number };
export type Recompute = Record<string, Record<string, Totals>>;

const activeHours = `SELECT SUM(r.hours) AS hours, COUNT(*) AS reports FROM effort_reports r
  WHERE r.case_reference = :case AND r.subject = :subject AND julianday(r.recorded_at) <= julianday(:asOf)
  AND NOT EXISTS (SELECT 1 FROM effort_reports c WHERE c.supersedes = r.id AND julianday(c.recorded_at) <= julianday(:asOf))
  AND EXISTS (SELECT 1 FROM effort_completeness k WHERE k.case_reference = r.case_reference AND k.subject = r.subject
    AND julianday(k.declared_at) <= julianday(:asOf))`;

export function recomputeCampaignKpis(manifestPath: string, asOf: string): Recompute {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const result: Recompute = {};
  for (const unit of manifest.units) {
    const path = resolve(dirname(manifestPath), unit.image);
    if (unit.imageSha256 && createHash("sha256").update(readFileSync(path)).digest("hex") !== unit.imageSha256) continue;
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const needCase = unit.fixtures?.needCase ?? unit.case, tender = unit.fixtures?.limitsTender ?? unit.tenderId ?? needCase;
      const reviewTender = unit.fixtures?.reviewTender ?? tender;
      const has = (table: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
      const hasColumn = (table: string, column: string) => has(table) &&
        db.prepare(`PRAGMA table_info(${table})`).all().some((entry) => entry.name === column);
      const scopedAwards = has("award_decisions") && has("award_signatures") &&
        db.prepare("PRAGMA table_info(award_decisions)").all().some((column) => column.name === "tender_id");
      const signed = scopedAwards ? `(SELECT s.signed_at FROM award_decisions d JOIN award_signatures s ON s.award_id = d.award_id
        WHERE d.tender_id = :reviewTender
          AND d.id = (SELECT MAX(id) FROM award_decisions WHERE tender_id = :reviewTender)
          AND julianday(s.signed_at) <= julianday(:asOf))` : "NULL";
      const timing = db.prepare(`SELECT c.created_at AS initiated,
        (SELECT MIN(created_at) FROM notice_events WHERE case_reference = c.reference AND type = 'platform-publication'
          AND julianday(created_at) <= julianday(:asOf)) AS published,
        ${signed} AS signed
        FROM cases c WHERE c.reference = :case AND julianday(c.created_at) <= julianday(:asOf)`)
        .get({ case: needCase, asOf, ...(scopedAwards ? { reviewTender } : {}) });
      if (!timing) continue;
      const context = has("case_measurement_context")
        ? db.prepare("SELECT workflow, unit_type FROM case_measurement_context WHERE case_reference = ?").get(needCase) : undefined;
      const workflow = context ? String(context.workflow) : "unknown-workflow";
      const unitType = context?.unit_type ?? unit.unit ?? "procedure";
      const key = unitType === "call-off" ? `${workflow} / call-off` : workflow;
      const totals = (result[unit.mode ?? "unspecified-mode"] ??= {})[key] ??= { units: 0,
        buyer: { eligible: 0, observed: 0, totalHours: null }, supplier: { started: 0, submitted: 0, observed: 0, totalHours: null },
        fullFlowHours: [], publicationToSignatureHours: [], publicationNotApplicable: 0 };
      totals.units += 1;
      const hours = (from: unknown) => Math.round((Date.parse(String(timing.signed)) - Date.parse(String(from))) / 36) / 100000;
      if (timing.signed && Date.parse(String(timing.signed)) >= Date.parse(String(timing.initiated)))
        totals.fullFlowHours.push(hours(timing.initiated));
      const applicable = unit.publicationApplicable !== undefined ? unit.publicationApplicable : timing.published ? true : null;
      if (applicable === false) totals.publicationNotApplicable += 1;
      if (applicable === true && timing.signed && timing.published &&
        Date.parse(String(timing.signed)) >= Date.parse(String(timing.published)))
        totals.publicationToSignatureHours.push(hours(timing.published));
      const add = (side: { observed: number; totalHours: number | null }, subject: string) => {
        const row = has("effort_reports") ? db.prepare(activeHours).get({ case: needCase, subject, asOf }) : undefined;
        if (!row || !Number(row.reports)) return;
        side.observed += 1;
        side.totalHours = (side.totalHours ?? 0) + Number(row.hours);
      };
      totals.buyer.eligible += 1;
      add(totals.buyer, "buyer");
      const suppliers = new Map<string, boolean>();
      const confirmationJoin = has("offer_confirmations") ? `LEFT JOIN offer_confirmations c ON c.action_id = s.action_id
        ${hasColumn("offer_confirmations", "tender_id") ? "AND c.tender_id = s.tender_id" : ""}` : "";
      const acceptedAt = confirmationJoin ? "COALESCE(c.resolved_at, s.created_at)" : "s.created_at";
      // A run with no offer stage (limitsTender null) has no observed submissions.
      if (unit.fixtures?.limitsTender !== null) for (const row of db.prepare(`SELECT s.supplier_org,
        MAX(s.accepted = 1 AND s.action_kind = 'submit' AND julianday(${acceptedAt}) <= julianday(?)) AS submitted
        FROM offer_submissions s ${confirmationJoin}
        WHERE s.tender_id = ? AND julianday(s.created_at) <= julianday(?) GROUP BY s.supplier_org`).all(asOf, tender, asOf))
        suppliers.set(String(row.supplier_org), !!row.submitted);
      if (has("effort_reports")) for (const row of db.prepare(`SELECT DISTINCT subject FROM effort_reports
        WHERE case_reference = ? AND subject <> 'buyer' AND julianday(recorded_at) <= julianday(?)`).all(needCase, asOf))
        if (!suppliers.has(String(row.subject))) suppliers.set(String(row.subject), false);
      for (const [organisation, submitted] of suppliers) {
        totals.supplier.started += 1;
        totals.supplier.submitted += Number(submitted);
        add(totals.supplier, organisation);
      }
    } finally { db.close(); }
  }
  for (const workflows of Object.values(result)) for (const totals of Object.values(workflows)) {
    totals.fullFlowHours.sort((a, b) => a - b);
    totals.publicationToSignatureHours.sort((a, b) => a - b);
  }
  return result;
}

type KpiDatasets = Record<string, { workflows: Record<string, {
  units: number; buyer: { eligible: number; observed: number; totalHours: number | null };
  supplier: { started: number; submitted: number; observed: number; totalHours: number | null };
  fullFlow: { durations: number[] }; publicationToSignature: { durations: number[]; notApplicable: number } }> }>;

export function compareWithRecompute(datasets: KpiDatasets, recompute: Recompute) {
  const differences: { path: string; calculator: unknown; recompute: unknown }[] = [];
  const same = (a: unknown, b: unknown): boolean => Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((v, i) => same(v, b[i]))
    : typeof a === "number" && typeof b === "number" ? Math.abs(a - b) < 1e-4 : a === b;
  const modes = new Set([...Object.keys(datasets), ...Object.keys(recompute)]);
  for (const mode of modes) {
    const workflows = new Set([...Object.keys(datasets[mode]?.workflows ?? {}), ...Object.keys(recompute[mode] ?? {})]);
    for (const workflow of workflows) {
      const c = datasets[mode]?.workflows[workflow], r = recompute[mode]?.[workflow];
      if (!c || !r) { differences.push({ path: `${mode}/${workflow}`, calculator: c ? "present" : "absent", recompute: r ? "present" : "absent" }); continue; }
      const pairs: [string, unknown, unknown][] = [
        ["units", c.units, r.units], ["buyer.eligible", c.buyer.eligible, r.buyer.eligible], ["buyer.observed", c.buyer.observed, r.buyer.observed],
        ["buyer.totalHours", c.buyer.totalHours, r.buyer.totalHours], ["supplier.started", c.supplier.started, r.supplier.started],
        ["supplier.submitted", c.supplier.submitted, r.supplier.submitted], ["supplier.observed", c.supplier.observed, r.supplier.observed],
        ["supplier.totalHours", c.supplier.totalHours, r.supplier.totalHours], ["fullFlow.durations", c.fullFlow.durations, r.fullFlowHours],
        ["publicationToSignature.durations", c.publicationToSignature.durations, r.publicationToSignatureHours],
        ["publicationToSignature.notApplicable", c.publicationToSignature.notApplicable, r.publicationNotApplicable],
      ];
      for (const [name, a, b] of pairs) if (!same(a, b)) differences.push({ path: `${mode}/${workflow}/${name}`, calculator: a, recompute: b });
    }
  }
  return { agrees: differences.length === 0, differences,
    independence: "Separate SQL implementation over the same workspace images and the same reading of the tables, written in the same session as the calculator. " +
      "It detects calculator, adapter and export defects. It is not independent evidence: it cannot detect a wrong mapping shared by both, or wrong source data." };
}
