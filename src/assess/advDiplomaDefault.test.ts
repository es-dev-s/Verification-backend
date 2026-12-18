import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assessExtractedSubjects, checkOccupation } from "./assessCase.js";
import { evidenceConfig } from "./evidenceConfig.js";
import { evaluateGate1, openTracks } from "./gate1.js";
import { listVocationalOccupations } from "./loadRubric.js";
import type { QualificationInfo } from "./qualificationCheck.js";
import { subjectNameToExtractedRow, type ExtractedSubjectRow, type QualificationType } from "./schemas.js";
import { buildQualificationSummaries } from "./transcriptData.js";

const voc = listVocationalOccupations();

const ENG = [
  "Engineering Mathematics I",
  "Engineering Physics",
  "Engineering Mechanics",
  "Engineering Drawing",
  "Thermodynamics",
  "Fluid Mechanics",
  "Strength of Materials",
  "Machine Design",
  "Heat Transfer",
  "Manufacturing Processes",
  "Control Systems",
  "Final Year Project",
];

/** Engineering subjects with no year / semester and no credits: nothing to count. */
const engRows = (qualification: QualificationType): ExtractedSubjectRow[] =>
  ENG.map((name) => ({
    name,
    code: null,
    credits: null,
    grade: null,
    yearOrSemester: null,
    qualification,
    sourceSnippet: null,
    isRepeat: false,
  }));

const gate = (q: QualificationInfo, rows: ExtractedSubjectRow[]) =>
  evaluateGate1({ qualifications: [q], rows, vocational: voc });

const advDip: QualificationInfo = { level: "advanced_diploma", title: "Advanced Diploma of Engineering (Mechanical)" };

describe("Australian Advanced Diploma outcomes", () => {
  const australian = { ...advDip, country: "Australia" };
  const rowsWith = (entryStatus: string) => {
    const rows = engRows("advanced_diploma").map((row) => ({ ...row, grade: "C" }));
    const outcome = subjectNameToExtractedRow(ENG[0]!, null, { entryStatus });
    return [{ ...rows[0]!, grade: outcome.grade }, ...rows.slice(1)];
  };

  for (const [outcome, grade, reason] of [
    ["Recognition of Prior Learning", "RPL", /Recognition of Prior Learning \(RPL\)/],
    ["Credit Transfer", "CT", /Credit Transfer \(CT\)/],
  ] as const) {
    it(`routes one ${grade} among competent units to manual review without ANZSCO`, () => {
      const rows = rowsWith(outcome);
      const qualifications = [{ ...australian, countedYearsOverride: 0.5 }];
      const result = assessExtractedSubjects(rows, { qualifications });
      assert.equal(result.gate1?.result, "manual_review");
      assert.match(result.gate1!.reason, reason);
      assert.match(result.gate1!.reason, /no ANZSCO suggestion or match percentage was generated/);
      assert.match(result.gate1!.reason, /check the unit results against the original transcript/);
      assert.equal(rows[0]!.grade, grade);
      assert.equal(result.anzscoCode, null);
      assert.deepEqual(result.candidates, []);
      assert.ok(result.gate1?.tracks.every((track) => track.anzscoCodes.length === 0));
    });
  }

  it("keeps Competent on the normal path even when the transcript defines RPL and CT", () => {
    const q = { ...australian, texts: ["Legend: C = Competent, CT = Credit Transfer, RPL = Recognition of Prior Learning"] };
    const rows = rowsWith("Competent (C)");
    assert.equal(rows[0]!.grade, "C");
    assert.equal(gate(q, rows).result, "open");
  });

  for (const grade of ["NYC", "NC", "Pass", null]) {
    it(`blocks automatic matching when a unit result is ${grade ?? "blank"}`, () => {
      const rows = rowsWith("Competent");
      rows[0]!.grade = grade;
      const result = assessExtractedSubjects(rows, { qualifications: [australian] });
      assert.equal(result.gate1?.result, "manual_review");
      assert.equal(result.anzscoCode, null);
      assert.deepEqual(result.candidates, []);
    });
  }

  it("requires unit evidence and a complete read", () => {
    assert.equal(gate(australian, []).result, "manual_review");
    assert.equal(gate({ ...australian, incompleteUnitRead: true }, rowsWith("Competent")).result, "manual_review");
  });

  it("recovers RPL from a saved transcript whose grade was previously collapsed into credit transfer", () => {
    const q = { ...australian, texts: ["MEM23004 Engineering Mathematics I RPL\nMEM23005 Engineering Physics C"] };
    const rows = engRows("advanced_diploma");
    rows[0]!.grade = "Credit transfer";
    assert.match(gate(q, rows).reason, /Recognition of Prior Learning \(RPL\)/);
  });

  it("reports both RPL and CT when both are recorded", () => {
    const q = { ...australian, texts: ["Qualification outcome: CT"] };
    const result = gate(q, rowsWith("RPL"));
    assert.equal(result.result, "manual_review");
    assert.match(result.reason, /Recognition of Prior Learning \(RPL\) and Credit Transfer \(CT\)/);
  });

  it("blocks an explicit ANZSCO check and a saved manual selection", () => {
    const rows = engRows("advanced_diploma");
    rows[0]!.grade = "RPL";
    const qualifications = [australian];
    const occupationId = "233512";
    const manualSelection = { occupationId, anzscoCode: occupationId, title: "Mechanical Engineer", source: "user" as const };
    assert.equal(checkOccupation(rows, { qualifications }, occupationId), null);
    for (const options of [{ occupationId }, { manualSelection }]) {
      const result = assessExtractedSubjects(rows, { qualifications, ...options });
      assert.equal(result.gate1?.result, "manual_review");
      assert.equal(result.anzscoCode, null);
      assert.deepEqual(result.candidates, []);
      assert.ok(!result.assessorSelected);
    }
  });

  it("leaves a single CT on an overseas Advanced Diploma under its existing rules", () => {
    assert.equal(gate({ ...advDip, country: "Canada" }, rowsWith("Credit Transfer")).result, "open");
  });
});

describe("Advanced Diploma: default duration when none is found", () => {
  it("config: the default is 1 year", () => {
    assert.equal(evidenceConfig.gate.advancedDiplomaDefaultYears, 1);
  });

  it("no assessor entry, no printed periods, no credits → 1 year (default), Engineering Associate opens", () => {
    const g = gate(advDip, engRows("advanced_diploma"));
    assert.equal(g.result, "open");
    assert.equal(g.rule, 5);
    assert.deepEqual(
      openTracks(g).map((t) => t.track),
      ["engineering_associate"],
    );
    const q = g.qualifications[0]!;
    assert.equal(q.durationYears, 1);
    assert.equal(q.durationSource, "default");
    assert.equal(q.countedYears, null);
    assert.match(g.reason, /1 year \(default: no duration found on the transcript\)/);
  });

  it("assessor entered 0.5 years → not eligible (the entry wins over the default)", () => {
    const g = gate({ ...advDip, countedYearsOverride: 0.5 }, engRows("advanced_diploma"));
    assert.equal(g.result, "not_eligible");
    assert.equal(g.rule, 1);
    assert.equal(g.qualifications[0]!.durationSource, "manual");
    assert.deepEqual(openTracks(g), []);
  });

  it("assessor entered 2 years → used as entered, not the default", () => {
    const g = gate({ ...advDip, countedYearsOverride: 2 }, engRows("advanced_diploma"));
    assert.equal(g.rule, 5);
    assert.equal(g.qualifications[0]!.durationYears, 2);
    assert.equal(g.qualifications[0]!.durationSource, "manual");
  });

  it("Associate Degree with no duration → still manual review", () => {
    const g = gate({ level: "associate_degree", title: "Associate Degree in Engineering" }, engRows("associate_degree"));
    assert.equal(g.result, "manual_review");
    assert.equal(g.qualifications[0]!.durationSource, "none");
    assert.equal(g.qualifications[0]!.durationYears, null);
  });

  it("Bachelor with no duration → still manual review", () => {
    const g = gate({ level: "bachelor", title: "Bachelor of Engineering" }, engRows("bachelor"));
    assert.equal(g.result, "manual_review");
    assert.equal(g.qualifications[0]!.durationSource, "none");
  });

  it("Transcript data shows 1 year with a default status", () => {
    const [s] = buildQualificationSummaries([advDip], engRows("advanced_diploma"), []);
    assert.equal(s!.basis, "default");
    assert.equal(s!.effective.countedYears, 1);
    assert.equal(s!.transcript.countedYears, null);
    assert.equal(s!.durationCheck.status, "default");
    assert.equal(s!.durationCheck.ok, true);
    assert.match(s!.durationCheck.message, /^1 year \(default: no duration found on the transcript\)/);
  });

  it("Transcript data: Associate Degree with no duration stays missing", () => {
    const [s] = buildQualificationSummaries(
      [{ level: "associate_degree", title: "Associate Degree in Engineering" }],
      engRows("associate_degree"),
      [],
    );
    assert.equal(s!.basis, "none");
    assert.equal(s!.effective.countedYears, null);
    assert.equal(s!.durationCheck.status, "missing");
  });
});
