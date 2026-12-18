import assert from "node:assert/strict";
import { it } from "node:test";
import type { QualificationInfo } from "./qualificationCheck.js";
import { experienceEligibleFrom, postQualificationSpan } from "./workExperience.js";

const now = new Date(2026, 10, 1);
const degree: QualificationInfo = { level: "bachelor", title: "Bachelor of Engineering", completionYear: 2020 };

it("uses a printed completion month on the degree certificate", () => {
  const certificates = [{ type: "CERTIFICATE", status: "DONE", degreeLevel: "bachelor", text: "Completion date: 15 June 2020" }];
  assert.equal(experienceEligibleFrom([degree], certificates, now), 2020 * 12 + 6);
});

it("starts in January of the following year when only the completion year is known", () => {
  const eligibleFrom = experienceEligibleFrom([degree], [], now);
  assert.equal(eligibleFrom, 2021 * 12);
  assert.equal(postQualificationSpan({ title: "Engineer", start: "Jan 2019", end: "Dec 2020" }, eligibleFrom, now), null);
  assert.equal(
    postQualificationSpan({ title: "Graduate Engineer Trainee", start: "Nov 2020", end: "Feb 2021" }, eligibleFrom, now),
    null,
  );
});

it("requires a completion date and dated work, and excludes industrial training and visits", () => {
  const job = { title: "Engineer", start: "Jan 2021", end: "Present" };
  const eligibleFrom = experienceEligibleFrom([degree], [], now);
  assert.equal(experienceEligibleFrom([{ ...degree, completionYear: null }], [], now), null);
  assert.equal(postQualificationSpan(job, null, now), null);
  assert.equal(postQualificationSpan({ ...job, start: null }, eligibleFrom, now), null);
  assert.equal(postQualificationSpan({ ...job, title: "Industrial Training" }, eligibleFrom, now), null);
  assert.equal(postQualificationSpan({ ...job, title: "Industrial Visit" }, eligibleFrom, now), null);
  assert.deepEqual(postQualificationSpan(job, eligibleFrom, now), [2021 * 12, 2026 * 12 + 11]);
});
