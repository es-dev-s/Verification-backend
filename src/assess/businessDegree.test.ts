import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  businessDegreeFlag,
  businessDegreeReasonMessage,
  businessKeyword,
  businessMatchedOn,
  caseBusinessDegree,
  expandFieldAbbreviations,
  normalizeFieldOfStudyLabel,
} from "./businessDegree.js";
import { assessExtractedSubjects } from "./assessCase.js";
import { evaluateGate1 } from "./gate1.js";
import type { QualificationInfo } from "./qualificationCheck.js";
import type { ExtractedSubjectRow } from "./schemas.js";

describe("engineering Bachelor's with a non-engineering Master's", () => {
  const bachelor: QualificationInfo = { level: "bachelor", title: "Bachelor of Mechanical Engineering", countedYearsOverride: 4 };
  const master: QualificationInfo = { level: "master", title: "Master of Business Administration", fieldOfStudyId: "others" };
  const rows = [sub("Engineering Mechanics"), sub("Principles of Marketing", "master")];

  it("assesses the Bachelor's and sets aside the Master's field and subjects", () => {
    const result = assessExtractedSubjects(rows, { qualifications: [bachelor, master] });
    assert.equal(result.gate1?.result, "open");
    assert.equal(result.gate1?.qualificationUsed, bachelor.title);
    assert.equal(result.gate1?.qualifications[1]?.notUsedForAssessment, true);
    assert.ok(result.candidates?.length);
    assert.ok(result.candidates.every((candidate) => !candidate.matches.some((match) => JSON.stringify(match).includes("Principles of Marketing"))));
  });

  it("sets aside a clearly non-engineering Master's without its transcript subjects", () => {
    const gate = evaluateGate1({
      qualifications: [bachelor, { ...master, title: "Master of Arts in History" }],
      rows: [rows[0]!],
    });
    assert.equal(gate.result, "open");
    assert.equal(gate.qualifications[1]?.notUsedForAssessment, true);
  });

  for (const title of ["Master of Software Engineering", "Master of Science in Physics"]) {
    it(`sets aside ${title} despite its technical field`, () => {
      const gate = evaluateGate1({ qualifications: [bachelor, { ...master, title }], rows });
      assert.equal(gate.result, "open");
      assert.equal(gate.qualifications[1]?.notUsedForAssessment, true);
    });
  }

  const engineeringMaster: QualificationInfo = { level: "master", title: "Master of Mechanical Engineering", countedYearsOverride: 2 };

  it("keeps both engineering degrees available for subject matching", () => {
    const gate = evaluateGate1({ qualifications: [bachelor, engineeringMaster], rows });
    assert.equal(gate.result, "open");
    assert.ok(gate.qualifications.every((q) => !q.notUsedForAssessment));
  });

  it("routes a non-engineering Bachelor with an engineering Master to manual review", () => {
    const gate = evaluateGate1({
      qualifications: [{ ...bachelor, title: "Bachelor of Science in Physics" }, engineeringMaster], rows,
    });
    assert.equal(gate.result, "manual_review");
    assert.match(gate.reason, /identified as non-engineering/);
    assert.match(gate.reason, /does not satisfy that requirement on its own/);
    assert.match(gate.reason, /verify the Bachelor's transcript and field of study/);
  });

  it("opens only Engineering Technologist for an ICT Bachelor with a Master", () => {
    const gate = evaluateGate1({
      qualifications: [{ ...bachelor, title: "Bachelor of Computer Engineering" }, engineeringMaster], rows,
    });
    assert.equal(gate.result, "open");
    assert.deepEqual(gate.tracks.filter((track) => track.open).map((track) => track.track), ["engineering_technologist"]);
    assert.equal(gate.qualifications[1]?.notUsedForAssessment, true);
  });

  for (const qualification of [
    { ...bachelor, title: "Bachelor of Accounting" },
    { ...bachelor, title: "Bachelor of Engineering" },
    { ...bachelor, fieldOfStudyId: "others" },
  ]) {
    it(`flags ${qualification.title} with field ${qualification.fieldOfStudyId ?? "inferred from title"}`, () => {
      const gate = evaluateGate1({ qualifications: [qualification, master], rows });
      assert.equal(gate.result, "manual_review");
      assert.equal(gate.qualificationUsed, qualification.title);
    });
  }
});

/** Same titles as Verification-Frontend lib/businessDegree.test.ts (the two matchers must agree). */
const KEYWORD_CASES: Array<[string, string | null, string | null]> = [
  ["Bachelor of Business Administration", null, "Business Administration"],
  ["BBA (Hons)", null, "BBA"],
  ["M.B.A.", null, "MBA"],
  ["B.Com", null, "B.Com"],
  ["Bachelor of Commerce", null, "Commerce"],
  ["Master of Public Administration", null, "Public Administration"],
  ["Bachelor of Science", "Accounting", "Accounting"],
  ["Master of Science", "Finance", "Finance"],
  ["Bachelor of Arts in Economics", null, "Economics"],
  ["Bachelor of Marketing", null, "Marketing"],
  ["Bachelor of Hotel Management", null, "Management"],
  // Engineering word wins: mixed titles stay on the engineering path.
  ["Master of Engineering Management", null, null],
  ["MBA in Engineering Management", null, null],
  ["B.Tech in Civil Engineering", null, null],
  ["Bachelor of Science", "Industrial Engineering and Management", null],
  ["Bachelor of Arts", null, null],
  ["Bachelor of Computer Science", null, "Computer Science"],
  ["Bachelor of Science", "BS CS", "Computer Science"],
  ["BSc Physics", null, "Physics"],
  ["Bachelor of Computer Engineering", null, null],
  ["Bachelor of Engineering Physics", null, null],
  ["Bachelor of Software Engineering", null, null],
  ["Bachelor of Chemical Engineering", null, null],
  ["Bachelor of Business Administration", "Business (non-engineering)", "Business Administration"],
];

function sub(name: string, qualification: ExtractedSubjectRow["qualification"] = "bachelor"): ExtractedSubjectRow {
  return {
    name,
    code: null,
    credits: null,
    grade: null,
    yearOrSemester: null,
    qualification,
    sourceSnippet: null,
    isRepeat: false,
  };
}

describe("business keyword", () => {
  for (const [title, field, expected] of KEYWORD_CASES) {
    it(`${title}${field ? ` / ${field}` : ""} → ${expected ?? "none"}`, () => {
      assert.equal(businessKeyword(title, field), expected);
    });
  }
});

describe("business degree structured flag", () => {
  it("returns MANUAL_REVIEW fields and matchedOn for a BBA title", () => {
    const flag = businessDegreeFlag("Bachelor of Business Administration");
    assert.deepEqual(
      {
        status: flag?.status,
        reasonCode: flag?.reasonCode,
        reasonCategory: flag?.reasonCategory,
        keyword: flag?.keyword,
        matchedOn: flag?.matchedOn,
      },
      {
        status: "MANUAL_REVIEW",
        reasonCode: "NON_ENGINEERING_DEGREE",
        reasonCategory: "Business",
        keyword: "Business Administration",
        matchedOn: "Bachelor of Business Administration",
      },
    );
    assert.match(flag!.reasonMessage, /not an engineering qualification/);
    assert.doesNotMatch(flag!.reasonMessage, /^'/);
    assert.match(
      businessDegreeReasonMessage('Field of study "Business (non-engineering)"'),
      /^Field of study "Business \(non-engineering\)" is not an engineering/,
    );
  });

  it("matchedOn prefers the field of study when that is what matched", () => {
    assert.equal(businessMatchedOn("Master of Science", "Finance", "Finance"), "Finance");
    const flag = businessDegreeFlag("Master of Science", "Finance");
    assert.equal(flag?.matchedOn, "Finance");
  });

  it("BBA, MBA and BCom go to manual review with no ANZSCO candidates", () => {
    const cases: QualificationInfo[] = [
      { level: "bachelor", title: "Bachelor of Business Administration", countedYearsOverride: 3 },
      { level: "master", title: "Master of Business Administration", countedYearsOverride: 2 },
      { level: "bachelor", title: "Bachelor of Commerce", countedYearsOverride: 3 },
    ];
    for (const q of cases) {
      const res = assessExtractedSubjects(
        [sub("Principles of Management", q.level === "master" ? "master" : "bachelor")],
        { qualifications: [q] },
      );
      assert.equal(res.gate1?.result, "manual_review", q.title ?? "");
      assert.equal(res.gate1?.qualifications?.[0]?.engineering, "no", q.title ?? "");
      assert.equal(res.gate1?.businessDegree?.status, "MANUAL_REVIEW", q.title ?? "");
      assert.equal(res.gate1?.businessDegree?.reasonCode, "NON_ENGINEERING_DEGREE", q.title ?? "");
      assert.deepEqual(res.candidates ?? [], []);
      assert.equal(res.anzscoCode, null);
    }
  });

  it("B.Eng Electrical still gets normal ANZSCO scoring", () => {
    const res = assessExtractedSubjects(
      [
        sub("Engineering Mathematics"),
        sub("Circuit Theory"),
        sub("Power Systems"),
        sub("Electrical Machines"),
        sub("Control Systems"),
      ],
      {
        qualifications: [
          {
            level: "bachelor",
            title: "Bachelor of Engineering (Electrical)",
            countedYearsOverride: 4,
          },
        ],
      },
    );
    assert.equal(res.gate1?.result, "open");
    assert.equal(res.gate1?.businessDegree, null);
    assert.ok((res.candidates ?? []).length > 0);
  });

  it("Engineering Management is not treated as a business degree", () => {
    assert.equal(businessDegreeFlag("Master of Engineering Management"), null);
    const res = assessExtractedSubjects(
      [sub("Engineering Mathematics"), sub("Project Management"), sub("Systems Engineering")],
      {
        qualifications: [
          { level: "master", title: "Master of Engineering Management", countedYearsOverride: 2 },
        ],
      },
    );
    assert.equal(res.gate1?.businessDegree, null);
  });
});

describe("field abbreviation expansion", () => {
  it("maps BS CS / BSCS / CS → Computer Science and IT → Information Technology", () => {
    assert.equal(expandFieldAbbreviations("BS CS"), "Computer Science");
    assert.equal(expandFieldAbbreviations("BSCS"), "Computer Science");
    assert.equal(expandFieldAbbreviations("CS"), "Computer Science");
    assert.equal(expandFieldAbbreviations("IT"), "Information Technology");
    assert.equal(normalizeFieldOfStudyLabel("BS CS"), "Computer Science");
  });
});

describe("non-engineering before field-listed (CS / Physics / exceptions)", () => {
  it("BSc CS with field BS CS → NON_ENGINEERING_DEGREE (Computer Science), not FIELD_NOT_LISTED", () => {
    const g = evaluateGate1({
      qualifications: [
        {
          level: "bachelor",
          title: "BSc Computer Science",
          fieldOfStudy: "BS CS",
          fieldOfStudyId: "others",
          countedYearsOverride: 3,
        },
      ],
      rows: [],
    });
    assert.equal(g.result, "manual_review");
    assert.equal(g.businessDegree?.reasonCode, "NON_ENGINEERING_DEGREE");
    assert.equal(g.businessDegree?.reasonCategory, "Computer Science");
    assert.equal(g.businessDegree?.keyword, "Computer Science");
    assert.equal(g.businessDegree?.field, "Computer Science");
    assert.equal(g.fieldNotListed ?? null, null);
    assert.match(g.reason, /Non-engineering degree \(Computer Science\)|non-engineering degree \(Computer Science\)/i);
  });

  it("BSc Physics → NON_ENGINEERING_DEGREE (Physics), not FIELD_NOT_LISTED", () => {
    const g = evaluateGate1({
      qualifications: [
        {
          level: "bachelor",
          title: "BSc Physics",
          fieldOfStudy: "Physics",
          fieldOfStudyId: "others",
          countedYearsOverride: 3,
        },
      ],
      rows: [],
    });
    assert.equal(g.result, "manual_review");
    assert.equal(g.businessDegree?.reasonCode, "NON_ENGINEERING_DEGREE");
    assert.equal(g.businessDegree?.reasonCategory, "Physics");
    assert.equal(g.fieldNotListed ?? null, null);
  });

  it("Computer Engineering stays on the engineering path (not non-engineering)", () => {
    assert.equal(businessKeyword("Bachelor of Computer Engineering", "Computer Engineering"), null);
    const flag = businessDegreeFlag("Bachelor of Computer Engineering", "Computer Engineering");
    assert.equal(flag, null);
  });

  it("Engineering Physics stays on the engineering path (not non-engineering)", () => {
    assert.equal(businessKeyword("Bachelor of Engineering Physics", null), null);
    assert.equal(businessDegreeFlag("BSc Engineering Physics", "Engineering Physics"), null);
  });
});

describe("case-level business flag (Clients list, Approval)", () => {
  const bba = { degreeLevel: "bachelor", degreeTitle: "Bachelor of Business Administration" };

  it("uses the titles before the case is assessed", () => {
    const flag = caseBusinessDegree({ qualifications: [bba] });
    assert.equal(flag?.keyword, "Business Administration");
    assert.equal(flag?.status, "MANUAL_REVIEW");
    assert.match(flag!.reason, /manual review, not automatic scoring/);
  });

  it("no flag with an engineering qualification on file, or the tick on another (non-business) degree", () => {
    assert.equal(
      caseBusinessDegree({
        qualifications: [bba, { degreeLevel: "diploma", degreeTitle: "Diploma in Civil Engineering" }],
      }),
      null,
    );
    const mba = { degreeLevel: "master", degreeTitle: "Master of Business Administration" };
    const btech = { degreeLevel: "bachelor", degreeTitle: "Bachelor of Technology" };
    assert.equal(caseBusinessDegree({ qualifications: [mba, btech], engineeringTitledDegree: true }), null);
  });

  it("the tick never switches off the flag on the business degree itself", () => {
    assert.equal(
      caseBusinessDegree({ qualifications: [bba], engineeringTitledDegree: true })?.keyword,
      "Business Administration",
    );
  });

  it("a business diploma is not flagged", () => {
    assert.equal(
      caseBusinessDegree({ qualifications: [{ degreeLevel: "diploma", degreeTitle: "Diploma of Business" }] }),
      null,
    );
  });

  it("follows Gate 1 once assessed, including a saved 'no flag'", () => {
    const gateFlag = businessDegreeFlag("BBA")!;
    assert.deepEqual(
      caseBusinessDegree({ resultJson: { gate1: { businessDegree: gateFlag } }, qualifications: [] }),
      gateFlag,
    );
    assert.equal(caseBusinessDegree({ resultJson: { gate1: { businessDegree: null } }, qualifications: [bba] }), null);
    // Saved before the flag existed: the titles decide.
    assert.equal(caseBusinessDegree({ resultJson: { gate1: {} }, qualifications: [bba] })?.keyword, "Business Administration");
  });
});
