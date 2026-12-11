import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildReadMeta,
  combineEducationMeta,
  educationReadMetaOf,
  parseReadMeta,
  withLevelDurations,
} from "./readMeta.js";
import { durationRawFromText } from "./detectProgrammeDuration.js";
import { TRANSCRIPT_PARSER_VERSION } from "./transcriptReadCache.js";

describe("education read source", () => {
  it("llm when Groq answered first time with a title", () => {
    assert.deepEqual(
      educationReadMetaOf({ groqError: null, emptyFields: false, attempts: 1, titleFilledFromText: false }),
      { source: "llm", rejectReason: null },
    );
  });

  it("llm-retry when Groq retried or left the title empty", () => {
    assert.equal(
      educationReadMetaOf({ groqError: null, emptyFields: false, attempts: 2, titleFilledFromText: false }).source,
      "llm-retry",
    );
    assert.deepEqual(
      educationReadMetaOf({ groqError: null, emptyFields: false, attempts: 1, titleFilledFromText: true }),
      { source: "llm-retry", rejectReason: "empty_title" },
    );
  });

  it("heuristic with the reason only when the Groq call failed", () => {
    assert.deepEqual(
      educationReadMetaOf({ groqError: "Groq rate limited on K1", emptyFields: false, attempts: null, titleFilledFromText: false }),
      { source: "heuristic", rejectReason: "Groq rate limited on K1" },
    );
  });

  it("empty or missing fields never make the read heuristic", () => {
    assert.deepEqual(
      educationReadMetaOf({ groqError: null, emptyFields: true, attempts: 1, titleFilledFromText: false }),
      { source: "llm", rejectReason: null },
    );
  });

  it("combines levels by the weakest source", () => {
    assert.deepEqual(
      combineEducationMeta([
        { source: "llm", rejectReason: null },
        { source: "heuristic", rejectReason: "Groq rate limited on K1" },
      ]),
      { source: "heuristic", rejectReason: "Groq rate limited on K1" },
    );
    assert.deepEqual(combineEducationMeta([]), { source: null, rejectReason: null });
  });
});

describe("readMeta", () => {
  const text = [
    "--- page 1 ---",
    "Programme length: 4 years",
    "Semester 1",
    "MA101 Mathematics A",
    "Semester 2",
    "MA102 Mathematics B",
    "Semester 8",
    "EE499 Final Project A",
  ].join("\n");

  it("records parser version, build, duration evidence, pages and cache", () => {
    const meta = buildReadMeta({
      transcripts: [{ id: "t1", text }],
      education: [{ source: "llm", rejectReason: null }],
      pagesFailed: [3, 2, 3],
      cacheHit: true,
      gitCommit: "abc1234",
    });
    assert.equal(meta.parserVersion, TRANSCRIPT_PARSER_VERSION);
    assert.equal(meta.gitCommit, "abc1234");
    assert.equal(meta.educationSource, "llm");
    assert.equal(meta.educationRejectReason, null);
    assert.ok(meta.durationSource);
    assert.deepEqual(meta.durationConflicts, []);
    assert.equal(meta.durationRaw[0]!.documentId, "t1");
    assert.match(meta.durationRaw[0]!.header ?? "", /4 years/);
    assert.deepEqual(meta.durationRaw[0]!.headings, ["Semester 1", "Semester 2", "Semester 8"]);
    assert.deepEqual(meta.pagesFailed, [2, 3]);
    assert.equal(meta.cacheHit, true);
    assert.deepEqual(parseReadMeta(JSON.stringify(meta)), meta);
  });

  it("lists header vs block conflicts", () => {
    const meta = buildReadMeta({
      transcripts: [{ id: "t1", text: text.replace("4 years", "3 years") }],
      education: [],
      pagesFailed: [],
      cacheHit: false,
      gitCommit: "abc1234",
    });
    assert.equal(meta.durationConflicts.length, 1);
    assert.equal(meta.durationConflicts[0]!.documentId, "t1");
    assert.equal(meta.durationConflicts[0]!.headerYears, 3);
    assert.equal(meta.durationConflicts[0]!.blockYears, 4);
    assert.equal(meta.educationSource, null);
  });

  it("a record built without a fresh read (Verify details after a conflict) still carries the footer fields", () => {
    const meta = withLevelDurations(
      buildReadMeta({
        transcripts: [{ id: "t1", text: text.replace("4 years", "3 years") }],
        education: [],
        pagesFailed: [],
        cacheHit: true,
      }),
      [{ degreeLevel: "bachelor", years: null, source: null, conflict: "Duration conflict: header says 3 years, transcript shows 8 semesters" }],
    );
    assert.equal(meta.parserVersion, TRANSCRIPT_PARSER_VERSION);
    assert.ok(meta.gitCommit, "build is filled in");
    assert.equal(meta.durationConflicts.length, 1);
    assert.equal(meta.durationByLevel?.[0]?.conflict, "Duration conflict: header says 3 years, transcript shows 8 semesters");
  });

  it("raw duration evidence is empty for empty text", () => {
    assert.deepEqual(durationRawFromText(""), { header: null, headings: [] });
  });
});
