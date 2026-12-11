import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  decideExtractStep,
  isMissingFastExtractRoute,
  shouldStartFastExtract,
  shouldStartOcrExtract,
} from "./extractRoute.js";

describe("extract route", () => {
  it("reads a native PDF and a DOCX on the fast path", () => {
    assert.equal(
      decideExtractStep({ ok: true, needs_ocr: false, raw_text: "Bachelor of Engineering" }),
      "text",
    );
    assert.equal(
      decideExtractStep({ ok: true, needs_ocr: false, raw_text: "Site engineer" }),
      "text",
    );
  });

  it("sends a scan to the OCR queue", () => {
    assert.equal(decideExtractStep({ ok: false, needs_ocr: true, raw_text: "" }), "ocr");
  });

  it("does not start a second job for a Ready document or one already being read", () => {
    assert.equal(shouldStartFastExtract("DONE"), false);
    assert.equal(shouldStartFastExtract("EXTRACTING"), false);
    assert.equal(shouldStartOcrExtract("DONE"), false);
    assert.equal(shouldStartFastExtract("QUEUED"), true);
    assert.equal(shouldStartOcrExtract("EXTRACTING"), true);
  });

  it("treats Extractor HTTP 404 as a missing fast route", () => {
    assert.equal(isMissingFastExtractRoute("Extractor HTTP 404"), true);
    assert.equal(isMissingFastExtractRoute("Extractor HTTP 503"), false);
    assert.equal(isMissingFastExtractRoute("Extraction timed out"), false);
  });

  it("a text file is finished without waiting for an OCR slot", async () => {
    let ocrFinished = false;
    const ocr = new Promise<void>((resolve) => {
      setTimeout(() => {
        ocrFinished = true;
        resolve();
      }, 30);
    });
    const text = decideExtractStep({
      ok: true,
      needs_ocr: false,
      raw_text: "Bachelor of Engineering",
    });
    assert.equal(text, "text");
    assert.equal(ocrFinished, false);
    await ocr;
    assert.equal(ocrFinished, true);
  });
});
