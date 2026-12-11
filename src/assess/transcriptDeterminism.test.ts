import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it, beforeEach } from "node:test";
import { dedupeSubjects, hashSubjectInput } from "./extractSubjects.js";
import type { ExtractedSubjectRow } from "./schemas.js";
import { runTranscriptExtraction } from "./transcriptExtraction.js";
import {
  clearTranscriptReadCache,
  educationReadCacheKey,
  setTranscriptReadCacheDisk,
  TRANSCRIPT_PARSER_VERSION,
} from "./transcriptReadCache.js";

const FIXTURE = `
Bachelor of Engineering (Electrical)
Semester 1
EE101 Circuit Theory
Semester 2
EE102 Engineering Physics
Semester 3
EE201 Electrical Machines
Semester 4
EE202 Power Systems
Semester 5
EE301 Control Systems
Semester 6
EE302 Electronics Devices
Semester 7
EE401 Protection
Semester 8
EE410 Final Year Project
`.trim();

function row(name: string, code: string | null, yearOrSemester: string | null = null): ExtractedSubjectRow {
  return {
    name,
    code,
    credits: "4",
    grade: "A",
    yearOrSemester,
    qualification: "bachelor",
    sourceSnippet: null,
    isRepeat: false,
  };
}

describe("deterministic transcript extraction", () => {
  beforeEach(() => {
    setTranscriptReadCacheDisk(false);
    clearTranscriptReadCache();
  });

  it("runs extraction twice on the same file and returns the same duration, count and project", async () => {
    let calls = 0;
    const extract = async () => {
      calls += 1;
      if (calls === 1) {
        return {
          subjects: [
            row("Circuit Theory", "EE-101", "Semester 1"),
            row("Circuit  Theory", "EE101", "Semester 1"),
            row("Engineering Physics", "EE102", "Semester 2"),
            row("Final Year Project", "EE410", "Semester 8"),
          ],
          durationYears: null,
          finalYearProject: "Final Year Project",
        };
      }
      return {
        subjects: [row("Unrelated elective", "ZZ999", "Semester 1"), row("Another", "ZZ998", "Semester 2")],
        durationYears: 2,
        finalYearProject: "Changed project title",
      };
    };

    const first = await runTranscriptExtraction({ fileBytes: FIXTURE, text: FIXTURE, extract });
    const second = await runTranscriptExtraction({ fileBytes: FIXTURE, text: FIXTURE, extract });

    assert.equal(calls, 1);
    assert.equal(first.subjectCount, 3);
    assert.equal(first.durationYears, 4);
    assert.match(first.durationSource, /semester headings/);
    assert.equal(first.finalYearProject, "Final Year Project");
    assert.equal(second.durationYears, first.durationYears);
    assert.equal(second.subjectCount, first.subjectCount);
    assert.equal(second.finalYearProject, first.finalYearProject);
    assert.equal(second.durationSource, first.durationSource);
  });

  it("does not cache a heuristic fallback or a failed read", async () => {
    let calls = 0;
    const extract = async () => {
      calls += 1;
      return {
        subjects: [row(calls === 1 ? "Heuristic subject" : "Groq subject", "EE101")],
        durationYears: calls === 1 ? null : 4,
        finalYearProject: calls === 1 ? "Heuristic project" : "Final Year Project",
        heuristic: calls === 1,
      };
    };
    const first = await runTranscriptExtraction({ fileBytes: "heuristic-bytes", text: FIXTURE, extract });
    const second = await runTranscriptExtraction({ fileBytes: "heuristic-bytes", text: FIXTURE, extract });
    assert.equal(calls, 2);
    assert.equal(first.finalYearProject, "Heuristic project");
    assert.equal(second.finalYearProject, "Final Year Project");
    // Duration comes from detectProgrammeDuration (single source of truth), not the LLM.
    assert.match(second.durationSource, /semester headings/);

    let attempts = 0;
    await assert.rejects(
      runTranscriptExtraction({
        fileBytes: "fails",
        text: FIXTURE,
        extract: async () => {
          attempts += 1;
          throw new Error("groq timeout");
        },
      }),
      /groq timeout/,
    );
    await assert.rejects(
      runTranscriptExtraction({
        fileBytes: "fails",
        text: FIXTURE,
        extract: async () => {
          attempts += 1;
          throw new Error("groq timeout");
        },
      }),
      /groq timeout/,
    );
    assert.equal(attempts, 2);
  });

  it("de-duplicates page-break repeats by normalised code and title", () => {
    const rows = dedupeSubjects([
      row("Circuit Theory", "EE-101"),
      row("Circuit Theory", "EE101"),
      row("Workshop Practice", "ME201"),
      row("Workshop Practice", "EE201"),
    ]);
    assert.equal(rows.length, 3);
    assert.equal(rows[0]!.isRepeat, true);
  });

  it("same file hash is the same cache key across cases; parser version is part of it", () => {
    const file = "abc123";
    const a = hashSubjectInput([{ id: "doc-case-a", text: "Semester 1", degreeLevel: "bachelor", sha256: file }]);
    const b = hashSubjectInput([{ id: "doc-case-b", text: "Semester 1", degreeLevel: "bachelor", sha256: file }]);
    assert.equal(a, b);
    assert.equal(educationReadCacheKey([file], "bachelor"), educationReadCacheKey([file], "bachelor"));
    assert.notEqual(educationReadCacheKey([file], "bachelor"), educationReadCacheKey(["other"], "bachelor"));
    assert.match(TRANSCRIPT_PARSER_VERSION, /^v9-/);
    assert.notEqual(
      educationReadCacheKey([file], "bachelor"),
      createHash("sha256").update(`v7-duration-detect|EDUCATION|bachelor|${file}`).digest("hex"),
      "old parser cache keys must not match after a bump",
    );
  });
});
