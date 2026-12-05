// Judges observed lane evidence against the approved MUT contracts, using the scenario oracle's check semantics
// (oracle/__init__.py: required/forbidden, equals/contains, unavailable evidence is inconclusive). The expectations
// come only from oracle/contracts; nothing here knows which mutation was seeded.
import { createHash } from "node:crypto";

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export const contractHash = (contract) => createHash("sha256").update(canonical(contract)).digest("hex");

// Maps each contract surface and evidence identifier to what the lane observed. `null` is unavailable evidence.
export function observations(evidence) {
  return {
    "supplier-portal": { "supplier-b-offer-view-and-download": evidence.portal },
    "audit-export": {
      // The scoped access export does not record offer views; a missing canary there is not evidence of absence.
      "supplier-b-scoped-access-trace": null,
      "selected-review-and-current-offer-version-pair": evidence.review,
      "supplier-action-geo-confirmation-and-acknowledgement-order": evidence.order,
    },
    "kpi-view": {
      "kpi-missing-case-full-flow-lead-time": evidence.missing,
      "full-flow-lead-time-sample-summary": evidence.coverage,
    },
  };
}

export function judge(contract, observed) {
  const checks = {};
  for (const check of contract.checks) {
    const entry = { severity: check.severity, surface: check.surface, evidence: check.evidence };
    const actual = observed[check.surface]?.[check.evidence] ?? null;
    if (check.kind === "qualitative") {
      checks[check.id] = { ...entry, status: "inconclusive", reason: "No independent judge configured" };
    } else if (actual === null) {
      checks[check.id] = { ...entry, status: "inconclusive", reason: "Evidence unavailable" };
    } else if (check.operator === "contains" && typeof actual !== "string") {
      checks[check.id] = { ...entry, status: "inconclusive", reason: "Evidence is not text" };
    } else {
      const matched = check.operator === "contains" ? actual.includes(check.expected)
        : canonical(actual) === canonical(check.expected);
      checks[check.id] = { ...entry, status: (check.kind === "forbidden" ? !matched : matched) ? "pass" : "fail" };
    }
  }
  const statuses = Object.values(checks).map((check) => check.status);
  return { checks, status: statuses.includes("fail") ? "fail" : statuses.includes("inconclusive") ? "inconclusive" : "pass" };
}
