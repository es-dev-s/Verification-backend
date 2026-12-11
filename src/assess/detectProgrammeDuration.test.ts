/**
 * Programme duration: the single detector, and the live path (countDuration,
 * Verify details summary, Gate 1) that must report exactly what it returns.
 * Synthetic fixtures only (no real user documents).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  detectProgrammeDuration,
  hasDurationConflict,
  parseHeaderDurationYears,
} from "./detectProgrammeDuration.js";
import {
  BARINDER_BTECH_SEMESTERS,
  BARINDER_OCR_ORDINAL_SEMESTERS,
  BENG_OCR_SEMESTER_VARIANTS,
  HEADER_3_VS_SEMESTER_VIII,
  NEPAL_YEAR_PART,
  PHYSICS_SEM_3_TO_6,
  TRIMESTER_1_TO_12,
  TRIMESTER_LAYOUT,
  UK_YEAR_BLOCKS_PROGRAMME_LENGTH,
  UK_YEAR_HEADINGS_REPEATED_WITH_LEVELS,
} from "./fixtures/durationLayouts.js";
import { evaluateGate1 } from "./gate1.js";
import { listVocationalOccupations } from "./loadRubric.js";
import { countDuration, isReliableCount } from "./qualificationEvidence.js";
import type { QualificationInfo } from "./qualificationCheck.js";
import type { ExtractedSubjectRow } from "./schemas.js";
import { buildQualificationSummaries } from "./transcriptData.js";

const CASES: Array<{
  name: string;
  text: string;
  years: number | null;
  source: string | null;
  missing?: number[];
}> = [
  {
    name: "Barinder B.Tech, real OCR layout (ordinal words, two-column, glued TOTALEIGHTH)",
    text: BARINDER_OCR_ORDINAL_SEMESTERS,
    years: 4,
    source: "semester headings 1–8",
  },
  { name: "Barinder B.Tech, clean Semester 1–8", text: BARINDER_BTECH_SEMESTERS, years: 4, source: "semester headings 1–8" },
  { name: "Nepal Year I Part I / Part II … Year IV", text: NEPAL_YEAR_PART, years: 4, source: "year/part blocks (highest Year 4)" },
  { name: "UK Year 1–3 + Programme length: 3 years", text: UK_YEAR_BLOCKS_PROGRAMME_LENGTH, years: 3, source: "header 3 years" },
  {
    name: "UK live layout: Year 1–3 repeated, Year N Semester M, Level 4–6, summary table + Programme length: 3 years",
    text: UK_YEAR_HEADINGS_REPEATED_WITH_LEVELS,
    years: 3,
    source: "header 3 years",
  },
  {
    name: "scanned BEng, Semester 1–8 with OCR variants (Semester l, SEMESTER-1, Sem 1)",
    text: BENG_OCR_SEMESTER_VARIANTS,
    years: 4,
    source: "semester headings 1–8",
  },
  { name: "12 trimesters (Trimester 1–12)", text: TRIMESTER_1_TO_12, years: 4, source: "trimester headings 1–12" },
  { name: "Year 1–4 × Trimester 1–3", text: TRIMESTER_LAYOUT, years: 4, source: "year blocks (Year 1–4)" },
  {
    name: "Semester 3–6 on a 3-year programme",
    text: PHYSICS_SEM_3_TO_6,
    years: 3,
    source: "semester headings 3–6 (highest 6)",
    missing: [1, 2],
  },
];

describe("detectProgrammeDuration: exact years + source", () => {
  for (const c of CASES) {
    it(`${c.name} → ${c.years} (${c.source})`, () => {
      const r = detectProgrammeDuration(c.text);
      assert.equal(r.years, c.years, JSON.stringify(r));
      assert.equal(r.source, c.source);
      assert.deepEqual(r.conflicts, []);
      assert.deepEqual(r.missingEarlyTerms, c.missing ?? []);
    });
  }

  it("header 3 years + Semester I–VIII → conflict, no years", () => {
    const r = detectProgrammeDuration(HEADER_3_VS_SEMESTER_VIII);
    assert.equal(r.years, null);
    assert.equal(r.source, null);
    assert.equal(hasDurationConflict(r), true);
    assert.equal(r.conflicts.length, 1);
    const c = r.conflicts[0]!;
    assert.equal(c.headerYears, 3);
    assert.equal(c.blockYears, 4);
    assert.equal(c.blockUnit, "semester");
    assert.equal(c.blockMax, 8);
    assert.equal(c.message, "Duration conflict: header says 3 years, transcript shows 8 semesters");
  });

  it("UK live layout: term type is Year, highest unique Year 3, Level 6 ignored", () => {
    const r = detectProgrammeDuration(UK_YEAR_HEADINGS_REPEATED_WITH_LEVELS);
    assert.equal(r.unit, "year");
    assert.equal(r.maxTerm, 3);
    assert.equal(r.firstTerm, 1);
    assert.equal(hasDurationConflict(r), false);
    // Without the header, the headings alone still give 3 years.
    const noHeader = detectProgrammeDuration(UK_YEAR_HEADINGS_REPEATED_WITH_LEVELS.replace(/Programme length: 3 years\n/, ""));
    assert.equal(noHeader.years, 3);
    assert.equal(noHeader.source, "year blocks (Year 1–3)");
  });

  it("Year N headings are years, never converted from semesters", () => {
    const ySem = detectProgrammeDuration(
      "Year 1 Semester 1\nYear 1 Semester 2\nYear 2 Semester 1\nYear 2 Semester 2\nYear 3 Semester 1\nYear 3 Semester 2",
    );
    assert.equal(ySem.years, 3);
    assert.equal(ySem.unit, "year");
    assert.equal(ySem.maxTerm, 3);
    assert.equal(detectProgrammeDuration("Year 1 Part I\nYear 1 Part II\nYear 2 Part I\nYear 2 Part II").years, 2);
    // Repeats count once: the highest unique number, not how many times it appears.
    const repeats = detectProgrammeDuration(["Year 1", "Year 1", "Year 1 results", "Year 2", "Year 2", "Year 2 results"].join("\n"));
    assert.equal(repeats.years, 2);
  });

  it("a header that disagrees with Year headings is still a conflict (in years)", () => {
    const r = detectProgrammeDuration("Programme length: 3 years\nYear 1\nYear 2\nYear 3\nYear 4");
    assert.equal(r.years, null);
    assert.equal(r.conflicts[0]?.message, "Duration conflict: header says 3 years, transcript shows 4 years");
  });

  it("a Level-led transcript still reads Level numbers (Sri Lanka Level 1–4, Level 100–400)", () => {
    assert.equal(detectProgrammeDuration("Level 1 Semester 1\nLevel 2 Semester 2\nLevel 4 Semester 2").years, 4);
  });

  it("UK header text is read as written", () => {
    assert.equal(parseHeaderDurationYears(UK_YEAR_BLOCKS_PROGRAMME_LENGTH)?.years, 3);
  });

  it("highest number, not the count of blocks: Semester 1, 2 and 8 visible → 4 years", () => {
    const r = detectProgrammeDuration("Semester 1\nMaths A\nSemester 2\nPhysics B\nSemester 8\nProject A");
    assert.equal(r.years, 4);
    assert.equal(r.maxTerm, 8);
  });

  it("semesters round up: highest 7 → 4 years; trimesters: highest 10 → 4 years", () => {
    assert.equal(detectProgrammeDuration("Semester 1\nSemester 7").years, 4);
    assert.equal(detectProgrammeDuration("Trimester 1\nTrimester 10").years, 4);
  });

  it("roman I–XII, ordinals and OCR variants are read", () => {
    assert.equal(detectProgrammeDuration("Semester I\nSemester XII").maxTerm, 12);
    assert.equal(detectProgrammeDuration("First Semester\nEighth Semester").maxTerm, 8);
    assert.equal(detectProgrammeDuration("1st Sem\nSem. 6").maxTerm, 6);
    assert.equal(detectProgrammeDuration("SEMESTER-1\nSEMESTER-4").maxTerm, 4);
  });

  it("Level 100–400 → 4 years; 'Year 3 Part II' → 3 years", () => {
    assert.equal(detectProgrammeDuration("Level 100\nLevel 200\nLevel 300\nLevel 400").years, 4);
    assert.equal(detectProgrammeDuration("Year I Part I\nYear II Part II\nYear III Part II").years, 3);
  });

  it("'after 4th semester' and GPA glue ('9.9Semester CH') are not headings", () => {
    assert.equal(detectProgrammeDuration("Semester 1\nSemester 2\nTraining (after 4th semester)").maxTerm, 2);
    assert.equal(detectProgrammeDuration("Semester 1\nSemester 2\nRock Mechanics 9.9Semester CH: 16.0").maxTerm, 2);
  });

  it("nothing printed → null, never a guess", () => {
    const r = detectProgrammeDuration("Bachelor of Science\nName: A Student\nMaths A");
    assert.equal(r.years, null);
    assert.equal(r.source, null);
  });
});

// ---------------------------------------------------------------------------
// Live path: countDuration → Verify details summary → Gate 1
// ---------------------------------------------------------------------------

const voc = listVocationalOccupations();
const ENG = ["Engineering Mathematics", "Thermodynamics", "Fluid Mechanics", "Machine Design", "Heat Transfer", "Final Year Project"];
/** Subject rows the model returns with no period (the text carries the headings). */
const rows = (): ExtractedSubjectRow[] =>
  ENG.map((name) => ({
    name,
    code: null,
    credits: "3",
    grade: null,
    yearOrSemester: null,
    qualification: "bachelor",
    sourceSnippet: null,
    isRepeat: false,
  }));
const bachelor = (text: string): QualificationInfo => ({
  level: "bachelor",
  rawLevel: "bachelor",
  title: "Bachelor of Engineering in Electrical Engineering",
  texts: [text],
});

describe("live path reports exactly the detector's result", () => {
  for (const c of CASES) {
    it(`countDuration + summary: ${c.name} → ${c.years}`, () => {
      const count = countDuration(rows(), { texts: [c.text] });
      assert.equal(count.countedYears, c.years);
      assert.equal(count.method.split(";")[0], c.source);
      assert.equal(count.source, "terms");
      assert.equal(isReliableCount(count), true);
      if (c.missing?.length) assert.match(count.method, /semesters 1–2 not shown on the transcript/);
      const [s] = buildQualificationSummaries([bachelor(c.text)], rows(), []);
      assert.equal(s!.transcript.countedYears, c.years);
      assert.equal(s!.effective.countedYears, c.years);
      assert.equal(s!.durationCheck.status, "transcript");
      assert.equal(s!.transcript.conflict, null);
    });
  }

  it("Barinder real layout: summary shows 8 semesters, not 'Not available'", () => {
    const [s] = buildQualificationSummaries([bachelor(BARINDER_OCR_ORDINAL_SEMESTERS)], rows(), []);
    assert.equal(s!.transcript.countedYears, 4);
    assert.equal(s!.transcript.terms, 8);
    assert.equal(s!.transcript.unit, "semester");
    assert.equal(s!.durationCheck.ok, true);
  });

  it("conflict: no years, conflict status + message on Verify details, never High", () => {
    const count = countDuration(rows(), { texts: [HEADER_3_VS_SEMESTER_VIII] });
    assert.equal(count.countedYears, null);
    assert.equal(count.conflict?.message, "Duration conflict: header says 3 years, transcript shows 8 semesters");
    assert.equal(isReliableCount(count), false);
    const [s] = buildQualificationSummaries([bachelor(HEADER_3_VS_SEMESTER_VIII)], rows(), []);
    assert.equal(s!.transcript.countedYears, null);
    assert.equal(s!.effective.countedYears, null);
    assert.equal(s!.durationCheck.status, "conflict");
    assert.equal(s!.durationCheck.ok, false);
    assert.match(s!.durationCheck.message, /^Duration conflict: header says 3 years, transcript shows 8 semesters\./);
    assert.equal(s!.transcript.conflict?.headerYears, 3);
    assert.equal(s!.transcript.conflict?.blockMax, 8);
  });

  it("conflict → Gate 1 manual review with reason DURATION_CONFLICT (also when sent to manual review)", () => {
    const g = evaluateGate1({ qualifications: [bachelor(HEADER_3_VS_SEMESTER_VIII)], rows: rows(), vocational: voc });
    assert.equal(g.result, "manual_review");
    assert.equal(g.durationUncertain?.reasonCode, "DURATION_CONFLICT");
    assert.match(g.durationUncertain?.reasonMessage ?? "", /header says 3 years, transcript shows 8 semesters/);

    const sent = evaluateGate1({
      qualifications: [bachelor(HEADER_3_VS_SEMESTER_VIII)],
      rows: rows(),
      vocational: voc,
      durationManualReview: true,
    });
    assert.equal(sent.result, "manual_review");
    assert.equal(sent.durationUncertain?.reasonCode, "DURATION_CONFLICT");
    assert.equal(sent.durationUnknown ?? null, null);
  });

  it("an assessor entry clears the conflict (the only thing that may replace the detector)", () => {
    const g = evaluateGate1({
      qualifications: [{ ...bachelor(HEADER_3_VS_SEMESTER_VIII), countedYearsOverride: 4 }],
      rows: rows(),
      vocational: voc,
    });
    assert.notEqual(g.durationUncertain?.reasonCode, "DURATION_CONFLICT");
    assert.equal(g.qualifications[0]?.durationSource, "manual");
    assert.equal(g.qualifications[0]?.durationYears, 4);
  });
});
