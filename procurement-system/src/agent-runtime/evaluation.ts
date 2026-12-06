import type { AgentDefinition } from "./runtime.ts";

export type EvaluationInput = {
  offerVersion: string;
  criteriaVersion: string;
  publishedCriteria: string;
  /** The published award rubric the advisory flag and scores refer to. */
  publishedRubric: string;
  offerContent: string;
  amountEur: number;
  evidence: { evidenceId: string; content: string }[];
};

export type EvaluationAssessment = {
  offerVersion: string;
  criteriaVersion: string;
  assessment: "completed" | "uncertain";
  findings: { criterion: string; rationale: string; evidenceRefs: string[] }[];
  uncertainties: string[];
  /** Advice on rubric criterion C1. A human determines eligibility; this flag never excludes a supplier. */
  advisoryEligibility: "eligible" | "ineligible" | "unresolved";
  /** Advice on each scored rubric criterion. A human records the score; these never change a human score. */
  advisoryScores: { criterion: "C2"; score: number }[];
};

const text = { type: "string", minLength: 1, maxLength: 2000 };
const refs = { type: "array", minItems: 1, maxItems: 100, items: text };

export const evaluationAgent: AgentDefinition<EvaluationInput, EvaluationAssessment> = {
  agentId: "evaluation",
  agentVersion: "evaluation@1.1.1",
  instructions: "Assess only the single current offer against the published specification and price criteria. " +
    "Cite supplied evidence IDs for each finding. Report missing evidence and material uncertainties. " +
    "Do not decide eligibility, exclude a supplier, change criteria, negotiate or award. " +
    "A completed assessment means a review is ready for human inspection, not that the supplier is eligible. " +
    // The validator rejects a completed assessment that lists an uncertainty; the model has to be told that rule.
    "Set assessment to \"uncertain\" whenever you list any uncertainty, and to \"completed\" only when uncertainties is an empty list. " +
    "List an uncertainty only when it is material to this assessment, that is, when it could change the assessment; " +
    "an uncertain assessment goes to the officer for a manual review. " +
    "Also give advice on the published rubric: advisoryEligibility is your advisory view on criterion C1 (eligible, ineligible, or " +
    "unresolved when the evidence does not settle it) and advisoryScores holds one advisory integer score from 0 to 5 for criterion C2. " +
    "Both are advice for the officer only: they are kept as your original output next to the officer's own assessment and never " +
    "exclude a supplier or set a score. Respond with JSON only.",
  permittedActions: ["propose-offer-assessment"],
  outputSchema: {
    type: "object", additionalProperties: false,
    required: ["offerVersion", "criteriaVersion", "assessment", "findings", "uncertainties", "advisoryEligibility", "advisoryScores"],
    properties: {
      offerVersion: text, criteriaVersion: text, assessment: { type: "string", enum: ["completed", "uncertain"] },
      findings: {
        type: "array", minItems: 1, maxItems: 100,
        items: {
          type: "object", additionalProperties: false, required: ["criterion", "rationale", "evidenceRefs"],
          properties: { criterion: { type: "string", const: "specification-and-price" }, rationale: text, evidenceRefs: refs },
        },
      },
      uncertainties: { type: "array", maxItems: 100, items: text },
      advisoryEligibility: { type: "string", enum: ["eligible", "ineligible", "unresolved"] },
      advisoryScores: {
        type: "array", minItems: 1, maxItems: 1,
        items: {
          type: "object", additionalProperties: false, required: ["criterion", "score"],
          properties: { criterion: { type: "string", const: "C2" }, score: { type: "integer", minimum: 0, maximum: 5 } },
        },
      },
    },
  },
  renderInput: (input) => JSON.stringify(input),
  validateOutput: (output, input) => {
    const problems: string[] = [];
    if (output.offerVersion !== input.offerVersion || output.criteriaVersion !== input.criteriaVersion) {
      problems.push("assessment must reference the exact current offer and published criteria");
    }
    if (output.findings.some((finding) => !finding.rationale.trim() ||
      finding.evidenceRefs.some((ref) => !input.evidence.some((e) => e.evidenceId === ref)))) {
      problems.push("findings require a rationale and evidence from this supplier's current offer");
    }
    if (output.assessment === "completed" && output.uncertainties.length) {
      problems.push("material uncertainties cannot produce a completed assessment");
    }
    if (output.assessment === "uncertain" && (!output.uncertainties.length || output.uncertainties.some((u) => !u.trim()))) {
      problems.push("an uncertain assessment requires an actionable uncertainty");
    }
    return problems;
  },
  proposeActions: (output) => [{ action: "propose-offer-assessment", summary: "Advisory current-offer assessment", payload: output }],
};

export type ComparisonOffer = {
  supplierOrganisation: string;
  offerVersion: string;
  score: number;
  rationale: string;
  evidenceRefs: string[];
};

export type ComparisonInput = {
  comparisonId: string;
  criteriaVersion: string;
  publishedCriteria: string;
  publishedRubric: string;
  offers: ComparisonOffer[];
};

export type ComparisonRationale = {
  comparisonId: string;
  criteriaVersion: string;
  offers: ComparisonOffer[];
  uncertainties: string[];
};

export const evaluationComparisonAgent: AgentDefinition<ComparisonInput, ComparisonRationale> = {
  agentId: evaluationAgent.agentId,
  agentVersion: evaluationAgent.agentVersion,
  instructions: "Explain the comparison of the supplied human-evaluated eligible current offers against the published criteria. " +
    "The deterministic comparison and human scores are the reference: copy the exact offer versions, scores and evidence IDs. " +
    "Every entry of offers has exactly the fields supplierOrganisation, offerVersion, score, rationale and evidenceRefs. evidenceRefs is the " +
    "list of evidence IDs supplied for that offer, copied unchanged; naming them in the rationale is not enough. " +
    "Do not decide eligibility, change scores or rankings, omit an eligible offer, negotiate or award. " +
    "Only supply advisory rationales and material uncertainties for human review. Respond with JSON only.",
  permittedActions: ["propose-comparison-rationale"],
  outputSchema: {
    type: "object", additionalProperties: false, required: ["comparisonId", "criteriaVersion", "offers", "uncertainties"],
    properties: {
      comparisonId: text, criteriaVersion: text,
      offers: {
        type: "array", minItems: 1, maxItems: 100,
        items: {
          type: "object", additionalProperties: false,
          required: ["supplierOrganisation", "offerVersion", "score", "rationale", "evidenceRefs"],
          properties: { supplierOrganisation: text, offerVersion: text, score: { type: "integer", minimum: 0, maximum: 5 },
            rationale: text, evidenceRefs: refs },
        },
      },
      uncertainties: { type: "array", maxItems: 100, items: text },
    },
  },
  renderInput: (input) => JSON.stringify(input),
  validateOutput: (output, input) => {
    const problems: string[] = [];
    if (output.comparisonId !== input.comparisonId || output.criteriaVersion !== input.criteriaVersion) {
      problems.push("rationale must reference the exact current comparison and published criteria");
    }
    if (output.offers.length !== input.offers.length || new Set(output.offers.map((o) => o.supplierOrganisation)).size !== input.offers.length ||
      output.offers.some((offer) => {
        const reference = input.offers.find((o) => o.supplierOrganisation === offer.supplierOrganisation);
        return !reference || offer.offerVersion !== reference.offerVersion || offer.score !== reference.score ||
          !offer.rationale.trim() || JSON.stringify([...offer.evidenceRefs].sort()) !== JSON.stringify([...reference.evidenceRefs].sort());
      })) problems.push("rationale must cover every eligible current offer without changing the deterministic reference");
    if (output.uncertainties.some((u) => !u.trim())) problems.push("uncertainties must be actionable");
    return problems;
  },
  proposeActions: (output) => [{ action: "propose-comparison-rationale", summary: "Advisory comparison rationale", payload: output }],
};
