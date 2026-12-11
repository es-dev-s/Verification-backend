/**
 * Programme duration detection across transcript layouts (synthetic data only).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assessExtractedSubjects } from "./assessCase.js";
import { DURATION_UNKNOWN_MESSAGE } from "./durationUncertain.js";
import { evaluateGate1 } from "./gate1.js";
import {
  MASTERS_PLUS_BACHELORS,
  INDIAN_SEM_I_VIII,
  NO_USABLE_MARKERS,
  ODD_EVEN_AND_ORDINALS,
  SRI_LANKAN_LEVEL_SEMESTER,
  TRIMESTER_LAYOUT,
  WITH_REPEAT_SITTINGS,
  YEAR_WISE_I_IV,
} from "./fixtures/durationLayouts.js";
import { listVocationalOccupations } from "./loadRubric.js";
import {
  countDuration,
  durationBasisFor,
  isReliableCount,
  parseTerm,
} from "./qualificationEvidence.js";
import type { QualificationInfo } from "./qualificationCheck.js";
import type { ExtractedSubjectRow } from "./schemas.js";
import { buildQualificationSummaries } from "./transcriptData.js";

const voc = listVocationalOccupations();

function sub(
  name: string,
  yearOrSemester: string | null = null,
  qualification: ExtractedSubjectRow["qualification"] = "bachelor",
): ExtractedSubjectRow {
  return {
    name,
    code: null,
    credits: null,
    grade: "A",
    yearOrSemester,
    qualification,
    sourceSnippet: null,
    isRepeat: false,
  };
}

function engRows(n = 8, qualification: ExtractedSubjectRow["qualification"] = "bachelor"): ExtractedSubjectRow[] {
  return Array.from({ length: n }, (_, i) => sub(`Engineering Subject ${i + 1}`, null, qualification));
}

function gate(qualifications: QualificationInfo[], rows: ExtractedSubjectRow[]) {
  return evaluateGate1({ qualifications, rows, vocational: voc });
}

describe("parseTerm layout variants", () => {
  it("reads Odd / Even semester", () => {
    assert.equal(parseTerm("Odd Semester")?.termInYear, 1);
    assert.equal(parseTerm("Even Semester")?.termInYear, 2);
    assert.equal(parseTerm("1st Year Odd Semester")?.yearOfStudy, 1);
    assert.equal(parseTerm("1st Year Odd Semester")?.termInYear, 1);
  });

  it("reads Level N Semester M (Sri Lankan)", () => {
    const t = parseTerm("Level 3 Semester 1");
    assert.equal(t?.yearOfStudy, 3);
    assert.equal(t?.termInYear, 1);
    assert.equal(t?.termIndex, 5);
  });

  it("reads Final Year and Part / roman forms", () => {
    assert.equal(parseTerm("Final Year")?.yearOfStudy, 4);
    assert.equal(parseTerm("Part III")?.yearOfStudy, 3);
    assert.equal(parseTerm("Semester VIII")?.termIndex, 8);
    assert.equal(parseTerm("3rd Semester")?.termIndex, 3);
  });

  it("reads trimester labels", () => {
    const t = parseTerm("Year 2 Trimester 3");
    assert.equal(t?.unit, "trimester");
    assert.equal(t?.yearOfStudy, 2);
    assert.equal(t?.termInYear, 3);
  });
});

describe("duration layouts (synthetic fixtures)", () => {
  it("Sri Lankan Level/Semester + Academic Year → 8 semesters (not 1–7)", () => {
    const rows = engRows(8);
    const c = countDuration(rows, { texts: [SRI_LANKAN_LEVEL_SEMESTER] });
    assert.equal(c.countedYears, 4, c.method);
    assert.equal(isReliableCount(c), true, c.method);
    assert.equal(c.span?.unit, "semester", c.method);
    assert.equal(c.span?.first, 1, c.method);
    assert.equal(c.span?.last, 8, `expected semesters 1–8, got ${JSON.stringify(c.span)} · ${c.method}`);
  });

  it("Indian Sem I–VIII → 8 semesters (not 1–7)", () => {
    const c = countDuration(engRows(8), { texts: [INDIAN_SEM_I_VIII] });
    assert.equal(c.countedYears, 4);
    assert.equal(isReliableCount(c), true, c.method);
    assert.equal(c.span?.unit, "semester", c.method);
    assert.equal(c.span?.first, 1);
    assert.equal(c.span?.last, 8, `expected semesters 1–8, got ${JSON.stringify(c.span)} · ${c.method}`);
  });

  it("year-wise I–IV Year → 4 years", () => {
    const c = countDuration(engRows(8), { texts: [YEAR_WISE_I_IV] });
    assert.equal(c.countedYears, 4);
    assert.equal(isReliableCount(c), true, c.method);
  });

  it("Masters + Bachelors: each duration counted separately (never mixed)", () => {
    const bachRows = [
      sub("Circuit Theory", "Semester 1", "bachelor"),
      sub("Electronic Devices", "Semester 2", "bachelor"),
      sub("Signals", "Semester 3", "bachelor"),
      sub("Analog Circuits", "Semester 4", "bachelor"),
      sub("Communication Theory", "Semester 5", "bachelor"),
      sub("VLSI Design", "Semester 6", "bachelor"),
      sub("Microwave", "Semester 7", "bachelor"),
      sub("Project Phase II", "Semester 8", "bachelor"),
    ];
    const mastRows = [
      sub("Advanced Communication", "Semester 1", "master"),
      sub("Research Methodology", "Semester 1", "master"),
      sub("Optical Communication", "Semester 2", "master"),
      sub("Elective I", "Semester 2", "master"),
      sub("Wireless Networks", "Semester 3", "master"),
      sub("Project Phase I", "Semester 3", "master"),
      sub("Project Phase II", "Semester 4", "master"),
      sub("Seminar", "Semester 4", "master"),
    ];
    const quals: QualificationInfo[] = [
      {
        level: "bachelor",
        rawLevel: "bachelor",
        title: "B.E. Electronics and Communication Engineering",
        texts: [MASTERS_PLUS_BACHELORS.bachelorText],
      },
      {
        level: "master",
        rawLevel: "master",
        title: "M.E. Communication Systems",
        texts: [MASTERS_PLUS_BACHELORS.masterText],
      },
    ];
    const basis = durationBasisFor([...bachRows, ...mastRows], quals);
    const bach = basis.find((b) => b.level === "bachelor");
    const mast = basis.find((b) => b.level === "master");
    assert.ok(bach && mast);
    assert.equal(bach.count.countedYears, 4, bach.count.method);
    assert.equal(mast.count.countedYears, 2, mast.count.method);
    // Bachelor subject rows alone (no master text) still span 8 semesters.
    assert.equal(countDuration(bachRows, { texts: [MASTERS_PLUS_BACHELORS.bachelorText] }).countedYears, 4);
    assert.equal(countDuration(mastRows, { texts: [MASTERS_PLUS_BACHELORS.masterText] }).countedYears, 2);
  });

  it("repeat / supplementary sittings do not add years", () => {
    const c = countDuration(engRows(8), { texts: [WITH_REPEAT_SITTINGS] });
    assert.ok(c.countedYears != null && c.countedYears <= 4.5, `got ${c.countedYears}: ${c.method}`);
    assert.ok((c.countedYears ?? 0) >= 3.5, `got ${c.countedYears}: ${c.method}`);
    assert.equal(isReliableCount(c), true, c.method);
  });

  it("no usable markers → unreliable, Gate 1 manual review with DURATION_UNCERTAIN", () => {
    const rows = engRows(8);
    const c = countDuration(rows, { texts: [NO_USABLE_MARKERS] });
    assert.equal(isReliableCount(c), false, c.method);
    const g = gate(
      [{ level: "bachelor", title: "Bachelor of Engineering", texts: [NO_USABLE_MARKERS] }],
      rows,
    );
    assert.equal(g.result, "manual_review");
    assert.equal(g.durationUncertain?.reasonCode, "DURATION_UNCERTAIN");
    assert.deepEqual(
      g.tracks.filter((t) => t.open).map((t) => t.track),
      [],
    );
  });

  it("Odd/Even + ordinal years → 3 years", () => {
    const c = countDuration(engRows(6, "diploma"), { texts: [ODD_EVEN_AND_ORDINALS] });
    assert.equal(c.countedYears, 3, c.method);
    assert.equal(isReliableCount(c), true, c.method);
  });

  it("trimester layout → 4 years", () => {
    const c = countDuration(engRows(8), { texts: [TRIMESTER_LAYOUT] });
    assert.equal(c.countedYears, 4, c.method);
    assert.equal(isReliableCount(c), true, c.method);
  });
});

describe("DURATION_UNCERTAIN stops automatic scoring", () => {
  it("uncertain duration opens no tracks and sets the reason code", () => {
    const g = gate(
      [{ level: "bachelor", title: "Bachelor of Engineering (Civil)", texts: [NO_USABLE_MARKERS] }],
      engRows(),
    );
    assert.equal(g.result, "manual_review");
    assert.equal(g.durationUncertain?.reasonCode, "DURATION_UNCERTAIN");
    assert.equal(g.durationUncertain?.status, "MANUAL_REVIEW");
    assert.match(g.durationUncertain?.reasonMessage ?? "", /duration couldn't be determined/i);
    assert.ok(g.tracks.every((t) => !t.open));
  });

  it("assessor manual duration is source manual and re-opens Gate 1", () => {
    const g = gate(
      [
        {
          level: "bachelor",
          title: "Bachelor of Engineering (Civil)",
          texts: [NO_USABLE_MARKERS],
          countedYearsOverride: 4,
        },
      ],
      engRows(),
    );
    assert.equal(g.result, "open");
    assert.equal(g.rule, 3);
    assert.equal(g.qualifications[0]!.durationSource, "manual");
    assert.equal(g.durationUncertain ?? null, null);
    assert.match(g.qualifications[0]!.durationMethod, /entered manually/);
  });

  it("Send to manual review uses DURATION_UNKNOWN and stops scoring like a business degree", () => {
    const quals: QualificationInfo[] = [
      {
        level: "bachelor",
        title: "Bachelor of Engineering (Civil)",
        texts: [NO_USABLE_MARKERS],
      },
    ];
    const sent = assessExtractedSubjects(engRows(), {
      qualifications: quals,
      durationManualReview: true,
    });
    assert.equal(sent.gate1?.result, "manual_review");
    assert.equal(sent.gate1?.rule, 2);
    assert.equal(sent.gate1?.durationUnknown?.status, "MANUAL_REVIEW");
    assert.equal(sent.gate1?.durationUnknown?.reasonCode, "DURATION_UNKNOWN");
    assert.equal(sent.gate1?.durationUnknown?.reasonMessage, DURATION_UNKNOWN_MESSAGE);
    assert.equal(
      DURATION_UNKNOWN_MESSAGE,
      "Programme duration could not be determined from the transcript",
    );
    assert.equal(sent.gate1?.durationUncertain ?? null, null);
    assert.equal(sent.gate1?.businessDegree ?? null, null);
    assert.deepEqual(sent.candidates, []);
    assert.ok(sent.gate1?.tracks.every((t) => !t.open));

    const opened = assessExtractedSubjects(engRows(), {
      qualifications: [{ ...quals[0]!, countedYearsOverride: 4 }],
      durationManualReview: true,
    });
    assert.equal(opened.gate1?.durationUnknown ?? null, null);
    assert.equal(opened.gate1?.result, "open");
  });

  it("scoring stays blocked while DURATION_UNCERTAIN until a manual duration is entered", () => {
    const quals: QualificationInfo[] = [
      {
        level: "bachelor",
        title: "Bachelor of Engineering (Civil)",
        texts: [NO_USABLE_MARKERS],
      },
    ];
    const blocked = assessExtractedSubjects(engRows(), {
      qualifications: quals,
      manualSelection: {
        anzscoCode: "233211",
        title: "Civil Engineer",
        occupationId: "civil-engineer",
        source: "assessor",
      },
    });
    assert.equal(blocked.gate1?.result, "manual_review");
    assert.equal(blocked.gate1?.durationUncertain?.reasonCode, "DURATION_UNCERTAIN");
    assert.deepEqual(blocked.candidates, []);
    assert.equal(blocked.confidenceScore, 0);

    const opened = assessExtractedSubjects(engRows(), {
      qualifications: [{ ...quals[0]!, countedYearsOverride: 4 }],
    });
    assert.equal(opened.gate1?.result, "open");
    assert.equal(opened.gate1?.durationUncertain ?? null, null);
    assert.ok((opened.candidates?.length ?? 0) > 0 || opened.anzscoCode);
  });

  it("Transcript data surfaces uncertain duration for the UI", () => {
    const summaries = buildQualificationSummaries(
      [{ level: "bachelor", rawLevel: "bachelor", title: "Bachelor of Engineering", texts: [NO_USABLE_MARKERS] }],
      engRows(),
      [],
    );
    assert.equal(summaries[0]!.durationCheck.ok, false);
    assert.equal(summaries[0]!.basis, "none");
    assert.match(summaries[0]!.durationCheck.message, /Duration couldn't be determined/i);
  });

  it("term headings decide over academic-year dates (dates are only a fallback)", () => {
    // Semester headings: highest 4 → 2 years. Academic-year dates are not a term heading.
    const text = `
Name: Test Candidate
Academic Year 2014/2015
Semester 1
Maths A
Semester 2
Physics B
Academic Year 2015/2016
Semester 3
Thermo A
Semester 4
Design B
Academic Year 2016/2017
Academic Year 2017/2018
Academic Year 2018/2019
`.trim();
    const c = countDuration(engRows(4), { texts: [text] });
    assert.equal(c.countedYears, 2, c.method);
    assert.equal(c.method, "semester headings 1–4");
    assert.doesNotMatch(c.method, /agreed with/);
  });
});
