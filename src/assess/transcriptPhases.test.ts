import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Fastify from "fastify";
import { prisma } from "../lib/prisma.js";
import {
  deriveAwardDetails,
  displayDegreeTitle,
  fieldOfStudyFromTitle,
  parseAwardLevel,
} from "./awardDetails.js";
import { matchStudyFieldText } from "./fieldOfStudyList.js";
import { evaluateGate1 } from "./gate1.js";
import { listVocationalOccupations } from "./loadRubric.js";
import type { QualificationInfo } from "./qualificationCheck.js";
import { completionYearOf } from "./qualificationYear.js";
import { assessRoutes } from "./routes.js";
import { withTermIndex } from "./qualificationEvidence.js";
import type { ExtractedSubjectRow } from "./schemas.js";
import {
  buildQualificationSummaries,
  gateOverridesOf,
  overridesFor,
  qualificationInfosFor,
  TRANSCRIPT_FIELDS,
} from "./transcriptData.js";
import { experienceEligibleFrom, postQualificationSpan } from "./workExperience.js";

const voc = listVocationalOccupations();

it("saves and clears a valid completion date and returns recalculated experience", async (t) => {
  const level = "bachelor" as const;
  let savedDate: string | null = null;
  const caseMethods = { findFirst: prisma.case.findFirst, findUnique: prisma.case.findUnique };
  const fieldMethods = { findFirst: prisma.fieldSource.findFirst, upsert: prisma.fieldSource.upsert };
  t.after(() => {
    Object.assign(prisma.case, caseMethods);
    Object.assign(prisma.fieldSource, fieldMethods);
  });
  Object.assign(prisma.case, {
    findFirst: async () => ({ id: "completion-case" }),
    findUnique: async () => ({
      id: "completion-case",
      selectedDegreeLevels: [level],
      qualifications: [{ degreeLevel: level, degreeTitle: "Bachelor of Engineering", completionYear: 2020 }],
      documents: [],
      extractedSubjects: [],
      experienceRows: [{ title: "Engineer", start: "Jan 2021", end: "Dec 2022" }],
      assessment: null,
      fieldSources: [fs(TRANSCRIPT_FIELDS.completionDate, savedDate)],
    }),
  });
  Object.assign(prisma.fieldSource, {
    findFirst: async () => null,
    upsert: async ({ update }: { update: { finalValue: string | null } }) => {
      savedDate = update.finalValue;
      return {};
    },
  });
  const app = Fastify().decorateRequest("clientId", "test-client");
  t.after(() => app.close());
  await app.register(assessRoutes);
  const save = (completionDate: string | null) => app.inject({
    method: "PUT",
    url: "/cases/completion-case/transcript-data/overrides",
    payload: { degreeLevel: level, completionDate },
  });

  assert.equal((await save("2021-02-29")).statusCode, 400);
  const corrected = await save("2021-03-24");
  assert.equal(corrected.statusCode, 200, corrected.body);
  assert.equal(corrected.json().qualifications[0].overrides.completionDate, "2021-03-24");
  assert.deepEqual(corrected.json().workExperienceEligibility, { from: "2021-04", months: 0 });

  const cleared = await save(null);
  assert.equal(cleared.statusCode, 200, cleared.body);
  assert.equal(cleared.json().qualifications[0].overrides.completionDate, null);
  assert.deepEqual(cleared.json().workExperienceEligibility, { from: "2021-01", months: 24 });
});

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

function sub(name: string, yearOrSemester: string | null = null): ExtractedSubjectRow {
  return {
    name,
    code: null,
    credits: "3",
    grade: null,
    yearOrSemester,
    qualification: "bachelor",
    sourceSnippet: null,
    isRepeat: false,
  };
}

/** ENG subjects spread over `semesters` semesters (final project in the last one). */
const withSemesters = (semesters: number) =>
  ENG.map((n, i) => {
    const sem = n === "Final Year Project" ? semesters : Math.min(semesters, Math.floor((i * semesters) / (ENG.length - 1)) + 1);
    return sub(n, `Year ${Math.ceil(sem / 2)} Semester ${sem % 2 === 0 ? 2 : 1}`);
  }).map(withTermIndex);
const noTerms = () => ENG.map((n) => sub(n));

const bachelor = (extra: Partial<QualificationInfo> = {}): QualificationInfo => ({
  level: "bachelor",
  rawLevel: "bachelor",
  title: "Bachelor of Engineering in Mechanical Engineering",
  ...extra,
});

const fs = (field: string, finalValue: string | null, degreeLevel: string | null = "bachelor") => ({
  field,
  degreeLevel,
  extractedValue: null,
  finalValue,
});

describe("Phase 1: award level and field of study", () => {
  it("derives award, AQF level and field of study from the title", () => {
    const d = deriveAwardDetails({ degreeLevel: "bachelor", title: "Bachelor of Engineering (Honours) in Civil Engineering" });
    assert.equal(d.awardLevel, "honours");
    assert.equal(d.aqfLevel, 8);
    assert.equal(d.fieldOfStudy, "Civil Engineering");
    const m = deriveAwardDetails({ degreeLevel: "master", title: "Master of Engineering" });
    assert.equal(m.awardLevel, "master");
    assert.equal(m.aqfLevel, 9);
  });

  it("reads the field of study from common title shapes", () => {
    assert.equal(fieldOfStudyFromTitle("Bachelor of Civil Engineering"), "Civil Engineering");
    assert.equal(fieldOfStudyFromTitle("B.Tech Mechanical Engineering"), "Mechanical Engineering");
    assert.equal(fieldOfStudyFromTitle("Bachelor of Science Computer Science"), "Computer Science");
    assert.equal(fieldOfStudyFromTitle("Bachelor of Engineering"), null);
    assert.equal(fieldOfStudyFromTitle("Bachelor of Science"), null);
    assert.equal(fieldOfStudyFromTitle(null), null);
  });

  it("reads ME Electrical as Master of Engineering + Electrical", () => {
    assert.equal(fieldOfStudyFromTitle("ME Electrical"), "Electrical");
    assert.equal(fieldOfStudyFromTitle("Master of Engineering (Electrical)"), "Electrical");
    // Specialisation stays in the shown title (not truncated to bare award).
    assert.equal(
      displayDegreeTitle("Master of Engineering (Electrical)"),
      "Master of Engineering (Electrical)",
    );
    const d = deriveAwardDetails({
      degreeLevel: "master",
      title: "Master of Engineering (Electrical)",
    });
    assert.equal(d.awardLevel, "master");
    assert.equal(d.aqfLevel, 9);
    assert.equal(d.fieldOfStudy, "Electrical");
  });

  it("reads the field from a branch line when the title has no specialisation", () => {
    const d = deriveAwardDetails({
      degreeLevel: "bachelor",
      title: "Bachelor of Science",
      texts: ["Name: A. Student\nBranch: Mechanical Engineering\nSemester 1"],
    });
    assert.equal(d.awardLevel, "bachelor");
    assert.equal(d.fieldOfStudy, "Mechanical Engineering");
  });

  it("strips Student/Major labels and keeps Australian specialisations for field + AQF", () => {
    const student = deriveAwardDetails({
      degreeLevel: "bachelor",
      title: "Bachelor of Engineering (Honours) Student",
    });
    assert.equal(student.awardLevel, "honours");
    assert.equal(student.aqfLevel, 8);
    assert.notEqual(student.fieldOfStudy, "Student");
    assert.equal(student.fieldOfStudy, null);

    const major = deriveAwardDetails({
      degreeLevel: "bachelor",
      title: "Bachelor of Science in Mechatronics Engineering Major",
    });
    assert.equal(major.fieldOfStudy, "Mechatronics Engineering");
    assert.equal(matchStudyFieldText(major.fieldOfStudy)?.id, "mechatronics");

    const ausMech = deriveAwardDetails({
      degreeLevel: "bachelor",
      title: "Bachelor of Engineering (Honours) (Mechanical)",
    });
    assert.equal(
      displayDegreeTitle("Bachelor of Engineering (Honours) (Mechanical)"),
      "Bachelor of Engineering (Honours) (Mechanical)",
    );
    assert.equal(ausMech.awardLevel, "honours");
    assert.equal(ausMech.aqfLevel, 8);
    assert.equal(ausMech.fieldOfStudy, "Mechanical");
    assert.equal(matchStudyFieldText(ausMech.fieldOfStudy)?.id, "mechanical");
    assert.notEqual(matchStudyFieldText("Engineering")?.id, "electrical_electronics");

    const engMgmt = deriveAwardDetails({
      degreeLevel: "bachelor",
      title: "Bachelor of Engineering in Engineering Management",
    });
    assert.equal(
      displayDegreeTitle("Bachelor of Engineering in Engineering Management"),
      "Bachelor of Engineering in Engineering Management",
    );
    assert.equal(engMgmt.fieldOfStudy, "Engineering Management");
    // No exact dropdown option — leave empty (never default Electrical & Electronics).
    assert.equal(matchStudyFieldText(engMgmt.fieldOfStudy), null);
  });

  it("parses stored award values", () => {
    assert.equal(parseAwardLevel("diploma"), "diploma");
    assert.equal(parseAwardLevel("unknown"), null);
    assert.equal(parseAwardLevel("nonsense"), null);
    assert.equal(parseAwardLevel(null), null);
  });
});

describe("Phase 2: transcript summary", () => {
  it("counts duration, credits and the final-year project", () => {
    const [s] = buildQualificationSummaries([bachelor()], withSemesters(8), []);
    assert.equal(s!.transcript.countedYears, 4);
    assert.equal(s!.transcript.terms, 8);
    assert.equal(s!.transcript.creditTotal, 36);
    assert.equal(s!.effective.finalProject?.title, "Final Year Project");
    assert.equal(s!.effective.finalProject?.inFinalYear, true);
    assert.equal(s!.basis, "counted");
    assert.equal(s!.subjectCount, ENG.length);
  });

  it("uses saved overrides (null = transcript value)", () => {
    const sources = [
      fs(TRANSCRIPT_FIELDS.creditTotal, "120"),
      fs(TRANSCRIPT_FIELDS.finalProject, "Capstone design"),
      fs(TRANSCRIPT_FIELDS.engineeringShare, "0.8"),
      fs(TRANSCRIPT_FIELDS.countedYears, null),
    ];
    assert.deepEqual(overridesFor(sources, "bachelor"), {
      countedYears: null,
      creditTotal: 120,
      finalProject: "Capstone design",
      engineeringShare: 0.8,
      completionDate: null,
    });
    const [s] = buildQualificationSummaries([bachelor()], withSemesters(8), sources);
    assert.equal(s!.effective.creditTotal, 120);
    assert.equal(s!.effective.finalProject?.title, "Capstone design");
    assert.equal(s!.effective.engineeringShare, 0.8);
    assert.equal(s!.effective.countedYears, 4);
  });
});

describe("Phase 3: duration from Transcript data (no Step 1 duration)", () => {
  it("counted from the printed semesters", () => {
    const [s] = buildQualificationSummaries([bachelor()], withSemesters(8), []);
    assert.equal(s!.durationCheck.status, "transcript");
    assert.equal(s!.durationCheck.ok, true);
    assert.equal(s!.effective.countedYears, 4);
  });

  it("the assessor's entry in Transcript data wins over the count", () => {
    const sources = [fs(TRANSCRIPT_FIELDS.countedYears, "3")];
    const [s] = buildQualificationSummaries([bachelor()], withSemesters(8), sources);
    assert.equal(s!.basis, "manual");
    assert.equal(s!.effective.countedYears, 3);
    assert.equal(s!.durationCheck.status, "edited");
    assert.equal(s!.durationCheck.ok, true);
  });

  it("nothing to count and nothing entered: missing, prompts for an entry", () => {
    const [s] = buildQualificationSummaries([bachelor()], noTerms(), []);
    assert.equal(s!.basis, "none");
    assert.equal(s!.effective.countedYears, null);
    assert.equal(s!.durationCheck.status, "missing");
    assert.equal(s!.durationCheck.ok, false);
    assert.match(s!.durationCheck.message, /couldn't be determined|manual review|programme length/i);
  });

  it("an old stored Step 1 duration is ignored", () => {
    const quals = [
      { degreeLevel: "bachelor", degreeTitle: "Bachelor of Engineering", durationYears: 4, country: null, institution: null },
    ];
    const infos = qualificationInfosFor(quals, [], []);
    assert.equal(infos[0]!.countedYearsOverride ?? null, null);
    const [s] = buildQualificationSummaries(infos, noTerms(), []);
    assert.equal(s!.durationCheck.status, "missing");
    const g = evaluateGate1({ qualifications: infos, rows: noTerms(), vocational: voc });
    assert.equal(g.result, "manual_review");
  });

  it("no terms but a credit total: years converted from credits, with a flag", () => {
    const sources = [fs(TRANSCRIPT_FIELDS.creditTotal, "120")];
    const [s] = buildQualificationSummaries([bachelor()], noTerms(), sources);
    assert.equal(s!.basis, "counted");
    assert.equal(s!.effective.countedYears, 4);
    assert.equal(s!.creditConversion, "Converted from credits (120 credits ÷ 30 per year)");
    assert.equal(s!.basisLabel, s!.creditConversion);
    assert.equal(s!.durationCheck.status, "credits");
  });

  it("a manual counted duration wins over the credit conversion", () => {
    const sources = [fs(TRANSCRIPT_FIELDS.creditTotal, "120"), fs(TRANSCRIPT_FIELDS.countedYears, "3.5")];
    const [s] = buildQualificationSummaries([bachelor()], noTerms(), sources);
    assert.equal(s!.basis, "manual");
    assert.equal(s!.effective.countedYears, 3.5);
    assert.equal(s!.creditConversion, null);
  });

  it("printed semesters win over the credit total", () => {
    const sources = [fs(TRANSCRIPT_FIELDS.creditTotal, "240")];
    const [s] = buildQualificationSummaries([bachelor()], withSemesters(8), sources);
    assert.equal(s!.effective.countedYears, 4);
    assert.equal(s!.creditConversion, null);
  });
});

describe("Assessor values reach Gate 1", () => {
  const quals = [
    {
      degreeLevel: "bachelor",
      degreeTitle: "Bachelor of Engineering in Mechanical Engineering",
      durationYears: 3,
      country: null,
      institution: null,
    },
  ];

  it("award level and counted duration overrides", () => {
    const sources = [fs("awardLevel", "honours"), fs(TRANSCRIPT_FIELDS.countedYears, "3")];
    const infos = qualificationInfosFor(quals, [], sources);
    assert.equal(infos[0]!.awardOverride, "honours");
    assert.equal(infos[0]!.countedYearsOverride, 3);
    const g = evaluateGate1({ qualifications: infos, rows: withSemesters(8), vocational: voc });
    assert.equal(g.qualifications[0]!.award, "honours");
    assert.equal(g.qualifications[0]!.countedYears, 3);
    assert.equal(g.qualifications[0]!.durationYears, 3);
    assert.ok(gateOverridesOf(infos));
  });

  it("uses the saved completion date for eligibility and restores the detected date when cleared", () => {
    const qualifications = [{ ...quals[0]!, completionYear: 2020 }];
    const transcripts = [{ id: "transcript", degreeLevel: "bachelor", text: "Completion date: June 2020", createdAt: new Date() }];
    const now = new Date(2026, 10, 1);
    const role = { title: "Mechanical Engineer", start: "Jul 2020", end: "Dec 2022" };
    const sources = [fs(TRANSCRIPT_FIELDS.completionDate, "2021-03-24")];
    const corrected = qualificationInfosFor(qualifications, transcripts, sources);
    const [summary] = buildQualificationSummaries(corrected, [], sources);
    assert.equal(summary?.transcript.completionPeriod, "2020-06");
    assert.equal(summary?.overrides.completionDate, "2021-03-24");
    assert.equal(completionYearOf(corrected).year, 2021);
    assert.ok(gateOverridesOf(corrected));
    assert.equal(postQualificationSpan(role, experienceEligibleFrom(corrected, [], now), now), null);

    const cleared = qualificationInfosFor(qualifications, transcripts, [fs(TRANSCRIPT_FIELDS.completionDate, null)]);
    assert.equal(gateOverridesOf(cleared), null);
    assert.equal(completionYearOf(cleared).year, 2020);
    assert.deepEqual(postQualificationSpan(role, experienceEligibleFrom(cleared, [], now), now), [2020 * 12 + 6, 2023 * 12]);
  });

  it("no overrides and a field already in the title leave the gate key unchanged", () => {
    const infos = qualificationInfosFor(quals, [], [fs("fieldOfStudy", "Mechanical Engineering")]);
    assert.equal(gateOverridesOf(infos), null);
    assert.equal(gateOverridesOf(qualificationInfosFor(quals, [], [])), null);
  });

  it("engineering share override is used by the summary and the gate input", () => {
    const sources = [fs(TRANSCRIPT_FIELDS.engineeringShare, "0.1")];
    const infos = qualificationInfosFor(quals, [], sources);
    assert.equal(infos[0]!.engineeringShareOverride, 0.1);
    const [s] = buildQualificationSummaries(infos, withSemesters(8), sources);
    assert.equal(s!.effective.engineeringShare, 0.1);
  });
});
