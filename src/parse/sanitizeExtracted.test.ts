import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  awardTitleWithoutField,
  expandMasterAwardTitle,
  sanitizeDegreeTitle,
  sanitizeEducationExtract,
  sanitizeExtractedLabel,
  stripDocumentLabels,
  cutAtInlineLabel,
  inlineFieldOfStudy,
} from "./sanitizeExtracted.js";
import { deriveAwardDetails } from "../assess/awardDetails.js";

const GLUED =
  "Bachelor of Engineering in Electronics EngineeringName: Test Applicant (synthetic)Field of Study: Electronics Engineering";

describe("glued inline labels in the degree title", () => {
  it("cuts the exact glued string at Name: and keeps the specialisation", () => {
    assert.equal(sanitizeDegreeTitle(GLUED), "Bachelor of Engineering in Electronics Engineering");
  });

  it("uses the Field of Study: value as the field (not the bracketed text after Name:)", () => {
    assert.equal(inlineFieldOfStudy(GLUED), "Electronics Engineering");
    assert.equal(deriveAwardDetails({ degreeLevel: "bachelor", title: GLUED }).fieldOfStudy, "Electronics Engineering");
  });

  it("reads a glued Field of Study: from the page text when the title has no field", () => {
    const d = deriveAwardDetails({
      degreeLevel: "bachelor",
      title: "Bachelor of Engineering",
      texts: ["TRANSCRIPT\nDegree: Bachelor of EngineeringField of Study: Mechatronics Engineering\nCGPA 3.2"],
    });
    assert.equal(d.fieldOfStudy, "Mechatronics Engineering");
  });

  it("cuts at every listed label, glued or spaced, case-insensitive", () => {
    const base = "Bachelor of Science in Civil Engineering";
    for (const label of [
      "Name:",
      "Student Name:",
      "Field of Study:",
      "Major:",
      "Programme:",
      "Program:",
      "Reg No:",
      "Registration No:",
      "ID:",
      "Date:",
      "Index:",
      "Roll No:",
      "Institution:",
      "STUDENT NAME:",
      "Reg. No.:",
    ]) {
      assert.equal(sanitizeDegreeTitle(`${base}${label} X 123`), base, `glued ${label}`);
      assert.equal(sanitizeDegreeTitle(`${base} ${label} X 123`), base, `spaced ${label}`);
    }
  });

  it("does not cut words that only end in a label (Fluid:, Candidate:)", () => {
    assert.equal(cutAtInlineLabel("Master of Engineering in Fluid: Mechanics"), "Master of Engineering in Fluid: Mechanics");
    assert.equal(cutAtInlineLabel("Bachelor of Science Candidate: 2020"), "Bachelor of Science Candidate: 2020");
  });

  it("drops a leading label instead of emptying the title", () => {
    assert.equal(
      sanitizeDegreeTitle("Programme: Bachelor of Science in Civil EngineeringReg No: 2017-CE-11"),
      "Bachelor of Science in Civil Engineering",
    );
  });

  it("titles that already passed are unchanged, field kept", () => {
    assert.equal(
      sanitizeDegreeTitle("Bachelor of Engineering (Honours) (Mechanical)"),
      "Bachelor of Engineering (Honours) (Mechanical)",
    );
    assert.equal(
      deriveAwardDetails({ degreeLevel: "bachelor", title: "Bachelor of Engineering (Honours) (Mechanical)" }).fieldOfStudy,
      "Mechanical",
    );
    assert.equal(
      sanitizeDegreeTitle("Bachelor of Science in Mechatronics Engineering"),
      "Bachelor of Science in Mechatronics Engineering",
    );
    assert.equal(
      deriveAwardDetails({ degreeLevel: "bachelor", title: "Bachelor of Science in Mechatronics Engineering" }).fieldOfStudy,
      "Mechatronics Engineering",
    );
  });

  it("keeps the trailing label-word strip", () => {
    assert.equal(sanitizeDegreeTitle("Bachelor of Engineering in Civil Engineering Student"), "Bachelor of Engineering in Civil Engineering");
  });
});

describe("sanitizeDegreeTitle", () => {
  it("strips truncated parenthetical (Pow", () => {
    assert.equal(
      sanitizeDegreeTitle("Bachelor of Science in Electrical (Pow"),
      "Bachelor of Science in Electrical",
    );
  });

  it("keeps balanced parentheses", () => {
    assert.equal(
      sanitizeDegreeTitle("Bachelor of Engineering (Hons.), Civil Engineering"),
      "Bachelor of Engineering (Hons.), Civil Engineering",
    );
  });

  it("removes curly braces", () => {
    assert.equal(
      sanitizeDegreeTitle("{Bachelor of Science in Electrical (Pow}"),
      "Bachelor of Science in Electrical",
    );
  });

  it("returns null for empty junk", () => {
    assert.equal(sanitizeDegreeTitle("  {}  "), null);
  });

  it("strips JNTU MM NO and Serial No leftovers", () => {
    assert.equal(
      sanitizeDegreeTitle(
        "B. Tech. ELECTRONICS & COMMUNICATION ENGINEERING MM NO.C0864686 Serial No. 21277",
      ),
      "B. Tech. ELECTRONICS & COMMUNICATION ENGINEERING",
    );
  });

  it("strips trailing Field / Field of study label words (BBA QA)", () => {
    assert.equal(
      sanitizeDegreeTitle("Bachelor of Business Administration Field"),
      "Bachelor of Business Administration",
    );
    assert.equal(
      sanitizeDegreeTitle("Bachelor of Science Field of study"),
      "Bachelor of Science",
    );
  });

  it("strips trailing Name label words", () => {
    assert.equal(
      sanitizeDegreeTitle("Bachelor of Engineering Name"),
      "Bachelor of Engineering",
    );
  });

  it("strips Student / Major and other trailing labels repeatedly", () => {
    assert.equal(
      sanitizeDegreeTitle("Bachelor of Engineering (Honours) Student"),
      "Bachelor of Engineering (Honours)",
    );
    assert.equal(
      sanitizeDegreeTitle("Bachelor of Science in Mechatronics Engineering Major"),
      "Bachelor of Science in Mechatronics Engineering",
    );
    assert.equal(
      sanitizeDegreeTitle("Bachelor of Engineering Index ID Reg No"),
      "Bachelor of Engineering",
    );
  });

  it("keeps Australian Honours + specialisation brackets and in-phrases", () => {
    assert.equal(
      sanitizeDegreeTitle("Bachelor of Engineering (Honours) (Mechanical)"),
      "Bachelor of Engineering (Honours) (Mechanical)",
    );
    assert.equal(
      sanitizeDegreeTitle("Bachelor of Engineering in Engineering Management"),
      "Bachelor of Engineering in Engineering Management",
    );
  });

  it("strips Detailed Marks Certificate and other document labels", () => {
    assert.equal(sanitizeDegreeTitle("Detailed Marks Certificate"), null);
    assert.equal(
      sanitizeDegreeTitle("Diploma of Associate Engineer Detailed Marks Certificate"),
      "Diploma of Associate Engineer",
    );
    assert.equal(
      stripDocumentLabels("Statement of Marks — Academic Record"),
      "",
    );
  });

  it("expands ME Electrical to Master of Engineering with field", () => {
    assert.equal(
      sanitizeDegreeTitle("ME Electrical"),
      "Master of Engineering (Electrical)",
    );
    assert.equal(
      expandMasterAwardTitle("Master of Engineering (Electrical)"),
      "Master of Engineering (Electrical)",
    );
    assert.equal(
      awardTitleWithoutField("Master of Engineering (Electrical)"),
      "Master of Engineering",
    );
    assert.equal(sanitizeDegreeTitle("MBA"), "Master of Business Administration");
  });

  it("treats bare award level as empty (Sri Lanka QA)", () => {
    assert.equal(sanitizeDegreeTitle("Bachelor's"), null);
    assert.equal(sanitizeDegreeTitle("Bachelor"), null);
    assert.equal(sanitizeDegreeTitle("Master's Degree"), null);
    assert.equal(
      sanitizeDegreeTitle("Bachelor of Engineering"),
      "Bachelor of Engineering",
    );
  });
});

describe("sanitizeEducationExtract", () => {
  it("cleans degree and institution", () => {
    const out = sanitizeEducationExtract({
      degreeTitle: "Bachelor of Science in Electrical (Pow",
      institution: "{COMSATS University}",
      country: "Pakistan",
    });
    assert.equal(out.degreeTitle, "Bachelor of Science in Electrical");
    assert.equal(out.institution, "COMSATS University");
    assert.equal(out.country, "Pakistan");
  });
});

describe("sanitizeExtractedLabel", () => {
  it("strips braces from labels", () => {
    assert.equal(sanitizeExtractedLabel("{Moi University}"), "Moi University");
  });
});
