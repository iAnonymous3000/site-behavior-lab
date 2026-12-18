import assert from "node:assert/strict";
import test from "node:test";
import { rehearseConsent, scoreConsentRehearsal, syntheticConsentCases } from "../research/v3-fieldwork/consent-rehearsal";

test("the offline consent rehearsal retains all twelve cases in seven exclusive outcomes", () => {
  const result = rehearseConsent();
  assert.deepEqual(result, {
    synthetic: true, total: 12,
    counts: {
      truePositive: 3, falsePositive: 1, trueNegative: 2, falseNegative: 2,
      unknownPredictionOnly: 2, unknownReferenceOnly: 1, bothUnknown: 1
    }
  });
  assert.equal(Object.values(result.counts).reduce((sum, n) => sum + n, 0), 12);
  const { visits, references } = syntheticConsentCases();
  assert.deepEqual(scoreConsentRehearsal(visits, references.reverse()), result);
});

test("labels resolve independently of the prediction, including a blind uncertain tiebreak", () => {
  const { visits, references } = syntheticConsentCases();
  const original = rehearseConsent().counts;
  references[1].tiebreaker = "uncertain";
  assert.deepEqual(scoreConsentRehearsal(visits, references).counts, {
    ...original, truePositive: 2, unknownReferenceOnly: 2
  });
  references[1].tiebreaker = "absent";
  assert.deepEqual(scoreConsentRehearsal(visits, references).counts, {
    ...original, truePositive: 2, falsePositive: 2
  });
  Object.assign(references[1], { tiebreaker: "invalid" });
  assert.throws(() => scoreConsentRehearsal(visits, references), /tri-state/);
});

test("a platform alone does not predict visibility, and missing evidence cannot predict absence", () => {
  const { visits, references } = syntheticConsentCases();
  const arm = visits[8].report!.leadArm;
  assert.equal(arm.consent.banner.cmp, "OneTrust");
  arm.consent.banner.detected = true;
  assert.equal(scoreConsentRehearsal(visits, references).counts.falsePositive, 2);
  arm.consent.banner.detected = false;
  const expected = { ...rehearseConsent().counts, trueNegative: 1, unknownPredictionOnly: 3 };
  arm.loadOutcome = "timeout";
  assert.deepEqual(scoreConsentRehearsal(visits, references).counts, expected);
  arm.loadOutcome = "ok";
  arm.probes.consent = { status: "complete", omittedCount: 1 };
  assert.deepEqual(scoreConsentRehearsal(visits, references).counts, expected);
  arm.probes.consent = { status: "complete" };
  arm.phases = arm.phases.filter(phase => phase.name !== "consent-choice");
  assert.deepEqual(scoreConsentRehearsal(visits, references).counts, expected);
  visits[8].report = null;
  assert.deepEqual(scoreConsentRehearsal(visits, references).counts, expected);
});

test("reject substitutions, invalid reports, missing slots and duplicate rows", () => {
  const { visits, references } = syntheticConsentCases();
  const score = () => scoreConsentRehearsal(visits, references);
  assert.throws(() => scoreConsentRehearsal(visits.slice(1), references), /twelve/);
  assert.throws(() => scoreConsentRehearsal(visits, [...references.slice(1), references[1]]), /twelve/);
  const original = visits[0].report!;
  visits[0].report = visits[1].report;
  assert.throws(score, /mismatched/);
  visits[0].report = original;
  original.reportId = visits[1].report!.reportId;
  assert.throws(score, /mismatched/);
  original.reportId = "20261126-" + "9".repeat(32);
  original.provenance.locale = "fr-FR";
  assert.throws(score, /conditions/);
  original.provenance.locale = "en-US";
  Object.assign(original.leadArm.consent.banner, { detected: null });
  assert.throws(score, /Invalid/);
});
