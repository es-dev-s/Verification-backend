import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assessExtractedSubjects, rankCandidates } from "./assessCase.js";
import {
  hashSubjectInput,
  normalizeExtractedSubjects,
  SUBJECT_PARSER_VERSION,
} from "./extractSubjects.js";
import { ENGINEERING_TECHNOLOGIST_CODE } from "./familyAdjust.js";
import type { ExtractedSubjectRow } from "./schemas.js";
import type { QualificationInfo } from "./qualificationCheck.js";
import type { ManualSelection } from "./manualOccupation.js";

const ENG_ROWS: ExtractedSubjectRow[] = [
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

const QUALS: QualificationInfo[] = [
  {
    level: "bachelor",
    title: "Bachelor of Engineering",
    fieldOfStudy: "Electrical",
    fieldOfStudyId: "electrical",
    countedYearsOverride: 4,
  },
];

function scoreSnap(manual?: ManualSelection | null) {
  const res = assessExtractedSubjects(ENG_ROWS, {
    qualifications: QUALS,
    manualSelection: manual ?? null,
    userSelectedContinue: Boolean(manual),
  });
  const byCode = Object.fromEntries(
    (res.candidates ?? []).map((c) => [
      c.anzscoCode.replace(/\s+/g, ""),
      {
        score: c.confidenceScore,
        pen: c.fieldMismatchPenalty ?? null,
        reason: c.fieldMismatchReason ?? null,
      },
    ]),
  );
  return {
    byCode,
    overall: res.confidenceScore,
    primary: res.familyAdjustment?.primaryCode?.replace(/\s+/g, "") ?? null,
    et: res.familyAdjustment?.maybeSuitable?.adjustedConfidence ?? null,
    selected: res.assessorSelected?.anzscoCode?.replace(/\s+/g, "") ?? null,
  };
}

describe("Issue 5: relevance % stability", () => {
  it("same transcript scored 10 times => identical occupation %", () => {
    const first = scoreSnap(null);
    for (let i = 0; i < 9; i++) {
      assert.deepEqual(scoreSnap(null), first, `run ${i + 2}`);
    }
  });

  it("same transcript with 3 selected occupations => identical % per occupation", () => {
    const none = scoreSnap(null);
    const picks: ManualSelection[] = [
      {
        occupationId: "233311",
        anzscoCode: "233311",
        title: "Electrical Engineer",
        source: "user",
      },
      {
        occupationId: "233411",
        anzscoCode: "233411",
        title: "Electronics Engineer",
        source: "user",
      },
      {
        occupationId: ENGINEERING_TECHNOLOGIST_CODE,
        anzscoCode: ENGINEERING_TECHNOLOGIST_CODE,
        title: "Engineering Technologist",
        source: "user",
      },
    ];
    for (const pick of picks) {
      const withPick = scoreSnap(pick);
      assert.deepEqual(
        withPick.byCode,
        none.byCode,
        `selection ${pick.anzscoCode} must not change any occupation %`,
      );
      assert.equal(withPick.overall, none.overall);
      assert.equal(withPick.primary, none.primary);
      assert.equal(withPick.et, none.et);
      assert.equal(withPick.selected, pick.anzscoCode.replace(/\s+/g, ""));
      assert.ok(
        Object.keys(withPick.byCode).length > 1,
        "full candidate list kept under selection",
      );
    }
  });

  it("backend candidate order follows displayed score and degree-field tie-breaks", () => {
    const result = assessExtractedSubjects(ENG_ROWS, { qualifications: QUALS });
    const candidates = result.candidates ?? [];
    assert.ok(candidates.length > 1, "fixture should produce multiple candidates");
    const displayedScore = (candidate: (typeof candidates)[number]) => {
      const code = candidate.anzscoCode.replace(/\s+/g, "");
      if (result.familyAdjustment?.maybeSuitable?.anzscoCode.replace(/\s+/g, "") === code) {
        return result.familyAdjustment.maybeSuitable.adjustedConfidence;
      }
      const familyRow = result.familyAdjustment?.occupations.find(
        (row) =>
          row.anzscoCode.replace(/\s+/g, "") === code &&
          row.title.toLowerCase() === candidate.title.toLowerCase(),
      );
      return familyRow?.adjustedConfidence ?? candidate.confidenceScore;
    };
    for (let i = 1; i < candidates.length; i++) {
      const previous = Math.round(displayedScore(candidates[i - 1]!) * 10) / 10;
      const current = Math.round(displayedScore(candidates[i]!) * 10) / 10;
      assert.ok(previous >= current, `${previous}% should rank before ${current}%`);
    }

    const seed = candidates[0]!;
    const electrical = {
      ...seed,
      anzscoCode: "233311",
      title: "Electrical Engineer",
      confidenceScore: 70.01,
      recommended: false,
    };
    const electronics = {
      ...seed,
      anzscoCode: "233411",
      title: "Electronics Engineer",
      confidenceScore: 70.04,
      recommended: true,
    };
    const tied = rankCandidates([electronics, electrical], () => 1, result.degreeField);
    assert.deepEqual(tied.map((candidate) => candidate.anzscoCode), ["233311", "233411"]);

    const differentScores = rankCandidates(
      [{ ...electrical, confidenceScore: 69.9 }, { ...electronics, confidenceScore: 70.1 }],
      () => 1,
      result.degreeField,
    );
    assert.deepEqual(differentScores.map((candidate) => candidate.anzscoCode), ["233411", "233311"]);
  });

  it("normalizeExtractedSubjects trims, drops empties, and sorts stably", () => {
    const messy: ExtractedSubjectRow[] = [
      {
        name: "  Circuit Theory ",
        code: " EE101 ",
        credits: null,
        grade: null,
        yearOrSemester: " 1 ",
        qualification: "bachelor",
        sourceSnippet: null,
        isRepeat: false,
      },
      {
        name: "Engineering Physics",
        code: null,
        credits: null,
        grade: null,
        yearOrSemester: null,
        qualification: "bachelor",
        sourceSnippet: null,
        isRepeat: false,
      },
      {
        name: "   ",
        code: null,
        credits: null,
        grade: null,
        yearOrSemester: null,
        qualification: "bachelor",
        sourceSnippet: null,
        isRepeat: false,
      },
    ];
    const norm = normalizeExtractedSubjects(messy);
    assert.deepEqual(
      norm.map((r) => r.name),
      ["Circuit Theory", "Engineering Physics"],
    );
    assert.equal(norm[0]?.code, "EE101");
    assert.deepEqual(normalizeExtractedSubjects(messy), normalizeExtractedSubjects([...messy].reverse()));
  });

  it("subject cache key includes parser version (re-parse on bump)", () => {
    const a = hashSubjectInput([{ id: "d1", text: "hello", degreeLevel: "bachelor" }]);
    const b = hashSubjectInput([{ id: "d1", text: "hello", degreeLevel: "bachelor" }]);
    assert.equal(a, b);
    assert.match(SUBJECT_PARSER_VERSION, /^v\d+/);
    const sameFile = hashSubjectInput([
      { id: "case-a", text: "hello", degreeLevel: "bachelor", sha256: "file-1" },
    ]);
    const otherCase = hashSubjectInput([
      { id: "case-b", text: "hello", degreeLevel: "bachelor", sha256: "file-1" },
    ]);
    assert.equal(sameFile, otherCase);
    const other = hashSubjectInput([{ id: "d2", text: "hello", degreeLevel: "bachelor" }]);
    assert.notEqual(a, other);
  });
});
