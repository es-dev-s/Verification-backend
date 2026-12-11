import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assessExtractedSubjects } from "./assessCase.js";
import {
  applyFieldMismatchPenalty,
  FIELD_MISMATCH_PENALTY_PP,
  fieldMismatchPenaltyAmount,
  isRelatedFieldMismatch,
  keepProfessionalEngineer,
  selectDegreeField,
} from "./degreeField.js";
import { ENGINEERING_TECHNOLOGIST_CODE } from "./familyAdjust.js";
import { evaluateGate1 } from "./gate1.js";
import { resetFieldOfStudyConfigCache, studyFieldById } from "./fieldOfStudyList.js";
import {
  confidenceBandRank,
  determinationRank,
} from "./scoreLabels.js";
import type { ExtractedSubjectRow } from "./schemas.js";
import type { QualificationInfo } from "./qualificationCheck.js";

resetFieldOfStudyConfigCache();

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

const ENG_ROWS = [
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

function qualsFor(id: string, label: string): QualificationInfo[] {
  return [
    {
      level: "bachelor",
      title: "Bachelor of Engineering",
      fieldOfStudy: label,
      fieldOfStudyId: id,
      countedYearsOverride: 4,
    },
  ];
}

describe("field mismatch penalty config", () => {
  it("defaults to 5 percentage points (value to be confirmed by the team)", () => {
    assert.equal(FIELD_MISMATCH_PENALTY_PP, 5);
  });

  it("Electrical related list includes Electronics and Telecom; Electrical & Electronics matches both", () => {
    const electrical = studyFieldById("electrical")!;
    assert.deepEqual([...electrical.matchingAnzsco], ["233311"]);
    assert.ok(electrical.relatedAnzsco.includes("233411"));
    assert.ok(electrical.relatedAnzsco.includes("263311"));

    const eee = studyFieldById("electrical_electronics")!;
    assert.ok(eee.matchingAnzsco.includes("233311"));
    assert.ok(eee.matchingAnzsco.includes("233411"));
    assert.ok(!eee.matchingAnzsco.includes("263311"));
  });

  it("dynamic amount is at least the default and enough to keep matching ahead", () => {
    assert.equal(fieldMismatchPenaltyAmount(71.9, 62.7), 10.2);
    assert.equal(fieldMismatchPenaltyAmount(64, 62.7), 5);
    assert.equal(fieldMismatchPenaltyAmount(70, null), 5);
  });
});

describe("field mismatch: keep related PE and apply penalty", () => {
  it("Electrical field keeps Electrical (match) and Electronics (related); Civil is dropped", () => {
    const sel = selectDegreeField(qualsFor("electrical", "Electrical"));
    assert.equal(keepProfessionalEngineer("233311", "Electrical Engineer", sel), true);
    assert.equal(keepProfessionalEngineer("233411", "Electronics Engineer", sel), true);
    assert.equal(keepProfessionalEngineer("233211", "Civil Engineer", sel), false);
    assert.equal(isRelatedFieldMismatch("233411", sel), true);
    assert.equal(isRelatedFieldMismatch("233311", sel), false);
  });

  it("(a) Electrical field → Electrical Engineer ranks above Electronics; Electronics shows penalty", () => {
    const res = assessExtractedSubjects(ENG_ROWS, { qualifications: qualsFor("electrical", "Electrical") });
    const pe = (res.candidates ?? []).filter((c) => c.track === "professional_engineer");
    const electrical = pe.find((c) => c.anzscoCode.replace(/\s+/g, "") === "233311");
    const electronics = pe.find((c) => c.anzscoCode.replace(/\s+/g, "") === "233411");
    assert.ok(electrical, "Electrical Engineer present");
    assert.ok(electronics, "Electronics Engineer present (related)");
    assert.ok(
      (electrical!.confidenceScore ?? 0) > (electronics!.confidenceScore ?? 0),
      `Electrical ${electrical!.confidenceScore} should rank above Electronics ${electronics!.confidenceScore}`,
    );
    assert.ok((electronics!.fieldMismatchPenalty ?? 0) >= FIELD_MISMATCH_PENALTY_PP);
    assert.match(electronics!.fieldMismatchReason ?? "", /Field of study is Electrical, not Electronics/i);
    assert.equal(electrical!.fieldMismatchPenalty ?? null, null);
    assert.equal(res.familyAdjustment?.primaryCode?.replace(/\s+/g, ""), "233311");
    assert.equal(res.confidenceScore, electrical!.confidenceScore);
    // Bug D: higher final score must not get a worse Confidence / Determination label.
    assert.ok(
      confidenceBandRank(electrical!.confidence) >= confidenceBandRank(electronics!.confidence),
      `Electrical ${electrical!.confidenceScore}% ${electrical!.confidence} vs Electronics ${electronics!.confidenceScore}% ${electronics!.confidence}`,
    );
    assert.ok(
      determinationRank(electrical!.determination) >= determinationRank(electronics!.determination),
    );
    assert.ok(!(electronics!.qualificationNotes ?? []).some((n) => /field of study is electrical/i.test(n)));
  });

  it("(b) Electronics field → Electronics ranks first with enough penalty on Electrical", () => {
    const res = assessExtractedSubjects(ENG_ROWS, { qualifications: qualsFor("electronics", "Electronics") });
    const pe = (res.candidates ?? []).filter((c) => c.track === "professional_engineer");
    const electrical = pe.find((c) => c.anzscoCode.replace(/\s+/g, "") === "233311");
    const electronics = pe.find((c) => c.anzscoCode.replace(/\s+/g, "") === "233411");
    assert.ok(electronics);
    assert.ok(electrical);
    const rawElectrical =
      (electrical!.confidenceScore ?? 0) + (electrical!.fieldMismatchPenalty ?? 0);
    const rawGap = rawElectrical - (electronics!.confidenceScore ?? 0);
    assert.ok(
      (electronics!.confidenceScore ?? 0) > (electrical!.confidenceScore ?? 0),
      `Electronics ${electronics!.confidenceScore} should rank above Electrical ${electrical!.confidenceScore}`,
    );
    assert.ok((electrical!.fieldMismatchPenalty ?? 0) >= FIELD_MISMATCH_PENALTY_PP);
    if (rawGap > FIELD_MISMATCH_PENALTY_PP - 1) {
      assert.ok(
        (electrical!.fieldMismatchPenalty ?? 0) >= rawGap + 1 - 0.05,
        `penalty ${electrical!.fieldMismatchPenalty} should cover gap ${rawGap}`,
      );
    }
    assert.match(electrical!.fieldMismatchReason ?? "", /Field of study is Electronics, not Electrical/i);
    assert.equal(electronics!.fieldMismatchPenalty ?? null, null);
    assert.equal(res.familyAdjustment?.primaryCode?.replace(/\s+/g, ""), "233411");
    assert.equal(res.confidenceScore, electronics!.confidenceScore);
    assert.ok(
      confidenceBandRank(electronics!.confidence) >= confidenceBandRank(electrical!.confidence),
      `Electronics ${electronics!.confidenceScore}% ${electronics!.confidence} vs Electrical ${electrical!.confidenceScore}% ${electrical!.confidence}`,
    );
    assert.ok(
      determinationRank(electronics!.determination) >= determinationRank(electrical!.determination),
    );
    assert.ok(!(electrical!.qualificationNotes ?? []).some((n) => /−\d/.test(n) && /field of study/i.test(n)));
  });

  it("(c) Electrical & Electronics → no penalty on either Electrical or Electronics", () => {
    const res = assessExtractedSubjects(ENG_ROWS, {
      qualifications: qualsFor("electrical_electronics", "Electrical & Electronics"),
    });
    const pe = (res.candidates ?? []).filter((c) => c.track === "professional_engineer");
    const electrical = pe.find((c) => c.anzscoCode.replace(/\s+/g, "") === "233311");
    const electronics = pe.find((c) => c.anzscoCode.replace(/\s+/g, "") === "233411");
    assert.ok(electrical);
    assert.ok(electronics);
    assert.equal(electrical!.fieldMismatchPenalty ?? null, null);
    assert.equal(electronics!.fieldMismatchPenalty ?? null, null);
  });

  it("(d) Others / Business still produce no scores", () => {
    for (const id of ["others", "business"] as const) {
      const quals = qualsFor(id, id === "business" ? "Business (non-engineering)" : "Others");
      const g = evaluateGate1({ qualifications: quals, rows: ENG_ROWS });
      assert.equal(g.result, "manual_review", id);
      const res = assessExtractedSubjects(ENG_ROWS, { qualifications: quals });
      assert.equal((res.candidates ?? []).length, 0, id);
    }
  });

  it("ET % unchanged between Electrical and Electronics; overall is matching unpenalised", () => {
    const electricalRes = assessExtractedSubjects(ENG_ROWS, {
      qualifications: qualsFor("electrical", "Electrical"),
    });
    const electronicsRes = assessExtractedSubjects(ENG_ROWS, {
      qualifications: qualsFor("electronics", "Electronics"),
    });
    const etCode = ENGINEERING_TECHNOLOGIST_CODE;
    const etElectrical = (electricalRes.candidates ?? []).find(
      (c) => c.anzscoCode.replace(/\s+/g, "") === etCode,
    );
    const etElectronics = (electronicsRes.candidates ?? []).find(
      (c) => c.anzscoCode.replace(/\s+/g, "") === etCode,
    );
    assert.ok(etElectrical);
    assert.ok(etElectronics);
    // Own subject match (academic / Risk) must not take the field-mismatch penalty.
    // Card final confidenceScore may differ when the primary (and ET formula) differs.
    assert.equal(
      electricalRes.familyAdjustment?.maybeSuitable?.originalConfidence,
      electronicsRes.familyAdjustment?.maybeSuitable?.originalConfidence,
      "ET own matching % must not take the field-mismatch penalty",
    );
    assert.equal(
      electricalRes.familyAdjustment?.maybeSuitable?.ownSubjectMatchPct,
      electronicsRes.familyAdjustment?.maybeSuitable?.ownSubjectMatchPct,
      "ET Risk own match must not take the field-mismatch penalty",
    );
    const matchElectrical = (electricalRes.candidates ?? []).find(
      (c) => c.anzscoCode.replace(/\s+/g, "") === "233311",
    );
    const matchElectronics = (electronicsRes.candidates ?? []).find(
      (c) => c.anzscoCode.replace(/\s+/g, "") === "233411",
    );
    assert.equal(electricalRes.confidenceScore, matchElectrical!.confidenceScore);
    assert.equal(electronicsRes.confidenceScore, matchElectronics!.confidenceScore);
    assert.equal(matchElectrical!.fieldMismatchPenalty ?? null, null);
    assert.equal(matchElectronics!.fieldMismatchPenalty ?? null, null);
  });

  it("applyFieldMismatchPenalty floors at 0, skips matching codes, uses dynamic amount", () => {
    const sel = selectDegreeField(qualsFor("electrical", "Electrical"));
    const related = applyFieldMismatchPenalty(
      { confidenceScore: 3, title: "Electronics Engineer" },
      "233411",
      sel,
      "Electronics Engineer",
      70,
    );
    assert.equal(related.confidenceScore, 0);
    assert.equal(related.fieldMismatchPenalty, 5);

    const live = applyFieldMismatchPenalty(
      { confidenceScore: 71.9, title: "Electrical Engineer" },
      "233311",
      selectDegreeField(qualsFor("electronics", "Electronics")),
      "Electrical Engineer",
      62.7,
    );
    assert.equal(live.fieldMismatchPenalty, 10.2);
    assert.equal(live.confidenceScore, 61.7);

    const match = applyFieldMismatchPenalty(
      { confidenceScore: 70, title: "Electrical Engineer" },
      "233311",
      sel,
      "Electrical Engineer",
      70,
    );
    assert.equal(match.confidenceScore, 70);
    assert.equal(match.fieldMismatchPenalty, undefined);
  });
});
