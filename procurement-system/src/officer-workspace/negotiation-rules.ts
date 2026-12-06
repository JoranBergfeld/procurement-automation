// Research-backed synthetic rules, not a legal opinion or an authorisation to negotiate.
// The live workspace consumes this version on the basis of documented assumptions made in lieu of a legal review
// (docs/assumptions/negotiation-policy.md). Qualified legal review remains pending; nothing here records an approval.

export type Procedure =
  | "below-simple-threshold" | "simple-procedure" | "open-procedure" | "restricted-procedure"
  | "competitive-procedure-with-negotiation" | "competitive-dialogue" | "innovation-partnership"
  | "negotiated-procedure-without-prior-publication" | "framework-call-off"
  | "dynamic-purchasing-call-off" | "electronic-auction" | "social-special-services"
  | "utilities" | "defence" | "concessions";
export type ContractKind = "supplies" | "services" | "works";
export type ValueBand = "below-simple" | "simple" | "international";
type Disposition = "synthetic-conditional" | "prohibited" | "pending-review";

type ProcedureRule = {
  disposition: Disposition;
  source: string;
  eligibility: string;
  advanceDisclosure: string;
  terms: string;
  participants: string;
  rounds: string;
  finalOffers: string;
  equalTreatmentAndConfidentiality: string;
  periods: string;
  reason: string;
};

const commonConduct = "Equal treatment and confidentiality; do not disclose another tenderer's information or buyer limits (RHS §§ 3, 70(5)).";
const conditionalTerms = "Published commercial terms, including price; exclude minimum requirements and award criteria.";
const finalOffers = "No negotiation of final offers.";

export const negotiationRules = {
  version: "RHS-2026-11-v1",
  legalText: "https://www.riigiteataja.ee/akt/103072026007",
  thresholdsSource: "RHS §§ 14–15; Commission Delegated Regulation (EU) 2025/2152, Article 1",
  validFrom: "2026-11-01",
  validThrough: "2026-12-31",
  legalReview: "pending",
  simpleTenderDays: { supplies: 15, services: 15, works: 25 },
  simpleStandstillWorkingDays: 7,
  procedures: {
    "below-simple-threshold": {
      disposition: "pending-review", source: "RHS §§ 3, 9, 14–15",
      eligibility: "Below simple threshold; supplies, services or works. Voluntary statutory procedures need separate assessment.",
      advanceDisclosure: "Check buyer rules and applicable transparency obligations.",
      terms: "Commercial terms, including price, subject to buyer rules and legal review.",
      participants: "Check buyer rules and applicable equal-treatment obligations.",
      rounds: "Check buyer rules.", finalOffers: "Check case documents and buyer rules.",
      equalTreatmentAndConfidentiality: commonConduct, periods: "Check buyer rules and case documents.",
      reason: "Applicable principles, buyer rules and agent authority need qualified review.",
    },
    "simple-procedure": {
      disposition: "synthetic-conditional", source: "RHS § 125(4), (6), (9); §§ 70–71 by analogy",
      eligibility: "Simple band for supplies, services or works; other categories require separate review.",
      advanceDisclosure: "Published documents must state the possibility and conditions.",
      terms: conditionalTerms, participants: "Every eligible tenderer receives the same position.",
      rounds: "Stages and conditions must be stated in the documents.", finalOffers,
      equalTreatmentAndConfidentiality: commonConduct,
      periods: "At least 15 days for supplies/services, 25 for works; separate seven-working-day standstill. Counting and transition require review.",
      reason: "Only the existing synthetic policy is conditionally permitted; owner ratification and legal review are pending.",
    },
    "open-procedure": {
      disposition: "prohibited", source: "RHS § 52(4)",
      eligibility: "Applicable statutory procedure and value must be verified.", advanceDisclosure: "Not applicable to negotiation.",
      terms: "Negotiation prohibited.", participants: "None.", rounds: "None.", finalOffers: "Not negotiable.",
      equalTreatmentAndConfidentiality: commonConduct, periods: "Applicable tender periods require separate verification.",
      reason: "Negotiation is prohibited in the open procedure.",
    },
    "restricted-procedure": {
      disposition: "prohibited", source: "RHS § 56(2)",
      eligibility: "Applicable statutory procedure and value must be verified.", advanceDisclosure: "Not applicable to negotiation.",
      terms: "Negotiation prohibited.", participants: "None.", rounds: "None.", finalOffers: "Not negotiable.",
      equalTreatmentAndConfidentiality: commonConduct, periods: "Applicable tender periods require separate verification.",
      reason: "Negotiation is prohibited in the restricted procedure.",
    },
    "competitive-procedure-with-negotiation": {
      disposition: "pending-review", source: "RHS §§ 48(3), 67–71, 77",
      eligibility: "Check value, contract kind and applicable statutory ground.",
      advanceDisclosure: "Publish the negotiation procedure, stages and minimum requirements.",
      terms: conditionalTerms, participants: "Eligible tenderers remaining in the procedure; check conformity and statutory exceptions.",
      rounds: "Staged reductions only on disclosed conditions.", finalOffers,
      equalTreatmentAndConfidentiality: commonConduct, periods: "RHS § 94; case-specific counting and exceptions require review.",
      reason: "Ground, tender conformity, periods and agent authority require qualified review.",
    },
    "competitive-dialogue": {
      disposition: "pending-review", source: "RHS §§ 48(3), 63–66",
      eligibility: "Check value, contract kind and statutory ground.", advanceDisclosure: "Check published dialogue rules.",
      terms: "Dialogue concerns solutions; post-selection clarification is restricted against substantial changes.",
      participants: "Selected participants; after selection only the successful tenderer for permitted clarification.",
      rounds: "Dialogue stages need case-specific review.", finalOffers: "Post-selection clarification only, subject to § 66(4).",
      equalTreatmentAndConfidentiality: commonConduct, periods: "RHS § 94; case-specific counting requires review.",
      reason: "Dialogue scope and agent authority require qualified review.",
    },
    "innovation-partnership": {
      disposition: "pending-review", source: "RHS §§ 48(2), 57–62",
      eligibility: "Innovative need and contract kind require a documented statutory ground.",
      advanceDisclosure: "Check published partnership and stage conditions.", terms: conditionalTerms,
      participants: "Eligible tenderers remaining in the procedure.", rounds: "Staged negotiation under published conditions.",
      finalOffers, equalTreatmentAndConfidentiality: commonConduct, periods: "Applicable statutory periods require review.",
      reason: "Innovative-need ground, procedure and agent authority require qualified review.",
    },
    "negotiated-procedure-without-prior-publication": {
      disposition: "pending-review", source: "RHS §§ 49–50, 72",
      eligibility: "Exceptional documented statutory ground; conditions differ by supplies, services and works.",
      advanceDisclosure: "Check the applicable ground and invitation requirements.", terms: "Contract terms, subject to the applicable ground.",
      participants: "Invited operators under the applicable ground.", rounds: "Case-specific; review required.",
      finalOffers: "Check applicable statutory and document conditions.", equalTreatmentAndConfidentiality: commonConduct,
      periods: "Case-specific statutory periods and urgency require review.",
      reason: "Exceptional ground and agent authority require qualified review.",
    },
    "framework-call-off": {
      disposition: "prohibited", source: "RHS § 30(1), (3), (7), (9), §§ 36–38",
      eligibility: "Check framework parties, terms and call-off mechanism.",
      advanceDisclosure: "Mini-competition uses predefined framework terms.",
      terms: "No bargaining; predefined terms only. Supplementation under § 30(3) requires separate review.",
      participants: "Mini-competition invites all capable framework parties.",
      rounds: "One sealed written round; an electronic auction is a separate mechanism, not negotiation.",
      finalOffers: "No subsequent negotiation.", equalTreatmentAndConfidentiality: commonConduct,
      periods: "Reasonable common deadline; applicable standstill requires review.",
      reason: "Framework call-offs are not a negotiation venue.",
    },
    "dynamic-purchasing-call-off": {
      disposition: "prohibited", source: "RHS §§ 35–38",
      eligibility: "Check admission and call-off conditions.", advanceDisclosure: "Apply the DPS notice and criteria.",
      terms: "No bargaining; an electronic auction is a separate mechanism.",
      participants: "Invite all admitted participants.", rounds: "One tender round, with a possible separate electronic auction.",
      finalOffers: "No subsequent negotiation.", equalTreatmentAndConfidentiality: commonConduct,
      periods: "At least 10 days, subject to the applicable conditions under § 35.",
      reason: "DPS call-offs are not a negotiation venue.",
    },
    "electronic-auction": {
      disposition: "pending-review", source: "RHS §§ 36–38",
      eligibility: "Overlay on an eligible procedure; exclude services not suitable for automated ranking.",
      advanceDisclosure: "Disclose the auction and formula.", terms: "Price or numerical criteria, not bargaining.",
      participants: "Eligible tenderers invited simultaneously.", rounds: "Automated stages under the disclosed formula.",
      finalOffers: "Auction results are not a negotiation of final offers.",
      equalTreatmentAndConfidentiality: "Simultaneous invitations and undisclosed bidder identities.",
      periods: "At least two working days after invitations under § 37(6).",
      reason: "An auction is a separate mechanism not implemented by the negotiation agent.",
    },
    "social-special-services": {
      disposition: "pending-review", source: "RHS §§ 14, 15, 126",
      eligibility: "Special thresholds and service classification require legal review.",
      advanceDisclosure: "Check § 126 and the published documents.", terms: "Not established.",
      participants: "Not established.", rounds: "Not established.", finalOffers: "Not established.",
      equalTreatmentAndConfidentiality: commonConduct, periods: "§ 126 includes a ten-day minimum subject to conditions.",
      reason: "Special-service classifications and forms were not fully analysed.",
    },
    "utilities": {
      disposition: "pending-review", source: "RHS §§ 152¹, 172–173",
      eligibility: "Utilities-specific thresholds and grounds were not analysed.", advanceDisclosure: "Not established.",
      terms: "Not established.", participants: "Not established.", rounds: "Not established.", finalOffers: "Not established.",
      equalTreatmentAndConfidentiality: "Not established.", periods: "Not established.",
      reason: "Utilities law and thresholds need qualified review.",
    },
    "defence": {
      disposition: "pending-review", source: "RHS § 14; Directive 2009/81/EC",
      eligibility: "Defence-specific thresholds and grounds were not analysed.", advanceDisclosure: "Not established.",
      terms: "Not established.", participants: "Not established.", rounds: "Not established.", finalOffers: "Not established.",
      equalTreatmentAndConfidentiality: "Not established.", periods: "Not established.",
      reason: "Defence law and thresholds need qualified review.",
    },
    "concessions": {
      disposition: "pending-review", source: "RHS § 141(6)",
      eligibility: "Concession-specific thresholds and grounds were not analysed.", advanceDisclosure: "Not established.",
      terms: "Minimum requirements and award criteria are excluded; further conditions require review.",
      participants: "Not established.", rounds: "Not established.", finalOffers: "Not established.",
      equalTreatmentAndConfidentiality: "Not established.", periods: "Not established.",
      reason: "Concessions law and thresholds need qualified review.",
    },
  } satisfies Record<Procedure, ProcedureRule>,
} as const;

export type ValueFacts = {
  procedureStart: string;
  contractKind: ContractKind;
  buyerType: "central" | "subcentral";
  estimatedValueEur: number;
};

// Estimates are net EUR. Special categories, older starts and later legal versions must be assessed separately.
export function valueBand(facts: ValueFacts): ValueBand | undefined {
  const date = facts.procedureStart;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) ||
      new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date ||
      date < negotiationRules.validFrom || date > negotiationRules.validThrough ||
      !["supplies", "services", "works"].includes(facts.contractKind) ||
      !["central", "subcentral"].includes(facts.buyerType) ||
      !Number.isSafeInteger(facts.estimatedValueEur) || facts.estimatedValueEur < 0) return undefined;
  const simple = facts.contractKind === "works" ? 100_000 : 50_000;
  const international = facts.contractKind === "works" ? 5_404_000 : facts.buyerType === "central" ? 140_000 : 216_000;
  return facts.estimatedValueEur < simple ? "below-simple" : facts.estimatedValueEur < international ? "simple" : "international";
}

export type EnvelopeTerm = {
  kind: "price" | "commercial" | "minimum-requirement" | "award-criterion" | "final-offer";
  unit: string;
  label: string;
  baseline: number;
  minimum: number;
  maximum: number;
};
export type Envelope = Record<string, EnvelopeTerm>;
export type BuyerRules = { version: string; permitsNegotiation: boolean; allowedTerms: string[]; bounds?: Record<string, { minimum: number; maximum: number }> };
export type RuleFacts = ValueFacts & {
  procedure: Procedure;
  documentsPublished: boolean;
  negotiationAnnounced: boolean;
  conditions: string;
  buyerRules: BuyerRules;
  publishedTerms: string[];
  finalOffersInvited: boolean;
  synthetic: boolean;
  tenderDeadline: string;
  calendar: { version: string; holidays: string[] };
  termDefinitions: Record<string, { kind: EnvelopeTerm["kind"]; unit: string; label: string }>;
};
export type RuleResult = { allowed: true; band: ValueBand } | { allowed: false; reason: string };

// No rule can make an unreviewed procedure, missing buyer rules or a non-synthetic case negotiable.
export function evaluateNegotiation(facts: RuleFacts): RuleResult {
  const rule: ProcedureRule | undefined = Object.hasOwn(negotiationRules.procedures, facts.procedure)
    ? negotiationRules.procedures[facts.procedure] : undefined;
  if (!rule) return { allowed: false, reason: "unknown procedure" };
  if (rule.disposition === "prohibited") return { allowed: false, reason: rule.reason };
  if (rule.disposition === "pending-review") return { allowed: false, reason: rule.reason };
  if (facts.synthetic !== true) return { allowed: false, reason: "non-synthetic data handling is not supported" };
  const band = valueBand(facts);
  if (!band) return { allowed: false, reason: "unknown value band or legal version" };
  if (band !== "simple") return { allowed: false, reason: "recorded simple procedure does not match the value band" };
  if (facts.documentsPublished !== true || facts.negotiationAnnounced !== true || !facts.conditions?.trim()) {
    return { allowed: false, reason: "published negotiation conditions are missing" };
  }
  if (!facts.buyerRules?.version?.trim() || facts.buyerRules.permitsNegotiation !== true ||
      !Array.isArray(facts.buyerRules.allowedTerms) || !Array.isArray(facts.publishedTerms)) {
    return { allowed: false, reason: "buyer rules or published terms missing or restrictive" };
  }
  if (facts.finalOffersInvited !== false) return { allowed: false, reason: "final offers may not be negotiated" };
  const earliest = minimumTenderDate(facts);
  if (!earliest || !validDate(facts.tenderDeadline) || facts.tenderDeadline < earliest) {
    return { allowed: false, reason: "tender period or calendar is missing or too short" };
  }
  return { allowed: true, band };
}

function validDate(date: string): boolean {
  return typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(`${date}T00:00:00Z`)) &&
    new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
}

function validCalendar(calendar: RuleFacts["calendar"]): boolean {
  return !!calendar && typeof calendar.version === "string" && !!calendar.version.trim() &&
    Array.isArray(calendar.holidays) && calendar.holidays.every(validDate);
}

function workingDay(date: Date, holidays: string[]): boolean {
  return date.getUTCDay() !== 0 && date.getUTCDay() !== 6 && !holidays.includes(date.toISOString().slice(0, 10));
}

// Conservative synthetic counting: exclude the event day and roll the last day forward.
// A supplied calendar and this interpretation are not a qualified legal determination.
export function minimumTenderDate(facts: ValueFacts & { calendar: RuleFacts["calendar"] }): string | undefined {
  if (!valueBand(facts) || !validCalendar(facts.calendar)) return undefined;
  const date = new Date(`${facts.procedureStart}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + negotiationRules.simpleTenderDays[facts.contractKind]);
  while (!workingDay(date, facts.calendar.holidays)) date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

export function simpleStandstillDate(notificationDate: string, calendar: RuleFacts["calendar"]): string | undefined {
  if (!validDate(notificationDate) || !validCalendar(calendar)) return undefined;
  const date = new Date(`${notificationDate}T00:00:00Z`);
  let days = 0;
  while (days < negotiationRules.simpleStandstillWorkingDays) {
    date.setUTCDate(date.getUTCDate() + 1);
    if (workingDay(date, calendar.holidays)) days++;
  }
  // Consent is held through the entire last working day.
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

export function validateEnvelope(facts: RuleFacts, envelope: Envelope, previous?: Envelope): RuleResult {
  const permission = evaluateNegotiation(facts);
  if (!permission.allowed) return permission;
  const entries = Object.entries(envelope);
  if (!entries.length) return { allowed: false, reason: "empty envelope" };
  for (const [id, term] of entries) {
    const definition = Object.hasOwn(facts.termDefinitions, id) ? facts.termDefinitions[id] : undefined;
    if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(id) || !term || !["price", "commercial"].includes(term.kind) ||
        ["minimum-requirements", "award-criteria", "final-offers"].includes(id) ||
        !definition || definition.kind !== term.kind || definition.unit !== term.unit || definition.label !== term.label ||
        !term.unit?.trim() || !term.label?.trim() || !facts.publishedTerms.includes(id) || !facts.buyerRules.allowedTerms.includes(id) ||
        ![term.baseline, term.minimum, term.maximum].every(Number.isSafeInteger) ||
        term.minimum < 0 || term.minimum > term.maximum) {
      return { allowed: false, reason: `invalid or unauthorised term: ${id}` };
    }
    const buyerBounds = facts.buyerRules.bounds?.[id];
    if (buyerBounds && (!Number.isSafeInteger(buyerBounds.minimum) || !Number.isSafeInteger(buyerBounds.maximum) ||
        term.minimum < buyerBounds.minimum || term.maximum > buyerBounds.maximum)) {
      return { allowed: false, reason: `buyer limit exceeded: ${id}` };
    }
    if (previous) {
      const old = Object.hasOwn(previous, id) ? previous[id] : undefined;
      if (!old || old.kind !== term.kind || old.unit !== term.unit || old.label !== term.label || old.baseline !== term.baseline ||
          term.minimum < old.minimum || term.maximum > old.maximum) {
        return { allowed: false, reason: `envelope amendment widens or changes term: ${id}` };
      }
    }
  }
  return permission;
}

export function evaluatePosition(facts: RuleFacts, envelope: Envelope, term: string, value: number): RuleResult {
  const result = validateEnvelope(facts, envelope);
  if (!result.allowed) return result;
  const limits = Object.hasOwn(envelope, term) ? envelope[term] : undefined;
  if (!limits || !Number.isSafeInteger(value) || value < limits.minimum || value > limits.maximum) {
    return { allowed: false, reason: "position outside case envelope" };
  }
  return result;
}
