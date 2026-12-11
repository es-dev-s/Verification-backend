import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deriveAwardDetails, fieldOfStudyFromTitle } from "../assess/awardDetails.js";
import { matchStudyFieldText } from "../assess/fieldOfStudyList.js";
import { SRI_LANKA_LEVEL_SEMESTER_EDUCATION } from "./fixtures/sriLankaLevelSemester.js";
import { heuristicsEducationFromText } from "./heuristics.js";
import { resolveLevelSources } from "./levelSources.js";
import { sanitizeDegreeTitle } from "./sanitizeExtracted.js";

const FX = SRI_LANKA_LEVEL_SEMESTER_EDUCATION;

describe("Sri Lanka Level+Semester education read (SYN03)", () => {
  it("keeps Bachelor of the Science of Engineering through sanitize", () => {
    assert.equal(
      sanitizeDegreeTitle(FX.expectedTitle),
      FX.expectedTitle,
    );
    assert.equal(
      sanitizeDegreeTitle("Bachelor of the Science of Engineering"),
      "Bachelor of the Science of Engineering",
    );
  });

  it("heuristics read Degree: line — non-empty title (no empty fallback)", () => {
    const e = heuristicsEducationFromText(FX.text);
    assert.ok(e.degreeTitle, "degreeTitle must not be empty on heuristic path");
    assert.match(e.degreeTitle!, /Bachelor of the Science of Engineering/i);
    assert.match(e.degreeTitle!, /Electronic and Telecommunication/i);
    assert.match(e.institution ?? "", /Sampleaya|University/i);
    assert.equal(e.country, "Sri Lanka");
  });

  it("empty Groq fields still fill a non-empty title via heuristics", () => {
    const resolved = resolveLevelSources({
      labeled: [
        {
          documentId: "syn03",
          documentType: "TRANSCRIPT",
          text: FX.text,
        },
      ],
      data: {
        sources: [
          {
            documentId: "syn03",
            documentType: "TRANSCRIPT",
            degreeTitle: null,
            institution: null,
            country: null,
            start: null,
            end: null,
            statedDuration: null,
            multipleBachelors: false,
            confidence: {
              degreeTitle: null,
              institution: null,
              country: null,
              start: null,
              end: null,
              statedDuration: null,
            },
          },
        ],
      },
      degreeLevel: "bachelor",
      groqFailed: false,
    });
    const title = resolved.sources[0]?.extract.degreeTitle;
    assert.ok(title, "fillEmptyEducationFields must not leave an empty title");
    assert.match(title!, /Bachelor of the Science of Engineering/i);
    assert.equal(resolved.sources[0]?.extract.country, "Sri Lanka");

    // Groq throw path: heuristicsEducationMulti must also yield a title.
    const afterFail = resolveLevelSources({
      labeled: [
        {
          documentId: "syn03",
          documentType: "TRANSCRIPT",
          text: FX.text,
        },
      ],
      data: { sources: [] },
      degreeLevel: "bachelor",
      groqFailed: true,
    });
    assert.equal(afterFail.fallback, true);
    assert.ok(afterFail.sources[0]?.extract.degreeTitle);
    assert.match(
      afterFail.sources[0]!.extract.degreeTitle!,
      /Bachelor of the Science of Engineering/i,
    );
  });

  it("deriveAwardDetails yields Honours AQF8 + Electronic/Telecom field", () => {
    const heur = heuristicsEducationFromText(FX.text);
    const d = deriveAwardDetails({
      degreeLevel: "bachelor",
      title: heur.degreeTitle,
      texts: [FX.text],
    });
    assert.equal(d.awardLevel, FX.expectedAwardLevel);
    assert.equal(d.aqfLevel, FX.expectedAqf);
    assert.ok(d.fieldOfStudy);
    assert.match(d.fieldOfStudy!, /Electronic and Telecommunication/i);
    assert.equal(
      fieldOfStudyFromTitle(heur.degreeTitle),
      "Electronic and Telecommunication Engineering",
    );
    assert.ok(
      ["electronics", "telecommunications", "electrical_electronics"].includes(
        matchStudyFieldText(d.fieldOfStudy)?.id ?? "",
      ),
    );
  });
});
