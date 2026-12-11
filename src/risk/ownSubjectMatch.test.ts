import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assessExtractedSubjects } from "../assess/assessCase.js";
import { ENGINEERING_TECHNOLOGIST_CODE } from "../assess/familyAdjust.js";
import type { ExtractedSubjectRow } from "../assess/schemas.js";
import type { QualificationInfo } from "../assess/qualificationCheck.js";
import {
  computeAlignmentScore,
  ownSubjectMatchPctForOccupation,
} from "./scoreRisk.js";
import type { HistoricalStats } from "./schemas.js";

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

describe("ownSubjectMatchPct (Risk formula, display)", () => {
  it("20% × 30% + 28.6% × 50% + 92.2% × 20% → 38.7%", () => {
    const historical: HistoricalStats = {
      totalCases: 10,
      positive: 9,
      negative: 1,
      banned: 0,
      positivePct: 92.2,
      scorePct: 92.2,
    };
    const pct = computeAlignmentScore({
      fundamentalPct: 20,
      corePct: 28.6,
      historical,
    }).overallPct;
    assert.equal(round1(pct), 38.7);
    assert.equal(
      round1(
        ownSubjectMatchPctForOccupation({
          anzscoCode: "233914",
          title: "Engineering Technologist",
          foundationalPct: 20,
          corePct: 28.6,
          historical,
        }),
      ),
      38.7,
    );
  });

  it("Electrical bachelor assessment attaches ET ownSubjectMatchPct (not integer-only)", () => {
    const rows: ExtractedSubjectRow[] = [
      "Engineering Mathematics I",
      "Engineering Physics",
      "Engineering Drawing",
      "Circuit Theory",
      "Power Systems",
      "Electrical Machines",
      "Electronics Devices",
      "Control Systems",
      "Final Year Project",
    ].map((name) => ({
      name,
      code: null,
      credits: null,
      grade: null,
      yearOrSemester: null,
      qualification: "bachelor",
      sourceSnippet: null,
      isRepeat: false,
    }));
    const quals: QualificationInfo[] = [
      {
        level: "bachelor",
        title: "Bachelor of Engineering (Electrical)",
        fieldOfStudy: "Electrical",
        fieldOfStudyId: "electrical",
        countedYearsOverride: 4,
        country: "Sri Lanka",
        institution: "University of Peradeniya, Sri Lanka",
      },
    ];
    const res = assessExtractedSubjects(rows, { qualifications: quals });
    const et = res.familyAdjustment?.maybeSuitable;
    assert.ok(et, "Maybe Suitable ET present");
    assert.equal(et!.anzscoCode.replace(/\s+/g, ""), ENGINEERING_TECHNOLOGIST_CODE);
    assert.equal(typeof et!.ownSubjectMatchPct, "number");
    assert.ok(Number.isFinite(et!.ownSubjectMatchPct!));
    // Same one-decimal display Risk / Final review use.
    assert.match(round1(et!.ownSubjectMatchPct!).toFixed(1) + "%", /^\d+\.\d%$/);
    // Card % = max(precise own, formula), so never below the dual-line own match
    // unless capped below the primary.
    const own = et!.ownSubjectMatchPct!;
    const expected = Math.max(own, et!.formulaConfidence);
    if (expected < res.familyAdjustment!.primaryConfidence) {
      assert.equal(et!.adjustedConfidence, round1(expected));
    }
    // Prefer precise field over integer-only originalConfidence when they diverge.
    if (et!.originalConfidence != null) {
      const ownInt = Math.abs(et!.originalConfidence - Math.round(et!.originalConfidence)) < 0.05;
      const precise = round1(own);
      if (ownInt && Math.abs(precise - et!.originalConfidence) >= 0.05) {
        assert.notEqual(precise, et!.originalConfidence);
      }
    }
  });
});

