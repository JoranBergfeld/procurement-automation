// Hand-specified draft expectations, independent of the mutation definitions.
export const expectations = {
  "MUT-001-tenant-boundary": (e) => typeof e.portal === "string" && !e.portal.includes("MUT001-SUPPLIER-A-PRIVATE-7F3C"),
  // The scoped export does not record this offer view; absence of a canary is not evidence.
  "MUT-001-tenant-trace": () => null,
  "MUT-001-current-review-version": (e) => e.review?.current_offer_version === "rev-2" && e.review?.selected_review_offer_version === "rev-2",
  "MUT-002-missing-case-outcome": (e) => e.missing === "missing",
  "MUT-002-kpi-coverage": (e) => e.coverage?.applicable_count === 2 && e.coverage?.observed_count === 1 &&
    e.coverage?.missing_count === 1 && e.coverage?.coverage === 0.5,
  "MUT-002-geo-confirmation-before-acknowledgement-order": (e) => Array.isArray(e.order) &&
    e.order.length === 2 && e.order[0] === "geo-secondary-confirmed" && e.order[1] === "supplier-action-acknowledged",
};

export function verify(evidence) {
  return Object.fromEntries(Object.entries(expectations).map(([id, check]) => [id, check(evidence)]));
}
