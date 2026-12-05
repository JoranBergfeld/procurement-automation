import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateEstonianChecks, estonianRuleset } from "../../src/eforms/estonian-checks.ts";

// Expected outcomes are taken from the statutory figures recorded in docs/research/eforms-publication.md §2.1.
const open = { procedure: "open", contractNature: "supplies", thresholdOrVoluntaryTedFlag: true, dispatchDate: "2026-12-01", reducedDeadlineBasis: false };
const day = (offset) => new Date(Date.UTC(2026, 11, 1 + offset)).toISOString().slice(0, 10);
const status = (facts, id) => evaluateEstonianChecks(facts).find((check) => check.id === id)?.status;

test("RHS § 45(6): the threshold or voluntary-transmission marking must be explicit", () => {
  const id = "EE-RHS-45-6-THRESHOLD-MARKING";
  assert.equal(status({ ...open, tenderDeadline: day(45) }, id), "pass");
  assert.equal(status({ ...open, thresholdOrVoluntaryTedFlag: false, tenderDeadline: day(45) }, id), "pass");
  assert.equal(status({ ...open, thresholdOrVoluntaryTedFlag: undefined, tenderDeadline: day(45) }, id), "inconclusive");
});

test("RHS § 125: a simple-procurement deadline is at least 15 days for supplies or services and 25 days for works", () => {
  const id = "EE-RHS-125-SIMPLE-PROCUREMENT-DEADLINE";
  const simple = { ...open, procedure: "simple-procurement" };
  assert.equal(status({ ...simple, tenderDeadline: day(14) }, id), "failed");
  assert.equal(status({ ...simple, tenderDeadline: day(15) }, id), "pass");
  assert.equal(status({ ...simple, contractNature: "services", tenderDeadline: day(15) }, id), "pass");
  assert.equal(status({ ...simple, contractNature: "works", tenderDeadline: day(24) }, id), "failed");
  assert.equal(status({ ...simple, contractNature: "works", tenderDeadline: day(25) }, id), "pass");
  assert.equal(status({ ...simple, contractNature: undefined, tenderDeadline: day(25) }, id), "inconclusive");
  assert.equal(status({ ...open, tenderDeadline: day(45) }, id), "not-applicable");
});

test("RHS § 93: an open-procedure deadline is decided only where every listed statutory minimum agrees", () => {
  const id = "EE-RHS-93-OPEN-PROCEDURE-DEADLINE";
  assert.equal(status({ ...open, tenderDeadline: day(29) }, id), "failed");
  assert.equal(status({ ...open, tenderDeadline: day(30) }, id), "inconclusive");
  assert.equal(status({ ...open, tenderDeadline: day(44) }, id), "inconclusive");
  assert.equal(status({ ...open, tenderDeadline: day(45) }, id), "pass");
  const reduced = { ...open, reducedDeadlineBasis: true };
  assert.equal(status({ ...reduced, tenderDeadline: day(14) }, id), "failed");
  assert.equal(status({ ...reduced, tenderDeadline: day(15) }, id), "inconclusive");
  assert.equal(status({ ...reduced, tenderDeadline: day(25) }, id), "pass");
  assert.equal(status({ ...open, tenderDeadline: undefined }, id), "inconclusive");
  assert.equal(status({ ...open, reducedDeadlineBasis: undefined, tenderDeadline: day(45) }, id), "inconclusive");
});

test("a procedure type without an encoded deadline rule is inconclusive, never a pass", () => {
  for (const procedure of ["restricted", undefined]) {
    const checks = evaluateEstonianChecks({ ...open, procedure, tenderDeadline: day(60) });
    const missing = checks.find((check) => check.id === "EE-RHS-DEADLINE-RULE-NOT-ENCODED");
    assert.equal(missing.status, "inconclusive");
    assert.equal(checks.some((check) => /DEADLINE/.test(check.id) && check.status === "pass"), false);
  }
});

test("every Estonian check cites its statutory provision, and the ruleset names its unreviewed source", () => {
  for (const check of evaluateEstonianChecks({ ...open, tenderDeadline: day(45) })) assert.match(check.source, /RHS §/);
  assert.match(estonianRuleset.law, /RT I, 03\.07\.2026, 7/);
  assert.equal(estonianRuleset.research, "docs/research/eforms-publication.md");
  assert.equal(estonianRuleset.legal_review, "not performed");
});
