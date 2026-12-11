import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  degreeReaderWindow,
  fillEmptyEducationFields,
  page1HeaderText,
} from "./degreeReaderText.js";
import { extractIssuerHeaderLine, inferCountryFromEducation } from "./heuristics.js";

const blank = {
  degreeTitle: null,
  institution: null,
  country: null,
  start: null,
  end: null,
  statedDuration: null,
  multipleBachelors: false,
};

describe("degree reader window", () => {
  it("keeps a short transcript whole", () => {
    const text = "Qualification: Advanced Diploma of Information Technology";
    assert.equal(degreeReaderWindow(text), text);
  });

  it("keeps the first page and the last page and drops the unit pages", () => {
    const text = [
      "--- page 1 ---",
      "Qualification: Bachelor of Engineering",
      "--- page 2 ---",
      "Unit ICTNWK546 Network security",
      "--- page 3 ---",
      "DEGREES AWARDED",
      "Bachelor of Engineering",
    ].join("\n");
    const window = degreeReaderWindow(text);
    assert.match(window, /Qualification: Bachelor of Engineering/);
    assert.match(window, /DEGREES AWARDED/);
    assert.equal(window.includes("ICTNWK546"), false);
    assert.match(window, /later pages omitted/);
  });

  it("keeps the start and the end when there are no page markers", () => {
    const head = "Qualification: Diploma of Engineering\n";
    const middle = "X".repeat(8_000);
    const tail = "\nDEGREES AWARDED\nDiploma of Engineering";
    const window = degreeReaderWindow(head + middle + tail);
    assert.match(window, /^Qualification: Diploma of Engineering/);
    assert.match(window, /DEGREES AWARDED/);
    assert.match(window, /later pages omitted/);
    assert.ok(window.length < head.length + middle.length + tail.length);
  });
});

describe("empty education fields", () => {
  it("fills only the title and leaves the other Groq fields", () => {
    const extract = {
      ...blank,
      institution: "Bella College",
      country: "Australia",
    };
    const filled = fillEmptyEducationFields(
      extract,
      "Qualification: ICT60220 Advanced Diploma of Information Technology\nInstitution: Other College",
    );
    assert.match(filled.degreeTitle ?? "", /Advanced Diploma of Information Technology/i);
    assert.equal(filled.institution, "Bella College");
    assert.equal(filled.country, "Australia");
  });

  it("fills an empty institution and keeps the Groq title", () => {
    const extract = {
      ...blank,
      degreeTitle: "Bachelor of Civil Engineering",
    };
    const filled = fillEmptyEducationFields(
      extract,
      "Qualification: Bachelor of Science\nInstitution: Middle East Technical University\nCountry: Turkey",
    );
    assert.equal(filled.degreeTitle, "Bachelor of Civil Engineering");
    assert.match(filled.institution ?? "", /Middle East Technical University/i);
    assert.equal(filled.country, "Turkey");
  });

  it("keeps a title Groq already returned", () => {
    const extract = {
      ...blank,
      degreeTitle: "Bachelor of Civil Engineering",
      institution: "METU",
    };
    const filled = fillEmptyEducationFields(
      extract,
      "Qualification: Bachelor of Science\nInstitution: Other University\nBranch: Physics",
    );
    assert.equal(filled.degreeTitle, "Bachelor of Civil Engineering");
    assert.equal(filled.institution, "METU");
  });

  it("page-1 header retry fills ME Electrical when Groq left the title empty", () => {
    const text = [
      "--- page 1 ---",
      "ME Electrical",
      "University of Example",
      "--- page 2 ---",
      "Semester I Power Systems",
      "--- page 3 ---",
      "Semester IV Project",
    ].join("\n");
    assert.match(page1HeaderText(text), /ME Electrical/);
    const filled = fillEmptyEducationFields({ ...blank }, text);
    assert.match(filled.degreeTitle ?? "", /Master of Engineering/i);
    assert.match(filled.degreeTitle ?? "", /Electrical/i);
  });

  it("reads Diploma of Associate Engineer and ignores Detailed Marks Certificate", () => {
    const text = [
      "--- page 1 ---",
      "DETAILED MARKS CERTIFICATE",
      "Diploma of Associate Engineer",
      "ELECTRICAL TECHNOLOGY",
      "PUNJAB BOARD OF TECHNICAL EDUCATION",
    ].join("\n");
    const filled = fillEmptyEducationFields({ ...blank }, text);
    assert.match(filled.degreeTitle ?? "", /Diploma of Associate Engineer|DAE/i);
    assert.equal(/detailed\s+marks\s+certificate/i.test(filled.degreeTitle ?? ""), false);
  });

  it("infers country from letterhead when Groq left country blank", () => {
    const text = [
      "--- page 1 ---",
      "University of Sampleaya (Test), Sri Lanka",
      "ACADEMIC TRANSCRIPT",
      "Degree: Bachelor of Engineering",
    ].join("\n");
    const filled = fillEmptyEducationFields(
      { ...blank, institution: "University of Sampleaya", country: null },
      text,
    );
    assert.equal(filled.country, "Sri Lanka");
  });

  it("infers country from a city named in the institution", () => {
    const filled = fillEmptyEducationFields(
      {
        ...blank,
        degreeTitle: "Bachelor of Science",
        institution: "COMSATS University Islamabad",
        country: null,
      },
      "COMSATS University Islamabad\nBachelor of Science in Computer Science",
    );
    assert.equal(filled.country, "Pakistan");
  });

  it("leaves country blank when nothing in the letterhead names a place", () => {
    const filled = fillEmptyEducationFields(
      { ...blank, institution: "Example Technical Institute", country: null },
      "Example Technical Institute\nBachelor of Engineering\nSemester 1",
    );
    assert.equal(filled.country, null);
  });
});

describe("inferCountryFromEducation", () => {
  it("reads Pakistan from institution or address text", () => {
    assert.equal(
      inferCountryFromEducation({ institution: "University of Engineering and Technology Lahore" }),
      "Pakistan",
    );
    assert.equal(
      inferCountryFromEducation({ address: "G-9 Markaz, Islamabad, Pakistan" }),
      "Pakistan",
    );
  });

  it("reads Sri Lanka from letterhead", () => {
    assert.equal(
      inferCountryFromEducation({
        text: "University of Sampleaya (Test), Sri Lanka\nACADEMIC TRANSCRIPT",
      }),
      "Sri Lanka",
    );
  });

  it("does not invent a country from a bare institution name", () => {
    assert.equal(
      inferCountryFromEducation({ institution: "Example Technical Institute", text: "Semester 1" }),
      null,
    );
  });

  it("maps city / state hints to one country", () => {
    assert.equal(inferCountryFromEducation({ institution: "Sample Technical University, Jalandhar" }), "India");
    assert.equal(inferCountryFromEducation({ address: "GT Road, Jalandhar, Punjab" }), "India");
    assert.equal(inferCountryFromEducation({ institution: "Sample Engineering Campus, Kathmandu" }), "Nepal");
    assert.equal(inferCountryFromEducation({ address: "Lahore" }), "Pakistan");
    assert.equal(inferCountryFromEducation({ text: "Testabad Polytechnic\nTestabad, Pakistan\nTRANSCRIPT" }), "Pakistan");
    assert.equal(inferCountryFromEducation({ institution: "Sample Institute of Technology, Colombo" }), "Sri Lanka");
  });

  it("Punjab alone is ambiguous and stays blank; with a city it agrees", () => {
    assert.equal(inferCountryFromEducation({ institution: "Punjab Board of Technical Education" }), null);
    assert.equal(inferCountryFromEducation({ institution: "Punjab Board of Technical Education, Lahore" }), "Pakistan");
    assert.equal(inferCountryFromEducation({ address: "Ludhiana, Punjab" }), "India");
  });

  it("leaves country blank when more than one country matches", () => {
    assert.equal(
      inferCountryFromEducation({ institution: "Sample University Kathmandu", address: "Colombo 03" }),
      null,
    );
    assert.equal(inferCountryFromEducation({ text: "Sample College, Lahore\nCampus office: Jalandhar" }), null);
    assert.equal(inferCountryFromEducation({ address: "Kathmandu", text: "Printed in India" }), null);
  });

  it("only reads the letterhead, not the whole transcript", () => {
    const later = "x\n".repeat(10) + "Subject: Pakistan Studies";
    const text = ["--- page 1 ---", "Sample College of Engineering", "TRANSCRIPT", "--- page 2 ---", later].join("\n");
    assert.equal(inferCountryFromEducation({ text }), null);
  });

  it("fills a blank country after extraction only on a unique match", () => {
    const blankCountry = { ...blank, institution: "Sample Engineering College", country: null };
    assert.equal(
      fillEmptyEducationFields(blankCountry, "--- page 1 ---\nSample Engineering College\nJalandhar, Punjab\nTRANSCRIPT").country,
      "India",
    );
    assert.equal(
      fillEmptyEducationFields(blankCountry, "--- page 1 ---\nSample Engineering College\nPunjab\nTRANSCRIPT").country,
      null,
    );
    // A value the model returned is never replaced.
    assert.equal(
      fillEmptyEducationFields({ ...blankCountry, country: "Nepal" }, "Sample Engineering College\nLahore").country,
      "Nepal",
    );
  });

  it("does not take a CV letterhead (applicant address) as the institution's country", () => {
    const cv = "Test Applicant\nMelbourne, Australia\nEDUCATION\nBachelor of Engineering, Sample Engineering College";
    const filled = fillEmptyEducationFields(
      { ...blank, institution: "Sample Engineering College", country: null },
      cv,
      { isCv: true },
    );
    assert.notEqual(filled.country, "Australia");
  });
});

describe("institution from header / letterhead / seal lines", () => {
  const daeDmc = [
    "--- page 1 ---",
    "PUNJAB BOARD OF TECHNICAL EDUCATION, LAHORE",
    "DETAILED MARKS CERTIFICATE",
    "Diploma of Associate Engineer (DAE) Three Years Course",
    "Technology: Electrical",
    "Roll No: 000000   Registration No: TEST-0000",
    "Name: Test Applicant (synthetic)",
    "1st Year  Applied Mathematics  120  150",
    "2nd Year  Electrical Machines  110  150",
    "Controller of Examinations",
  ].join("\n");

  it("reads the Board of Technical Education from a Pakistani DAE Detailed Marks Certificate", () => {
    const filled = fillEmptyEducationFields({ ...blank }, daeDmc);
    assert.equal(filled.institution, "Punjab Board of Technical Education, Lahore");
    assert.equal(/detailed\s+marks/i.test(filled.institution ?? ""), false);
    assert.equal(filled.country, "Pakistan", "Lahore on the letterhead gives the country");
  });

  it("reads the board from a seal line at the foot", () => {
    const text = [
      "DETAILED MARKS CERTIFICATE",
      "Diploma of Associate Engineer",
      ...Array.from({ length: 20 }, (_, i) => `Subject ${i + 1}  70  100`),
      "Seal: Sindh Board of Technical Education, Karachi",
    ].join("\n");
    assert.equal(extractIssuerHeaderLine(text), "Sindh Board of Technical Education, Karachi");
  });

  it("tries University / Institute / College / Board in that order", () => {
    assert.equal(
      extractIssuerHeaderLine("SAMPLE EXAMINATION BOARD\nTESTABAD UNIVERSITY OF ENGINEERING\nMARKS SHEET"),
      "Testabad University of Engineering",
    );
    assert.equal(extractIssuerHeaderLine("Sample Examination Board\nMarks sheet"), "Sample Examination Board");
  });

  it("never invents an issuer", () => {
    assert.equal(extractIssuerHeaderLine("DETAILED MARKS CERTIFICATE\nSeal of the Board\nController of Examinations"), null);
    assert.equal(fillEmptyEducationFields({ ...blank }, "DETAILED MARKS CERTIFICATE\nApplied Mathematics 70 100").institution, null);
  });

  it("keeps an institution the model returned", () => {
    const filled = fillEmptyEducationFields({ ...blank, institution: "Govt. College of Technology" }, daeDmc);
    assert.equal(filled.institution, "Govt. College of Technology");
  });
});
