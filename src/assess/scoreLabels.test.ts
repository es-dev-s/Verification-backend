import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assessExtractedSubjects } from "./assessCase.js";
import {
  confidenceBand,
  confidenceBandRank,
  determinationFor,
  determinationRank,
  labelsFromFinalScore,
  SCORE_LABEL_THRESHOLDS,
} from "./scoreLabels.js";
import type { ExtractedSubjectRow } from "./schemas.js";
import type { QualificationInfo } from "./qualificationCheck.js";

function row(name: string): ExtractedSubjectRow {
  return {
    name,
    code: null,
    credits: null,
    grade: null,
    yearOrSemester: null,
    qualification: "bachelor",
    sourceSnippet: null,
    isRepeat: false,
  };
}

const BARINDER_ROWS = [
  "Engineering Mathematics I",
  "Engineering Physics",
  "Engineering Drawing",
  "Circuit Theory",
  "Power Systems",
  "Electrical Machines",
  "Electronics Devices",
  "Control Systems",
  "Final Year Project",
].map(row);

describe("scoreLabels (Bug D)", () => {
  it("thresholds: ≥78 high/verified, ≥52 medium/conditional, ≥35 low/not_verified", () => {
    assert.equal(SCORE_LABEL_THRESHOLDS.high, 78);
    assert.equal(SCORE_LABEL_THRESHOLDS.medium, 52);
    assert.equal(SCORE_LABEL_THRESHOLDS.low, 35);
    assert.equal(confidenceBand(78), "high");
    assert.equal(confidenceBand(77.9), "medium");
    assert.equal(confidenceBand(52), "medium");
    assert.equal(confidenceBand(51.9), "low");
    assert.equal(confidenceBand(35), "low");
    assert.equal(confidenceBand(34.9), null);
    assert.equal(determinationFor(78), "verified_no_risk");
    assert.equal(determinationFor(70.5), "conditional");
    assert.equal(determinationFor(69.5), "conditional");
    assert.equal(determinationFor(40), "not_verified");
    assert.equal(determinationFor(10), "no_match");
  });

  it("monotonic: for scores a > b, band(a) ≥ band(b) and determination(a) ≥ determination(b)", () => {
    const scores = [96, 78, 70.5, 69.5, 52, 40, 35, 20, 0];
    for (let i = 0; i < scores.length; i++) {
      for (let j = i + 1; j < scores.length; j++) {
        const a = scores[i]!;
        const b = scores[j]!;
        assert.ok(a > b);
        assert.ok(
          confidenceBandRank(confidenceBand(a)) >= confidenceBandRank(confidenceBand(b)),
          `band ${a} vs ${b}`,
        );
        assert.ok(
          determinationRank(determinationFor(a)) >= determinationRank(determinationFor(b)),
          `determination ${a} vs ${b}`,
        );
      }
    }
  });

  it("Barinder-style: Electrical 70.5% band ≥ Electronics 69.5% (same function)", () => {
    const electrical = labelsFromFinalScore(70.5);
    const electronics = labelsFromFinalScore(69.5);
    assert.equal(electrical.confidence, "medium");
    assert.equal(electronics.confidence, "medium");
    assert.equal(electrical.determination, "conditional");
    assert.equal(electronics.determination, "conditional");
    assert.ok(confidenceBandRank(electrical.confidence) >= confidenceBandRank(electronics.confidence));
    assert.ok(
      determinationRank(electrical.determination) >= determinationRank(electronics.determination),
    );
  });

  it("capstone missing may only downgrade verified → conditional", () => {
    const open = labelsFromFinalScore(80);
    assert.equal(open.determination, "verified_no_risk");
    const gated = labelsFromFinalScore(80, { capstoneMissing: true });
    assert.equal(gated.determination, "conditional");
    assert.ok(gated.determinationDowngradeReasons.some((r) => /capstone/i.test(r)));
    // Already conditional: no upgrade path from score
    const mid = labelsFromFinalScore(70, { capstoneMissing: true });
    assert.equal(mid.determination, "conditional");
  });

  it("Electrical field assessment: all PE cards share score-derived labels (monotonic)", () => {
    const quals: QualificationInfo[] = [
      {
        level: "bachelor",
        title: "Bachelor of Engineering (Electrical)",
        fieldOfStudy: "Electrical",
        fieldOfStudyId: "electrical",
        countedYearsOverride: 4,
      },
    ];
    const res = assessExtractedSubjects(BARINDER_ROWS, { qualifications: quals });
    const pe = (res.candidates ?? []).filter((c) => c.track === "professional_engineer");
    assert.ok(pe.length >= 2, "need ≥2 PE cards");
    const electrical = pe.find((c) => c.anzscoCode.replace(/\s+/g, "") === "233311");
    const electronics = pe.find((c) => c.anzscoCode.replace(/\s+/g, "") === "233411");
    assert.ok(electrical && electronics);
    // Same shared function as the cards use after penalty.
    for (const c of pe) {
      const labels = labelsFromFinalScore(c.confidenceScore ?? 0, {
        capstoneMissing: (c.capstoneApplies ?? true) && c.tier3GateMet === false,
        qualificationCapped: Boolean(c.qualificationCapped),
      });
      assert.equal(
        c.confidence,
        labels.confidence,
        `${c.title} ${c.confidenceScore}% should be ${labels.confidence}, got ${c.confidence}`,
      );
      assert.equal(c.determination, labels.determination);
    }
    assert.ok(
      (electrical!.confidenceScore ?? 0) > (electronics!.confidenceScore ?? 0),
    );
    assert.ok(
      confidenceBandRank(electrical!.confidence) >= confidenceBandRank(electronics!.confidence),
    );
    assert.ok(
      determinationRank(electrical!.determination) >= determinationRank(electronics!.determination),
    );
  });
});
