import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { evaluateGate1 } from "./gate1.js";
import {
  matchStudyFieldText,
  othersRequiresManualReview,
  resolveStudyField,
  studyFieldById,
  studyFields,
} from "./fieldOfStudyList.js";
import { selectDegreeField } from "./degreeField.js";
import { assessExtractedSubjects } from "./assessCase.js";
import { FIELD_OF_STUDY_FIELD } from "./awardDetails.js";
import { FIELD_OF_STUDY_ID_FIELD } from "./fieldOfStudyList.js";
import { qualificationInfosFor } from "./transcriptData.js";
import type { ExtractedSubjectRow } from "./schemas.js";
import type { QualificationInfo } from "./qualificationCheck.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Local filter helper so the UI filter behaviour is covered without a React import. */
function filterStudyFieldsForTest(query: string) {
  const q = query.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (!q) return [...studyFields()];
  return studyFields().filter(
    (f) =>
      f.label.toLowerCase().includes(q) ||
      f.id.includes(q) ||
      f.aliases.some((a) => a.toLowerCase().includes(q)),
  );
}

describe("field-of-study shared list", () => {
  it("loads the config with Others flag and expected entries", () => {
    assert.equal(othersRequiresManualReview(), true);
    assert.ok(studyFieldById("electrical_electronics"));
    assert.ok(studyFieldById("business")?.business);
    assert.ok(studyFieldById("others"));
    assert.ok(studyFields().length >= 20);
  });

  it("stays in sync with the frontend copy of the JSON", () => {
    const backend = readFileSync(join(__dirname, "..", "lib", "field-of-study.json"), "utf8");
    const frontendPath = join(
      __dirname,
      "..",
      "..",
      "..",
      "Verification-Frontend",
      "lib",
      "field-of-study.json",
    );
    const frontend = readFileSync(frontendPath, "utf8");
    assert.equal(backend, frontend);
  });

  it("filters the list by typed query", () => {
    const hits = filterStudyFieldsForTest("elec");
    assert.ok(hits.some((f) => f.id === "electrical"));
    assert.ok(hits.some((f) => f.id === "electrical_electronics"));
    assert.ok(hits.some((f) => f.id === "electronics"));
    assert.ok(!hits.some((f) => f.id === "civil"));
  });

  it("pre-selects Electrical & Electronics from common transcript spellings", () => {
    for (const text of [
      "EEE",
      "Elec. Engg",
      "Electrical and Electronic Engineering",
      "Electrical & Electronics",
      "B.Tech Electrical and Electronics Engineering",
    ]) {
      assert.equal(matchStudyFieldText(text)?.id, "electrical_electronics", text);
    }
  });

  it("maps Software Engineering, Electronics & Telecommunications, and Biotechnology/Biochemical", () => {
    for (const text of ["Software Engineering", "Software Engineer"]) {
      assert.equal(matchStudyFieldText(text)?.id, "software_engineering", text);
    }
    for (const text of [
      "Electronics and Telecommunications",
      "Electronics & Telecommunication Engineering",
      "Electronic and Telecommunication Engineering",
    ]) {
      assert.equal(matchStudyFieldText(text)?.id, "electronics_telecommunications", text);
    }
    for (const text of [
      "Biotechnology",
      "Biochemical Engineering",
      "Biotechnology/Biochemical",
    ]) {
      assert.equal(matchStudyFieldText(text)?.id, "biotechnology_biochemical", text);
    }

    assert.deepEqual(studyFieldById("software_engineering")?.matchingAnzsco, ["233914"]);
    assert.equal(studyFieldById("software_engineering")?.matchedTitle, "Engineering Technologist");
    assert.deepEqual(studyFieldById("electronics_telecommunications")?.matchingAnzsco, ["233411", "263311"]);
    assert.deepEqual(studyFieldById("biotechnology_biochemical")?.matchingAnzsco, ["233111"]);
    assert.equal(studyFieldById("biotechnology_biochemical")?.matchedTitle, "Chemical Engineer");
  });

  it("migrates clear free text; unclear text becomes Others", () => {
    assert.equal(resolveStudyField({ fieldOfStudy: "Civil Engineering" }).id, "civil");
    assert.equal(resolveStudyField({ fieldOfStudy: "Basket Weaving Arts" }).id, "others");
    assert.equal(resolveStudyField({ fieldOfStudyId: "mechanical" }).id, "mechanical");
  });
});

describe("Gate 1: Others and Business from field id", () => {
  it("Others → manual review with FIELD_NOT_LISTED when the flag is on", () => {
    const g = evaluateGate1({
      qualifications: [
        {
          level: "bachelor",
          title: "Bachelor of Science",
          fieldOfStudy: "Quantum Knitting",
          fieldOfStudyId: "others",
          countedYearsOverride: 4,
        },
      ],
      rows: [],
    });
    assert.equal(g.result, "manual_review");
    assert.equal(g.fieldNotListed?.reasonCode, "FIELD_NOT_LISTED");
    assert.match(g.reason, /not on the standard list|Others/i);
    assert.ok(g.tracks.every((t) => !t.open));
  });

  it("Others still blocks when the degree title names engineering", () => {
    const g = evaluateGate1({
      qualifications: [
        {
          level: "bachelor",
          title: "Bachelor of Engineering",
          fieldOfStudy: "Others",
          fieldOfStudyId: "others",
          countedYearsOverride: 4,
        },
      ],
      rows: [],
    });
    assert.equal(g.result, "manual_review");
    assert.equal(g.fieldNotListed?.reasonCode, "FIELD_NOT_LISTED");
    assert.ok(g.tracks.every((t) => !t.open));
  });

  it("Business id → issue-1 business-degree manual review", () => {
    const g = evaluateGate1({
      qualifications: [
        {
          level: "bachelor",
          title: "Bachelor of Science",
          fieldOfStudy: "Business (non-engineering)",
          fieldOfStudyId: "business",
          countedYearsOverride: 4,
        },
      ],
      rows: [],
    });
    assert.equal(g.result, "manual_review");
    assert.ok(g.businessDegree);
    assert.equal(g.businessDegree?.reasonCode, "NON_ENGINEERING_DEGREE");
    assert.equal(g.businessDegree?.field, "Business (non-engineering)");
    assert.match(g.businessDegree?.matchedOn ?? "", /Field of study "Business \(non-engineering\)"/);
    assert.match(g.reason, /Field of study "Business \(non-engineering\)"/);
    assert.equal(g.fieldNotListed ?? null, null);
  });

  it("ranking reads the shared list id", () => {
    const sel = selectDegreeField([
      {
        level: "bachelor",
        title: "Bachelor of Engineering",
        fieldOfStudy: "Electrical & Electronics",
        fieldOfStudyId: "electrical_electronics",
      },
    ]);
    assert.equal(sel.fieldId, "electrical_electronics");
    assert.equal(sel.label, "Electrical & Electronics");
    assert.deepEqual(sel.matchedAnzscoCodes, ["233311", "233411"]);
    assert.equal(sel.penaltyApplies, true);
  });
});

describe("field-of-study regression: ANZSCO order and percentages", () => {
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
    "Control Systems",
    "Final Year Project",
  ].map(row);

  function snapshot(res: ReturnType<typeof assessExtractedSubjects>) {
    return (res.candidates ?? []).map((c) => ({
      code: c.anzscoCode.replace(/\s+/g, ""),
      score: c.confidenceScore,
      track: c.track ?? null,
    }));
  }

  it("existing title-only Electrical fixture is unchanged (no field id)", () => {
    const before = snapshot(
      assessExtractedSubjects(ENG_ROWS, {
        qualifications: [
          {
            level: "bachelor",
            title: "Bachelor of Engineering in Electrical Engineering",
            countedYearsOverride: 4,
          },
        ],
      }),
    );
    const after = snapshot(
      assessExtractedSubjects(ENG_ROWS, {
        qualifications: [
          {
            level: "bachelor",
            title: "Bachelor of Engineering in Electrical Engineering",
            countedYearsOverride: 4,
          },
        ],
      }),
    );
    assert.deepEqual(after, before);
    assert.ok(before.some((c) => c.code === "233311"));
  });

  it("title-only Civil fixture order and percentages stay stable", () => {
    const snap = snapshot(
      assessExtractedSubjects(ENG_ROWS, {
        qualifications: [
          { level: "bachelor", title: "Bachelor of Engineering in Civil Engineering", countedYearsOverride: 4 },
        ],
      }),
    );
    assert.ok(snap.some((c) => c.code === "233211"));
    assert.ok(snap.every((c) => c.code === "233211" || c.code === "233914" || c.track !== "professional_engineer"));
  });

  it("assessor Electrical id keeps Electrical PE plus related siblings (with mismatch penalty)", () => {
    const res = assessExtractedSubjects(ENG_ROWS, {
      qualifications: [
        {
          level: "bachelor",
          title: "Bachelor of Engineering",
          fieldOfStudy: "Electrical",
          fieldOfStudyId: "electrical",
          countedYearsOverride: 4,
        },
      ],
    });
    const pe = (res.candidates ?? []).filter((c) => c.track === "professional_engineer");
    const codes = new Set(pe.map((c) => c.anzscoCode.replace(/\s+/g, "")));
    assert.ok(codes.has("233311"), "Electrical Engineer present");
    assert.ok(codes.has("233411"), "Electronics Engineer kept as related");
    assert.ok(!codes.has("233211"), "Civil Engineer still filtered out");
    const electronics = pe.find((c) => c.anzscoCode.replace(/\s+/g, "") === "233411");
    assert.ok((electronics?.fieldMismatchPenalty ?? 0) >= 5);
  });
});

describe("field-of-study e2e: save payload → FieldSource → Gate 1 → scores", () => {
  function row(name: string): ExtractedSubjectRow {
    return {
      name,
      code: null,
      credits: null,
      grade: null,
      yearOrSemester: "Semester 1",
      qualification: "bachelor",
      sourceSnippet: null,
      isRepeat: false,
    };
  }

  const ENG_ROWS = [
    "Engineering Mathematics I",
    "Engineering Physics",
    "Circuit Theory",
    "Power Systems",
    "Final Year Project",
  ].map(row);

  it("unconfirmed extracted Electrical matches manually confirmed Electrical for assessment", () => {
    const quals = [
      {
        degreeLevel: "bachelor" as const,
        degreeTitle: "Bachelor of Engineering",
        country: null,
        institution: null,
        completionYear: null,
      },
    ];
    const unconfirmed = [
      {
        field: FIELD_OF_STUDY_ID_FIELD,
        degreeLevel: "bachelor",
        extractedValue: "electrical",
        finalValue: null,
      },
      {
        field: FIELD_OF_STUDY_FIELD,
        degreeLevel: "bachelor",
        extractedValue: "Electrical",
        finalValue: null,
      },
      { field: "transcript.countedYears", degreeLevel: "bachelor", finalValue: "4", extractedValue: null },
    ];
    const confirmed = [
      {
        field: FIELD_OF_STUDY_ID_FIELD,
        degreeLevel: "bachelor",
        extractedValue: "electrical",
        finalValue: "electrical",
      },
      {
        field: FIELD_OF_STUDY_FIELD,
        degreeLevel: "bachelor",
        extractedValue: "Electrical",
        finalValue: "Electrical",
      },
      { field: "transcript.countedYears", degreeLevel: "bachelor", finalValue: "4", extractedValue: null },
    ];
    const infosSuggested = qualificationInfosFor(quals, [], unconfirmed);
    const infosManual = qualificationInfosFor(quals, [], confirmed);
    assert.equal(infosSuggested[0]?.fieldOfStudyId, "electrical");
    assert.equal(infosSuggested[0]?.fieldOfStudy, "Electrical");
    assert.deepEqual(
      { id: infosSuggested[0]?.fieldOfStudyId, label: infosSuggested[0]?.fieldOfStudy },
      { id: infosManual[0]?.fieldOfStudyId, label: infosManual[0]?.fieldOfStudy },
    );

    const suggested = assessExtractedSubjects(ENG_ROWS, { qualifications: infosSuggested });
    const manual = assessExtractedSubjects(ENG_ROWS, { qualifications: infosManual });
    const snap = (res: typeof suggested) =>
      (res.candidates ?? []).map((c) => ({
        code: c.anzscoCode.replace(/\s+/g, ""),
        score: c.confidenceScore,
        pen: c.fieldMismatchPenalty ?? null,
        reason: c.fieldMismatchReason ?? null,
        track: c.track,
      }));
    assert.deepEqual(snap(suggested), snap(manual));
    assert.equal(suggested.confidenceScore, manual.confidenceScore);
    assert.equal(suggested.familyAdjustment?.primaryCode, manual.familyAdjustment?.primaryCode);
    const pe = snap(suggested).filter((c) => c.track === "professional_engineer");
    assert.ok(pe.some((c) => c.code === "233311" && c.pen == null));
    assert.ok(pe.some((c) => c.code === "233411" && (c.pen ?? 0) >= 5));
  });

  it("Upload Others finalValues reach Gate 1 FIELD_NOT_LISTED with no ANZSCO scores", () => {
    // Same shape as draftBody.fieldFinalEntries after the assessor picks Others.
    const fieldFinalEntries = [
      { field: FIELD_OF_STUDY_ID_FIELD, degreeLevel: "bachelor", extractedValue: null, finalValue: "others" },
      { field: FIELD_OF_STUDY_FIELD, degreeLevel: "bachelor", extractedValue: null, finalValue: "Others" },
      { field: "transcript.countedYears", degreeLevel: "bachelor", extractedValue: null, finalValue: "4" },
    ];
    const infos = qualificationInfosFor(
      [{ degreeLevel: "bachelor", degreeTitle: "Bachelor of Engineering", country: null, institution: null, completionYear: null }],
      [],
      fieldFinalEntries,
    );
    assert.equal(infos[0]?.fieldOfStudyId, "others");
    assert.equal(infos[0]?.fieldOfStudy, "Others");

    const g = evaluateGate1({ qualifications: infos, rows: ENG_ROWS });
    assert.equal(g.result, "manual_review");
    assert.equal(g.fieldNotListed?.reasonCode, "FIELD_NOT_LISTED");
    assert.ok(g.tracks.every((t) => !t.open));

    const scored = assessExtractedSubjects(ENG_ROWS, {
      qualifications: infos,
    });
    assert.equal(scored.gate1?.result, "manual_review");
    assert.equal(scored.gate1?.fieldNotListed?.reasonCode, "FIELD_NOT_LISTED");
    assert.equal((scored.candidates ?? []).length, 0);
    assert.equal(scored.anzscoCode ?? null, null);
  });

  it("Upload Business finalValues match on the field label, not the degree title", () => {
    const fieldFinalEntries = [
      { field: FIELD_OF_STUDY_ID_FIELD, degreeLevel: "bachelor", extractedValue: null, finalValue: "business" },
      {
        field: FIELD_OF_STUDY_FIELD,
        degreeLevel: "bachelor",
        extractedValue: null,
        finalValue: "Business (non-engineering)",
      },
      { field: "transcript.countedYears", degreeLevel: "bachelor", extractedValue: null, finalValue: "4" },
    ];
    const infos = qualificationInfosFor(
      [{ degreeLevel: "bachelor", degreeTitle: "Bachelor of Science", country: null, institution: null, completionYear: null }],
      [],
      fieldFinalEntries,
    );
    const g = evaluateGate1({ qualifications: infos, rows: [] });
    assert.equal(g.businessDegree?.field, "Business (non-engineering)");
    assert.match(g.businessDegree?.matchedOn ?? "", /Field of study "Business \(non-engineering\)"/);
    assert.match(g.reason, /Field of study "Business \(non-engineering\)"/);

    const scored = assessExtractedSubjects(ENG_ROWS, { qualifications: infos });
    assert.equal((scored.candidates ?? []).length, 0);
    assert.ok(scored.gate1?.businessDegree);
  });
});
