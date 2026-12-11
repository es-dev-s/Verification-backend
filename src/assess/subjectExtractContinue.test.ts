import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  expectedSubjectCountFromTranscript,
  salvageSubjectsFromTruncatedJson,
  subjectsStillIncomplete,
} from "./subjectExtractContinue.js";
import {
  CHEMICAL_2PAGE_40,
  ENG_MGMT_BUSINESS_MIX_36,
  MECHANICAL_WITH_REEXAM,
  UK_BENG_3YR,
} from "./fixtures/transcriptRegression.js";
import { dedupeSubjects, isNonSubjectRowName } from "./extractSubjects.js";
import { countDuration } from "./qualificationEvidence.js";
import { assessExtractedSubjects } from "./assessCase.js";
import type { ExtractedSubjectRow } from "./schemas.js";
import { subjectNameToExtractedRow } from "./schemas.js";

function rowsFromFixture(
  text: string,
  codes: string[] | null,
): ExtractedSubjectRow[] {
  const lines = text.split(/\r?\n/);
  const out: ExtractedSubjectRow[] = [];
  let year: string | null = null;
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (
      /\b(?:supplementary|re-?exam)\b/i.test(t) &&
      !/\b(?:year|semester)\b/i.test(t)
    ) {
      year = null;
      continue;
    }
    const heading = t.match(/^(Year\s+\d+(?:\s+Semester\s+\d+)?)\b/i);
    if (heading) {
      year = heading[1]!;
      continue;
    }
    const m = t.match(/^([A-Z]{2,4}\d{3,4})\s+(.+?)\s+[A-F][+-]?$/i);
    if (!m) continue;
    const code = m[1]!.toUpperCase();
    if (codes && !codes.includes(code)) continue;
    out.push(
      subjectNameToExtractedRow(m[2]!, code, {
        yearOrSemester: year,
      }),
    );
  }
  return dedupeSubjects(out);
}

describe("salvageSubjectsFromTruncatedJson", () => {
  it("keeps complete subject objects when the array is cut off", () => {
    const truncated = `{"s":[{"n":"Heat Transfer","c":"CH206","cr":3,"y":"Y3S1","e":null},{"n":"Mass Transfer","c":"CH207","cr":3,"y":"Y3S1"`;
    const rows = salvageSubjectsFromTruncatedJson(truncated);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.name, "Heat Transfer");
    assert.equal(rows[0]!.code, "CH206");
  });

  it("accepts verbose subjects keys too", () => {
    const truncated = `{"subjects":[{"name":"Fluid Mechanics","code":"ME204"},{"name":"Broken`;
    const rows = salvageSubjectsFromTruncatedJson(truncated);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.name, "Fluid Mechanics");
  });
});

describe("expectedSubjectCountFromTranscript", () => {
  it("reads a printed total on the Chemical 2-page fixture", () => {
    const hit = expectedSubjectCountFromTranscript(CHEMICAL_2PAGE_40.text);
    assert.equal(hit.expected, 40);
    assert.equal(hit.method, "printed_total");
  });

  it("counts UK Year 1–3 subject lines", () => {
    const hit = expectedSubjectCountFromTranscript(UK_BENG_3YR.text);
    assert.equal(hit.expected, UK_BENG_3YR.expectedSubjectCount);
    assert.equal(hit.method, "term_block_lines");
  });

  it("does not treat a re-exam block as extra subjects for the total", () => {
    const hit = expectedSubjectCountFromTranscript(MECHANICAL_WITH_REEXAM.text);
    assert.equal(hit.expected, MECHANICAL_WITH_REEXAM.expectedSubjectCount);
  });

  it("Engineering Management: printed 36 — ignores elective option list and header rows", () => {
    const hit = expectedSubjectCountFromTranscript(ENG_MGMT_BUSINESS_MIX_36.text);
    assert.equal(hit.expected, 36);
    assert.equal(hit.method, "printed_total");
    // Without the printed total, term lines still exclude the 4 option-menu rows + headers.
    const withoutTotal = ENG_MGMT_BUSINESS_MIX_36.text.replace(/Total subjects:\s*36\s*/i, "");
    const counted = expectedSubjectCountFromTranscript(withoutTotal);
    assert.equal(counted.expected, 36);
    assert.equal(isNonSubjectRowName("Code Subject Title Credits Grade"), true);
    assert.equal(isNonSubjectRowName("Elective options"), true);
    assert.equal(isNonSubjectRowName("Engineering Mathematics I"), false);
  });
});

describe("subjectsStillIncomplete", () => {
  it("is incomplete only while found is below expected", () => {
    assert.equal(subjectsStillIncomplete(30, 40), true);
    assert.equal(subjectsStillIncomplete(40, 40), false);
    assert.equal(subjectsStillIncomplete(40, null), false);
  });
});

describe("transcript regression fixtures", () => {
  it("Chemical 40-subject transcript ranks Chemical above Engineering Technologist", () => {
    const rows = rowsFromFixture(CHEMICAL_2PAGE_40.text, null);
    assert.equal(rows.length, CHEMICAL_2PAGE_40.expectedSubjectCount);
    const result = assessExtractedSubjects(rows, {
      qualifications: [
        {
          level: "bachelor",
          title: CHEMICAL_2PAGE_40.title,
          countedYearsOverride: CHEMICAL_2PAGE_40.expectedDurationYears,
        },
      ],
    });
    assert.equal(result.anzscoCode, CHEMICAL_2PAGE_40.expectedTopAnzsco);
    const chem = result.candidates?.find((c) => c.anzscoCode === "233111");
    const et = result.candidates?.find((c) => c.anzscoCode === "233914");
    assert.ok(chem, "Chemical Engineer missing from candidates");
    if (et) {
      assert.ok(
        (chem!.confidenceScore ?? 0) > (et.confidenceScore ?? 0),
        `Chemical ${chem!.confidenceScore} should beat ET ${et.confidenceScore}`,
      );
    }
  });

  it("UK 3-yr BEng Year 1–3 blocks give duration 3 years", () => {
    const rows = rowsFromFixture(UK_BENG_3YR.text, null);
    assert.equal(rows.length, UK_BENG_3YR.expectedSubjectCount);
    const duration = countDuration(rows, { texts: [UK_BENG_3YR.text] });
    assert.equal(duration.countedYears, UK_BENG_3YR.expectedDurationYears, duration.method);
  });

  it("Mechanical re-exam block does not add a term or double-count subjects", () => {
    const rows = rowsFromFixture(MECHANICAL_WITH_REEXAM.text, null);
    assert.equal(rows.length, MECHANICAL_WITH_REEXAM.expectedSubjectCount);
    const codes = rows.map((r) => r.code).filter(Boolean).sort();
    assert.deepEqual(codes, [...MECHANICAL_WITH_REEXAM.expectedUniqueCodes].sort());
    const duration = countDuration(rows, { texts: [MECHANICAL_WITH_REEXAM.text] });
    assert.equal(
      duration.countedYears,
      MECHANICAL_WITH_REEXAM.expectedDurationYears,
      duration.method,
    );
    assert.ok(
      !/supplementary|re-?exam/i.test(duration.method),
      `duration method should not rely on re-exam: ${duration.method}`,
    );
  });
});
