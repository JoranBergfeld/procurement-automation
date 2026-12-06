// Local notice validation shared by the officer route and the Requirement Structuring agent.
// It executes the pinned eForms SDK's own schema and business rules against the generated notice and adds
// sourced, hand-encoded Estonian procedure checks. Missing context, missing rules or an engine that cannot
// run are inconclusive, never a pass. A pass is a local prediction only.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { buildContractNotice, isoDate, tenderDeadline, type NoticeContext } from "../eforms/notice-xml.ts";
import { runSdkValidation, type FailedAssert } from "../eforms/sdk.ts";
import { estonianKnownGaps, estonianRuleset, evaluateEstonianChecks, type EstonianCheck } from "../eforms/estonian-checks.ts";

const pin = JSON.parse(readFileSync(new URL("../eforms/eforms-sdk.lock.json", import.meta.url), "utf8")) as { sdk: { version: string } };

export const NOTICE_DISCLAIMER = "Local validation only. A pass is not TED approval, not acceptance by the public register, " +
  "not official publication and not proof of legal compliance.";

const engineLimits = [
  "Only the SDK's static rules run; rules that need other notices or TED-side data (the SDK's dynamic rules) are not executed.",
  "TED's Central Validation Service revalidates every notice with its own toolchain; this engine was compared with the SDK's published example reports only.",
];

export const noticeKnownGaps: readonly string[] = [...estonianKnownGaps, ...engineLimits];

export function initNoticeContexts(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS notice_validation_contexts (
    id TEXT PRIMARY KEY, context_json TEXT NOT NULL, status TEXT NOT NULL
  )`);
}

export function noticeContexts(db: DatabaseSync): Record<string, NoticeContext> {
  const rows = db.prepare("SELECT id, context_json FROM notice_validation_contexts WHERE status = 'active' ORDER BY id").all();
  return Object.fromEntries(rows.map((row) => [String(row.id), JSON.parse(String(row.context_json)) as NoticeContext]));
}

export function noticeContext(db: DatabaseSync, id: string): NoticeContext | undefined {
  const row = db.prepare("SELECT context_json FROM notice_validation_contexts WHERE id = ? AND status = 'active'").get(id);
  return row ? JSON.parse(String(row.context_json)) as NoticeContext : undefined;
}

export function noticeContextHash(context: NoticeContext | undefined): string | null {
  return context ? createHash("sha256").update(JSON.stringify(context)).digest("hex") : null;
}

export type NoticeDraft = { caseReference: string; version: number; title: string; description: string };

export type NoticeValidation = {
  result: "pass" | "failed" | "inconclusive";
  message: string;
  context: string;
  context_version: string | null;
  context_sha256: string | null;
  validator_version: "notice-validator-2";
  sdk_target: string;
  sdk_executed: boolean;
  sdk: null | {
    version: string; sha256: string; notice_subtype: string; rule_set: string; phase: string;
    engine: Record<string, string>; stylesheet_sha256: string;
    xsd: { valid: boolean; errors: string[] };
    schematron: { active_patterns: number; fired_rules: number; error_count: number; warning_count: number; errors: FailedAssert[]; warnings: FailedAssert[] };
  };
  estonian_ruleset: typeof estonianRuleset;
  estonian_checks: EstonianCheck[];
  failures: string[];
  missing: string[];
  known_gaps: string[];
  disclaimer: string;
  notice_sha256: string | null;
  notice_xml: string | null;
};

export function noticeDescription(description: string, quantity: number | null): string {
  return description.trim() && quantity !== null ? `${description.trim()} (quantity: ${quantity})` : description.trim();
}

export async function validateNotice(
  draft: NoticeDraft, contextId: string, options: { now?: Date; sdkDir?: string; context?: NoticeContext } = {},
): Promise<NoticeValidation> {
  const context = options.context;
  const failures: string[] = [];
  const missing: string[] = [];
  let checks: EstonianCheck[] = [];
  let sdk: NoticeValidation["sdk"] = null;
  let xml: string | null = null;

  if (!context) {
    missing.push("The validation context (buyer, procedure facts and applicable rule profile) is not supplied.");
  } else {
    const dispatch = options.now ?? new Date();
    checks = evaluateEstonianChecks({
      procedure: context.procedure, contractNature: context.contractNature,
      thresholdOrVoluntaryTedFlag: context.thresholdOrVoluntaryTedFlag, reducedDeadlineBasis: context.reducedDeadlineBasis,
      dispatchDate: isoDate(dispatch), tenderDeadline: isoDate(tenderDeadline(context, dispatch)),
    });
    if (context.noticeSubtype === null) {
      missing.push(context.noticeSubtypeGap ?? "The applicable eForms notice subtype is not established.");
    } else {
      xml = buildContractNotice({ ...draft, sdkVersion: pin.sdk.version, dispatch }, context);
      const run = await runSdkValidation(xml, context.noticeSubtype, { sdkDir: options.sdkDir });
      if (!run.executed) {
        missing.push(run.reason);
      } else {
        const warnings = run.schematron.failed_asserts.filter((failed) => /^(WARN|WARNING|INFO)$/i.test(failed.role));
        const errors = run.schematron.failed_asserts.filter((failed) => !warnings.includes(failed));
        failures.push(...run.xsd.errors.map((error) => `eForms SDK ${run.sdk_version} schema: ${error}`));
        if (!run.xsd.valid && !run.xsd.errors.length) failures.push(`eForms SDK ${run.sdk_version} schema: the notice is not schema-valid.`);
        failures.push(...errors.map((failed) => `eForms SDK ${run.sdk_version} rule ${failed.id}: ${failed.text}`));
        sdk = {
          version: run.sdk_version, sha256: run.sdk_sha256, notice_subtype: run.notice_subtype, rule_set: run.rule_set, phase: run.phase,
          engine: run.engine, stylesheet_sha256: run.stylesheet_sha256, xsd: run.xsd,
          schematron: {
            active_patterns: run.schematron.active_patterns, fired_rules: run.schematron.fired_rules,
            error_count: errors.length, warning_count: warnings.length, errors: errors.slice(0, 25), warnings: warnings.slice(0, 10),
          },
        };
      }
    }
    for (const check of checks) {
      if (check.status === "failed") failures.push(`${check.id} (${check.source}): ${check.detail}`);
      if (check.status === "inconclusive") missing.push(`${check.id} (${check.source}): ${check.detail}`);
    }
  }

  const result = failures.length ? "failed" : missing.length ? "inconclusive" : "pass";
  const message = result === "failed"
    ? `Local validation failed: ${failures.length} required check${failures.length === 1 ? "" : "s"} did not pass. Correct the draft and validate again.`
    : result === "inconclusive"
      ? "Local validation is inconclusive: required rules or context are missing, so this cannot be treated as a pass."
      : `All required local checks pass: the eForms SDK ${sdk?.version} schema and business rules for notice subtype ${sdk?.notice_subtype} ` +
        `and ${checks.filter((check) => check.status === "pass").length} sourced Estonian procedure checks. ` +
        "The Estonian field matrix is unavailable and was not checked.";
  return {
    result, message, context: contextId, context_version: context?.version ?? null, context_sha256: noticeContextHash(context), validator_version: "notice-validator-2",
    sdk_target: pin.sdk.version, sdk_executed: sdk !== null, sdk,
    estonian_ruleset: estonianRuleset, estonian_checks: checks, failures: failures.slice(0, 40), missing,
    known_gaps: [...noticeKnownGaps], disclaimer: NOTICE_DISCLAIMER,
    notice_sha256: xml === null ? null : createHash("sha256").update(xml).digest("hex"), notice_xml: xml,
  };
}
