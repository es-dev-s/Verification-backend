import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  EDUCATION_GROQ_LONG_TIMEOUT_MS,
  EDUCATION_GROQ_RETRY_DELAYS_MS,
  EDUCATION_GROQ_TIMEOUT_MS,
  educationFileHash,
  educationRequestTimeoutMs,
  imageNeedsOcr,
} from "./educationGroq.js";

describe("education Groq read", () => {
  it("retries once", () => {
    assert.deepEqual(EDUCATION_GROQ_RETRY_DELAYS_MS, [2_000]);
  });

  it("keeps the short timeout for a small native PDF", () => {
    assert.equal(
      educationRequestTimeoutMs([
        { format: "PDF", text: "Bachelor of Engineering", extractionMethod: "native", sha256: "a" },
      ]),
      EDUCATION_GROQ_TIMEOUT_MS,
    );
  });

  it("raises the timeout for a large file, a scan, and a photo", () => {
    const large = "x".repeat(15_000);
    assert.equal(
      educationRequestTimeoutMs([{ format: "PDF", text: large, extractionMethod: "native" }]),
      EDUCATION_GROQ_LONG_TIMEOUT_MS,
    );
    assert.equal(
      educationRequestTimeoutMs([{ format: "PDF", text: "short", extractionMethod: "native+ocr" }]),
      EDUCATION_GROQ_LONG_TIMEOUT_MS,
    );
    assert.equal(
      educationRequestTimeoutMs([{ format: "JPG", text: "", extractionMethod: null }]),
      EDUCATION_GROQ_LONG_TIMEOUT_MS,
    );
  });

  it("OCRs an image that has no OCR text and skips one that already does", () => {
    assert.equal(imageNeedsOcr({ format: "JPG", text: "", extractionMethod: null }), true);
    assert.equal(imageNeedsOcr({ format: "PNG", text: "scan noise", extractionMethod: "native" }), true);
    assert.equal(imageNeedsOcr({ format: "JPG", text: "", extractionMethod: "needs_ocr" }), true);
    assert.equal(
      imageNeedsOcr({ format: "JPG", text: "Bachelor of Science", extractionMethod: "ocr" }),
      false,
    );
    assert.equal(
      imageNeedsOcr({ format: "PDF", text: "", extractionMethod: "needs_ocr" }),
      false,
    );
  });

  it("logs every file hash once", () => {
    assert.equal(
      educationFileHash([{ sha256: "sri-lanka" }, { sha256: "nauman" }, { sha256: "sri-lanka" }]),
      "sri-lanka,nauman",
    );
    assert.equal(educationFileHash([{ sha256: "  " }]), null);
  });
});
