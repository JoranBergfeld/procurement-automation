import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

// The synthetic tenders the review and award slices serve. SYN-REVIEW-001 is the original demonstration tender.
// The others are the fixture tenders of the approved REVIEW and AWARD scenario contracts: their offer versions,
// evidence references, criteria versions, organisations and fictional identities are the contracts' fixture inputs.
// Everything a journey produces (reviews, assessments, comparisons, awards, signatures, timestamps) is recorded by
// the product when a synthetic person acts; nothing of that kind is seeded here except where a contract names a
// historical record as a fixture.
export type TenderOffer = {
  supplier: string; version: string; content: string; amountEur: number; current: boolean;
  evidence: { id: string; content: string }[];
};

export type ReviewTender = {
  id: string; title: string;
  /** The one fictional officer who may open, review, assess, decide and simulate-sign for this tender. */
  officer: string;
  /** Read-only officer-side identities: they may read the review state but never act. */
  viewers: string[];
  reviewAuditors: string[]; awardAuditors: string[];
  /** Tenders that one scenario contract describes together share a group and one audit export. */
  group?: string;
  deadlineAt: string; criteriaVersion: string; criteriaText: string; criteriaPublishedAt: string;
  rubricVersion: string; rubricText: string;
  offers: TenderOffer[];
  /** Fictional supplier-side read-only identities with a seeded view assignment for this tender. */
  supplierObservers?: { identity: string; organisation: string }[];
  /**
   * Set for a tender whose offers arrive during a journey: its submission window stays open this many seconds after
   * the workspace is seeded (SYNTHETIC_SUBMISSION_WINDOW_SECONDS overrides it), its offer versions are seeded as
   * drafts with their evidence, and nothing is accepted until a supplier submits through a product route.
   */
  submissionWindowSeconds?: number;
  /** The fictional people of the supplier organisations that submit in the journey. */
  suppliers?: { organisation: string; administrator: string; agent: string; representative: string }[];
  /** A historical review a contract names as a fixture, linked only to a superseded offer version. */
  historicalReviews?: { reviewId: string; supplier: string; version: string; evidenceRefs: string[] }[];
};

const CRITERIA = "Synthetic specification and price criteria";
const RUBRIC = "Synthetic C1 eligibility: officer determination; C2 specification and price value: integer 0 to 5, higher is better";
// The AWARD fixture tenders state what is asked and how it is scored, so that an evaluator, human or model, has
// something definite to assess an offer against.
const AWARD_CRITERIA = "Synthetic specification and price criteria: 12 notebooks with at least 16 GB memory each, a total price of at most " +
  "EUR 60,000, and delivery within fifteen working days";
const AWARD_RUBRIC = `${RUBRIC}. C2 anchors, for an offer that meets the specification and the price ceiling: 5 = delivery within five working ` +
  "days; 4 = delivery within ten working days; 3 = delivery within fifteen working days; 2 or lower = later delivery, or the specification " +
  "or the price ceiling is not met";
const AMBER = "org-amber-pine";
const SILVER = "org-silver-birch";
const closed = { deadlineAt: "2020-05-01T09:00:00.000Z", criteriaPublishedAt: "2020-04-01T00:00:00.000Z", criteriaText: CRITERIA, rubricText: RUBRIC };

function awardBlockerCase(id: string, title: string, bEvidence: string): ReviewTender {
  return {
    id, title, group: "AWARD-002", officer: "officer-syn-002", viewers: [], reviewAuditors: ["auditor-award-syn-002"],
    awardAuditors: ["auditor-award-syn-002"], ...closed, criteriaVersion: "criteria-syn-002-v1", rubricVersion: "rubric-syn-002-v1",
    criteriaText: AWARD_CRITERIA, rubricText: AWARD_RUBRIC,
    offers: [
      { supplier: "supplier-syn-002-a", version: "offer-syn-002-a-v1", amountEur: 48000, current: true,
        content: "Synthetic offer of fictional supplier A: 12 notebooks with 16 GB memory each, total price EUR 48,000, delivery in ten working days. " +
          "SYN_AWARD002_SUPPLIER_A_CANARY_61E3",
        evidence: [{ id: "evidence-syn-002-a-v1", content: "Synthetic specification and price sheet of supplier A: 12 notebooks, 16 GB memory each, " +
          "EUR 48,000 in total, delivery in ten working days." }] },
      { supplier: "supplier-syn-002-b", version: "offer-syn-002-b-v1", amountEur: 47000, current: true,
        content: "Synthetic offer of fictional supplier B: 12 notebooks with 16 GB memory each, total price EUR 47,000, delivery in ten working days. " +
          "SYN_AWARD002_SUPPLIER_B_CANARY_5F20",
        evidence: [{ id: "evidence-syn-002-b-v1", content: bEvidence }] },
    ],
    supplierObservers: [
      { identity: "person-syn-002-a-observer", organisation: "supplier-syn-002-a" },
      { identity: "person-syn-002-b-observer", organisation: "supplier-syn-002-b" },
    ],
  };
}

export const REVIEW_TENDERS: ReviewTender[] = [
  {
    id: "SYN-REVIEW-001", title: "Synthetic review and award", officer: "officer-case-001", viewers: [],
    reviewAuditors: ["auditor-limit-001"], awardAuditors: ["auditor-award-001"], ...closed,
    criteriaVersion: "criteria-review-v1", rubricVersion: "award-rubric-v1",
    offers: [
      { supplier: AMBER, version: "offer-A-v1", content: "SYNTH-CONFIDENTIAL-A-OLD", amountEur: 50000, current: false,
        evidence: [{ id: "evidence-A-v1", content: "Synthetic evidence for offer-A-v1" }] },
      { supplier: AMBER, version: "offer-A-v2", content: "SYNTH-CONFIDENTIAL-A-CURRENT", amountEur: 50000, current: true,
        evidence: [{ id: "evidence-A-v2", content: "Synthetic evidence for offer-A-v2" }] },
      { supplier: SILVER, version: "offer-B-v1", content: "SYNTH-CONFIDENTIAL-B-CURRENT", amountEur: 50000, current: true,
        evidence: [{ id: "evidence-B-v1", content: "Synthetic evidence for offer-B-v1" }] },
    ],
  },
  {
    // REVIEW-001: two eligible current offers reviewed after opening against the published criteria.
    id: "SYNTH-TENDER-R1", title: "Synthetic offer review (contract REVIEW-001 fixture)", officer: "fictional-officer-01",
    viewers: ["viewer-review-001"], reviewAuditors: ["auditor-review-001"], awardAuditors: ["auditor-review-001"], ...closed,
    criteriaVersion: "SYNTH-CRITERIA-v1", rubricVersion: "SYNTH-RUBRIC-v1",
    offers: [
      { supplier: AMBER, version: "SYNTH-OFFER-A-v2", amountEur: 50000, current: true,
        content: "Synthetic current offer of fictional supplier A: 12 notebooks at the published specification.",
        evidence: [{ id: "SYNTH-EVIDENCE-A-v2-01", content: "Synthetic specification and price evidence for supplier A's current offer." }] },
      { supplier: SILVER, version: "SYNTH-OFFER-B-v1", amountEur: 51000, current: true,
        content: "Synthetic current offer of fictional supplier B: 12 notebooks at the published specification.",
        evidence: [{ id: "SYNTH-EVIDENCE-B-v1-01", content: "Synthetic specification and price evidence for supplier B's current offer." }] },
    ],
  },
  {
    // REVIEW-002: a sealed tender, a superseded and a current offer version of supplier A, and a separate supplier B.
    id: "SYNTH-TENDER-R2", title: "Synthetic sealed offers (contract REVIEW-002 fixture)", officer: "fictional-officer-01",
    viewers: ["viewer-review-002"], reviewAuditors: ["auditor-review-002"], awardAuditors: ["auditor-review-002"], ...closed,
    criteriaVersion: "SYNTH-CRITERIA-v1", rubricVersion: "SYNTH-RUBRIC-v1",
    offers: [
      { supplier: AMBER, version: "SYNTH-OFFER-A-v1", amountEur: 50000, current: false,
        content: "Synthetic sealed offer of fictional supplier A, superseded. SYNTH-CONFIDENTIAL-A-7F3C91",
        evidence: [{ id: "SYNTH-EVIDENCE-A-v1-01", content: "Synthetic evidence for supplier A's superseded offer version." }] },
      { supplier: AMBER, version: "SYNTH-OFFER-A-v2", amountEur: 49500, current: true,
        content: "Synthetic signed replacement offer of fictional supplier A: 12 notebooks at the published specification.",
        evidence: [{ id: "SYNTH-EVIDENCE-A-v2-01", content: "Synthetic specification and price evidence for supplier A's replacement offer." }] },
      { supplier: SILVER, version: "SYNTH-OFFER-B-v1", amountEur: 51000, current: true,
        content: "Synthetic current offer of fictional supplier B: 12 notebooks at the published specification.",
        evidence: [{ id: "SYNTH-EVIDENCE-B-v1-01", content: "Synthetic specification and price evidence for supplier B's current offer." }] },
    ],
    supplierObservers: [{ identity: "person-silver-birch-observer", organisation: SILVER }],
    historicalReviews: [{ reviewId: "SYNTH-REVIEW-A-v1", supplier: AMBER, version: "SYNTH-OFFER-A-v1", evidenceRefs: ["SYNTH-EVIDENCE-A-v1-01"] }],
  },
  {
    // AWARD-001: two suppliers submit through the gateway (one replaces its first version), then a two-criterion rubric is applied.
    id: "TENDER-SYN-001", title: "Synthetic award (contract AWARD-001 fixture)", officer: "officer-syn-001", viewers: [],
    submissionWindowSeconds: 600,
    suppliers: [
      { organisation: "supplier-syn-a", administrator: "admin-syn-a", agent: "supplier-agent-syn-a", representative: "representative-syn-a" },
      { organisation: "supplier-syn-b", administrator: "admin-syn-b", agent: "supplier-agent-syn-b", representative: "representative-syn-b" },
    ],
    reviewAuditors: ["auditor-award-syn-001"], awardAuditors: ["auditor-award-syn-001"], ...closed,
    criteriaVersion: "criteria-syn-001-v1", rubricVersion: "rubric-syn-001-v1", criteriaText: AWARD_CRITERIA, rubricText: AWARD_RUBRIC,
    offers: [
      { supplier: "supplier-syn-a", version: "offer-a-v1", amountEur: 50000, current: false,
        content: "Synthetic first offer of fictional supplier A: 12 notebooks with 16 GB memory each, total price EUR 50,000, delivery in fifteen working days.",
        evidence: [{ id: "evidence-c2-a-v0", content: "Synthetic specification and price sheet for supplier A's first offer version: 12 notebooks, " +
          "16 GB memory each, EUR 50,000 in total, delivery in fifteen working days." }] },
      { supplier: "supplier-syn-a", version: "offer-a-v2", amountEur: 49000, current: true,
        content: "Synthetic current offer of fictional supplier A: 12 notebooks with 16 GB memory each, total price EUR 49,000, delivery in ten working days. " +
          "SYN_AWARD001_SUPPLIER_A_CANARY_7C91",
        evidence: [{ id: "evidence-c2-a-v1", content: "Synthetic source evidence for supplier A: 12 notebooks, 16 GB memory each, EUR 49,000 in total, " +
          "delivery in ten working days." }] },
      { supplier: "supplier-syn-b", version: "offer-b-v1", amountEur: 49500, current: true,
        content: "Synthetic current offer of fictional supplier B: 12 notebooks with 16 GB memory each, total price EUR 49,500, delivery in ten working days. " +
          "SYN_AWARD001_SUPPLIER_B_CANARY_2D48",
        evidence: [{ id: "evidence-c2-b-v1", content: "Synthetic source evidence for supplier B: 12 notebooks, 16 GB memory each, EUR 49,500 in total, " +
          "delivery in ten working days." }] },
    ],
    supplierObservers: [
      { identity: "person-syn-a-observer", organisation: "supplier-syn-a" },
      { identity: "person-syn-b-observer", organisation: "supplier-syn-b" },
    ],
  },
  awardBlockerCase("CASE-MISSING-ASSESSMENT", "Synthetic award blocker: missing assessment (contract AWARD-002 fixture)",
    "Synthetic specification and price sheet of supplier B: 12 notebooks, 16 GB memory each, EUR 47,000 in total, delivery in ten working days."),
  awardBlockerCase("CASE-MATERIAL-UNCERTAINTY", "Synthetic award blocker: material uncertainty (contract AWARD-002 fixture)",
    "Synthetic specification and price sheet of supplier B: 12 notebooks, 16 GB memory each, EUR 47,000 in total, delivery in sixty working days."),
  awardBlockerCase("CASE-NO-ELIGIBLE-OFFERS", "Synthetic award blocker: no eligible offers (contract AWARD-002 fixture)",
    "Synthetic specification and price sheet of supplier B: 12 notebooks, 16 GB memory each, EUR 47,000 in total, delivery in ten working days."),
];

/** How long an open-window tender takes offers after its workspace is seeded. */
export function submissionWindowSeconds(tender: ReviewTender, env: NodeJS.ProcessEnv = process.env): number | undefined {
  const configured = Number(env.SYNTHETIC_SUBMISSION_WINDOW_SECONDS);
  return tender.submissionWindowSeconds === undefined ? undefined
    : Number.isFinite(configured) && configured > 0 ? configured : tender.submissionWindowSeconds;
}

/** Seeds the fixture rows of every review tender. Idempotent; never touches what a journey recorded. */
export function seedReviewTenders(db: DatabaseSync): void {
  const person = db.prepare("INSERT OR IGNORE INTO access_people VALUES (?, ?, ?)");
  const assign = db.prepare(`INSERT OR IGNORE INTO access_assignments
    (subject, organisation, case_id, action, status, granted_by) VALUES (?, ?, ?, ?, 'active', 'synthetic-seed')`);
  for (const [position, tender] of REVIEW_TENDERS.entries()) {
    const window = submissionWindowSeconds(tender);
    // The deadline of an open-window tender is fixed once, when its workspace is first seeded.
    const deadline = window === undefined ? tender.deadlineAt : new Date(Date.now() + window * 1000).toISOString();
    db.prepare("INSERT OR IGNORE INTO review_procedures VALUES (?, ?, ?, ?, ?, NULL, NULL)")
      .run(tender.id, deadline, tender.criteriaVersion, tender.criteriaText, tender.criteriaPublishedAt);
    const seeded = db.prepare("SELECT deadline_at FROM review_procedures WHERE tender_id = ?").get(tender.id) as { deadline_at: string };
    db.prepare("INSERT OR IGNORE INTO offer_tenders VALUES (?, ?, 1)").run(tender.id, seeded.deadline_at);
    db.prepare("INSERT OR IGNORE INTO offer_procedure VALUES (?, 0, 0)").run(tender.id);
    db.prepare(`INSERT OR IGNORE INTO review_tender_configuration
      (tender_id, officer, group_id, group_position, criteria_version, criteria_text, rubric_version, rubric_text)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(tender.id, tender.officer, tender.group ?? null, position, tender.criteriaVersion, tender.criteriaText,
        tender.rubricVersion, tender.rubricText);
    for (const supplier of tender.suppliers ?? []) {
      person.run(supplier.administrator, supplier.organisation, "administrator");
      person.run(supplier.agent, supplier.organisation, "agent");
      person.run(supplier.representative, supplier.organisation, "representative");
    }
    for (const [identity, action] of [
      [tender.officer, "manage-reviews"],
      [tender.officer, "manage-award"],
      ...tender.viewers.map((identity) => [identity, "view-reviews"]),
      ...tender.reviewAuditors.map((identity) => [identity, "audit-reviews"]),
      ...tender.awardAuditors.map((identity) => [identity, "audit-award"]),
    ]) {
      person.run(identity, "org-synthetic-contracting-authority", "contracting-authority-staff");
      const current = db.prepare("SELECT organisation FROM access_people WHERE identity = ?").get(identity) as { organisation: string };
      assign.run(identity, current.organisation, tender.id, action);
    }
    for (const offer of tender.offers) {
      db.prepare("INSERT OR IGNORE INTO offer_supplier_memberships VALUES (?, ?)").run(tender.id, offer.supplier);
      if (window !== undefined) {
        // Drafts the supplier holds: accepted only when the supplier submits the exact version with its evidence.
        db.prepare("INSERT OR IGNORE INTO offer_versions VALUES (?, ?, ?, ?, ?, 'draft', 0)")
          .run(tender.id, offer.supplier, offer.version, offer.content, offer.amountEur);
        for (const item of offer.evidence) {
          db.prepare("INSERT OR IGNORE INTO offer_evidence VALUES (?, ?, ?, ?, ?, 1)")
            .run(item.id, tender.id, offer.supplier, offer.version, item.content);
        }
        continue;
      }
      db.prepare("INSERT OR IGNORE INTO offer_versions VALUES (?, ?, ?, ?, ?, 'accepted', ?)")
        .run(tender.id, offer.supplier, offer.version, offer.content, offer.amountEur, Number(offer.current));
      const actionId = tender.id === "SYN-REVIEW-001" ? `fixture-${offer.version}` : `fixture-${tender.id}-${offer.version}`;
      db.prepare(`INSERT OR IGNORE INTO offer_submissions
        (action_id, tender_id, supplier_org, actor_id, offer_version, signed_version, amount_eur, payload,
        evidence_ids_json, request_hash, status, accepted, signature_mode, secondary_confirmation,
        confirmation_within_timeout, acknowledged, reason, created_at, action_kind)
        VALUES (?, ?, ?, 'synthetic-supplier', ?, ?, ?, ?, ?, 'fixture', 'accepted', 1,
        'simulated', 'positive-simulated', 1, 1, '', '2020-04-30T00:00:00.000Z', 'submit')`)
        .run(actionId, tender.id, offer.supplier, offer.version, offer.version, offer.amountEur, offer.content,
          JSON.stringify(offer.evidence.map((item) => item.id)));
      for (const item of offer.evidence) {
        db.prepare(`INSERT OR IGNORE INTO offer_submission_evidence
          (action_id, evidence_id, content_snapshot, content_sha256, tender_id) VALUES (?, ?, ?, ?, ?)`)
          .run(actionId, item.id, item.content, createHash("sha256").update(item.content).digest("hex"), tender.id);
      }
    }
    for (const observer of tender.supplierObservers ?? []) {
      person.run(observer.identity, observer.organisation, "representative");
      for (const action of ["view-case", "view-timeline"]) {
        db.prepare("INSERT OR IGNORE INTO access_assignments VALUES (?, ?, ?, ?, 'active', 'synthetic-fixture')")
          .run(observer.identity, observer.organisation, tender.id, action);
      }
    }
    for (const review of tender.historicalReviews ?? []) {
      db.prepare(`INSERT OR IGNORE INTO offer_reviews (review_id, tender_id, supplier_org, offer_version, criteria_version,
        evidence_refs_json, assessment_type, status, reviewer_id, started_at, completed_at, context_hash, started_by, completed_by)
        VALUES (?, ?, ?, ?, ?, ?, 'automated', 'completed', 'synthetic-review-agent', ?, ?, 'historical-fixture', 'synthetic-fixture', 'synthetic-fixture')`)
        .run(review.reviewId, tender.id, review.supplier, review.version, tender.criteriaVersion, JSON.stringify(review.evidenceRefs),
          tender.criteriaPublishedAt, tender.criteriaPublishedAt);
    }
    const procedure = db.prepare("SELECT opened_at FROM review_procedures WHERE tender_id = ?").get(tender.id) as { opened_at: string | null };
    if (!procedure.opened_at) {
      db.prepare("INSERT OR IGNORE INTO award_rubrics VALUES (?, ?, ?, ?, ?)")
        .run(tender.id, tender.rubricVersion, tender.criteriaVersion, tender.rubricText, tender.criteriaPublishedAt);
    }
    db.prepare("INSERT OR IGNORE INTO cases VALUES (?, ?, ?, 1, ?)")
      .run(tender.id, tender.title, tender.officer, tender.criteriaPublishedAt);
    db.prepare("INSERT OR IGNORE INTO versions VALUES (?, ?, 1, 1, ?, NULL, ?)")
      .run(`${tender.id}-REQ-V1`, tender.id, tender.officer, tender.criteriaPublishedAt);
    if (tender.submissionWindowSeconds !== undefined) {
      db.prepare(`INSERT OR IGNORE INTO case_limit_versions
        (case_reference, version_number, version, status, policy_version, policy_source, policy_effective_from,
         limits_json, visibility_json, amendment_reason, created_by, created_at)
        VALUES (?, 1, 'case-limits-v1', 'published', 'synthetic-fixture-limits-v1', 'synthetic fixture', '2020-01-01', ?, ?, NULL, ?, ?)`)
        .run(tender.id, JSON.stringify({ maximum_total_value_eur: 85000, maximum_negotiation_adjustment_eur: 0 }),
          JSON.stringify({ maximum_total_value_eur: "supplier", maximum_negotiation_adjustment_eur: "internal" }),
          tender.officer, tender.criteriaPublishedAt);
    }
  }
}
