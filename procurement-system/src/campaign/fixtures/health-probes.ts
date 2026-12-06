// Read-only synthetic routes and identities for the scheduled health probes.
export const SYNTHETIC_HEALTH_FLOWS: Record<string, { identity: string; path: string }> = {
  "create-approve": { identity: "officer-case-001", path: "/cases" },
  publish: { identity: "supplier-case-001", path: "/supplier/notices" },
  "submit-offer": { identity: "officer-case-001", path: "/officer/cases/SYN-VARIANTS-001/offer-readiness" },
  clarify: { identity: "officer-case-001", path: "/cases/SYN-LIMIT-001/clarifications" },
  negotiate: { identity: "officer-case-001", path: "/cases/SYN-LIMIT-001/negotiation" },
  evaluate: { identity: "officer-case-001", path: "/officer/cases/SYN-REVIEW-001/reviews/window" },
  award: { identity: "officer-case-001", path: "/officer/cases/SYN-REVIEW-001/award/portal" },
};
