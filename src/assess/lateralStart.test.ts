/**
 * Lateral-entry starting term: one source of truth with the duration detector
 * (lowest unique term number across every page). Synthetic fixtures only.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LATERAL_FIELD, startPeriodOf, transcriptStartPeriod } from "./lateralEntry.js";
import type { QualificationInfo } from "./qualificationCheck.js";
import type { ExtractedSubjectRow } from "./schemas.js";
import { lateralEntryForCase } from "./transcriptData.js";

function sub(name: string, yearOrSemester: string | null): ExtractedSubjectRow {
  return {
    name,
    code: null,
    credits: null,
    grade: "A",
    yearOrSemester,
    qualification: "bachelor",
    sourceSnippet: null,
    isRepeat: false,
  };
}

const bachelor = (texts: string[]): QualificationInfo => ({
  level: "bachelor",
  rawLevel: "bachelor",
  title: "Bachelor of Technology (Electrical Engineering)",
  texts,
});

const AT = "2026-12-01T00:00:00.000Z";
const answers = (answer: "yes" | "no", confirm?: "yes" | "no") => [
  {
    field: LATERAL_FIELD,
    degreeLevel: "bachelor",
    finalValue: JSON.stringify({
      answer: { value: answer, at: AT },
      confirm: confirm ? { value: confirm, at: AT } : null,
    }),
    extractedValue: null,
    alternatives: [],
  },
] as never;

/**
 * Barinder-like B.Tech (made-up names): semesters 1–4 on page 1, a
 * "Semester 5–8" page, and a consolidated sheet repeating 5–8. The model
 * labels most rows with exam dates and only some with FIFTH / SEVENTH Semester.
 */
const BARINDER_LIKE_PAGES = `
--- page 1 ---
OFFICIAL TRANSCRIPT
Bachelor of Technology (Electrical Engineering)
Name: Sample Candidate (synthetic)
FIRST Semester EDP No. 100000001 Nov-2014
Engineering Mathematics-I (XTAM-101)
SECOND Semester EDP No. 100000002 April-2015
Engineering Mathematics-II (XTAM-102)
THIRD Semester EDP No. 100000003 Nov-2015
Circuit Theory (XTEE-301)
MM FOURTH Semester EDP No. 100000004 Apr-2016
Asynchronous Machines (XTEE-401)
--- page 2 ---
Semester 5 – 8
FIFTH Semester EDP No. 100000005 Nov-2016
Synchronous Machines (XTEE-501)
Industrial Training (Undertaken after 4th semester)
SIXTH Semester EDP No. 100000006 Apr-2017
Electric Power Utilization (XTEE-601)
SEVENTH Semester EDP No. 100000007 Nov-2017
Power System Analysis (XTEE-701)
EIGHTH Semester EDP No. 100000008 Apr-2018
Project Work (XTEE-807)
--- page 3 ---
CONSOLIDATED RESULT SHEET
FIFTH Semester  SIXTH Semester  SEVENTH Semester  EIGHTH Semester
Total Marks Obtained:
`.trim();

const barinderRows = (): ExtractedSubjectRow[] => [
  ...Array.from({ length: 10 }, (_, i) => sub(`Year one subject ${i}`, "Nov-2014")),
  ...Array.from({ length: 10 }, (_, i) => sub(`Year two subject ${i}`, "Apr-2016")),
  ...Array.from({ length: 8 }, (_, i) => sub(`Fifth semester subject ${i}`, "FIFTH Semester")),
  ...Array.from({ length: 6 }, (_, i) => sub(`Seventh semester subject ${i}`, "SEVENTH Semester")),
];

/** Real lateral entry (made-up data): the degree transcript prints SEM 3–8 only. */
const LATERAL_SEM_3_TEXT = `
--- page 1 ---
STATEMENT OF GRADES
Bachelor of Engineering (Electronics and Communication)
Name: Lateral Candidate (synthetic)
SEM : 3
EC301 Network Theory BB
SEM : 4
EC401 Signals and Systems AB
--- page 2 ---
SEM : 5
EC501 Digital Communication BB
SEM : 6
EC601 Microprocessors AA
SEM : 7
EC701 VLSI Design BB
SEM : 8
EC801 Project AA
`.trim();

const lateralRows = (): ExtractedSubjectRow[] =>
  [3, 4, 5, 6, 7, 8].flatMap((s) => [sub(`Subject ${s}a`, `SEM : ${s}`), sub(`Subject ${s}b`, `SEM : ${s}`)]);

describe("lateral-entry start = lowest term across the whole transcript", () => {
  it("Barinder-like: rows alone suggest semester 5, the transcript shows 1–8", () => {
    assert.equal(startPeriodOf(barinderRows())?.index, 5, "the row labels alone mislead");
    assert.deepEqual(transcriptStartPeriod(barinderRows(), [BARINDER_LIKE_PAGES]), { index: 1, label: "semester 1" });
  });

  it("Barinder-like: full 1–8 at 4 years → no question, no flag", () => {
    const view = lateralEntryForCase({ infos: [bachelor([BARINDER_LIKE_PAGES])], rows: barinderRows(), fieldSources: [] });
    assert.equal(view?.durationYears, 4);
    assert.equal(view?.startPeriod, "semester 1");
    assert.equal(view?.route, 1);
    assert.equal(view?.step, "done");
    assert.equal(view?.flagged, false);
    assert.equal(view?.contradiction.reasons.some((r) => /starts at/.test(r)), false);
  });

  it("Barinder-like: earlier No / No answers are not flagged any more", () => {
    const view = lateralEntryForCase({
      infos: [bachelor([BARINDER_LIKE_PAGES])],
      rows: barinderRows(),
      fieldSources: answers("no", "no"),
    });
    assert.equal(view?.route, 1);
    assert.equal(view?.flagged, false);
    assert.doesNotMatch(view?.reason ?? "", /flagged|starts at semester/);
  });

  it("real lateral transcript starting at semester 3 → asks the question", () => {
    assert.deepEqual(transcriptStartPeriod(lateralRows(), [LATERAL_SEM_3_TEXT]), { index: 3, label: "semester 3" });
    const view = lateralEntryForCase({ infos: [bachelor([LATERAL_SEM_3_TEXT])], rows: lateralRows(), fieldSources: [] });
    assert.equal(view?.durationYears, 4);
    assert.equal(view?.startPeriod, "semester 3");
    assert.equal(view?.step, "ask");
  });

  it("real lateral: Yes asks for the earlier-study upload", () => {
    const view = lateralEntryForCase({
      infos: [bachelor([LATERAL_SEM_3_TEXT])],
      rows: lateralRows(),
      fieldSources: answers("yes"),
    });
    assert.equal(view?.step, "upload");
  });

  it("real lateral: No is re-confirmed, and No again is flagged (manual review)", () => {
    const once = lateralEntryForCase({ infos: [bachelor([LATERAL_SEM_3_TEXT])], rows: lateralRows(), fieldSources: answers("no") });
    assert.equal(once?.step, "reconfirm");
    assert.ok(once?.contradiction.reasons.includes("the transcript starts at semester 3"));
    const twice = lateralEntryForCase({
      infos: [bachelor([LATERAL_SEM_3_TEXT])],
      rows: lateralRows(),
      fieldSources: answers("no", "no"),
    });
    assert.equal(twice?.route, 2);
    assert.equal(twice?.flagged, true);
    assert.match(twice?.reason ?? "", /the transcript starts at semester 3/);
  });

  it("no term heading anywhere → no start (never guessed)", () => {
    assert.equal(transcriptStartPeriod([sub("A", null), sub("B", null)], ["Bachelor of Science\nMaths A"]), null);
  });
});
