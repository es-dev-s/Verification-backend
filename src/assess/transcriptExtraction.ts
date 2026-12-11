/**
 * One transcript read: cache by file bytes, de-duplicate subjects, and fill
 * a missing LLM duration from semester/year headings. The second call with
 * the same bytes returns the first result until the parser version changes.
 */
import { detectProgrammeDuration } from "./detectProgrammeDuration.js";
import { dedupeSubjects } from "./extractSubjects.js";
import type { ExtractedSubjectRow } from "./schemas.js";
import { findFinalProject } from "./transcriptData.js";
import {
  getCachedTranscriptRead,
  putCachedTranscriptRead,
  sha256Bytes,
  TRANSCRIPT_PARSER_VERSION,
} from "./transcriptReadCache.js";

export type TranscriptExtractionYield = {
  subjects: ExtractedSubjectRow[];
  /** Years the model returned, or null when it did not. */
  durationYears: number | null;
  finalYearProject: string | null;
  heuristic?: boolean;
  failed?: boolean;
};

export type TranscriptExtractionResult = {
  durationYears: number | null;
  durationSource: string;
  subjectCount: number;
  finalYearProject: string | null;
  subjects: ExtractedSubjectRow[];
};

export async function runTranscriptExtraction(input: {
  fileBytes: Buffer | Uint8Array | string;
  text: string;
  extract: (text: string) => Promise<TranscriptExtractionYield>;
}): Promise<TranscriptExtractionResult> {
  const fileSha256 = sha256Bytes(input.fileBytes);
  const cached = getCachedTranscriptRead(fileSha256);
  if (cached) {
    console.info(
      `[transcript-read] cache hit sha256=${fileSha256} parser=${TRANSCRIPT_PARSER_VERSION} subjects=${cached.subjectCount}`,
    );
    return {
      durationYears: cached.durationYears,
      durationSource: cached.durationSource,
      subjectCount: cached.subjectCount,
      finalYearProject: cached.finalYearProject,
      subjects: cached.subjects,
    };
  }

  let raw: TranscriptExtractionYield;
  try {
    raw = await input.extract(input.text);
  } catch (err) {
    console.warn(
      `[transcript-read] failed sha256=${fileSha256} — not cached (${err instanceof Error ? err.message : String(err)})`,
    );
    throw err;
  }

  const subjects = dedupeSubjects(raw.subjects);
  // Single source of truth after extraction, before cache write.
  const detected = detectProgrammeDuration(input.text);
  let durationYears: number | null = detected.years;
  let durationSource =
    detected.conflicts.length
      ? "conflict"
      : detected.source ?? (detected.years == null ? "none" : "detected");
  // Ignore the extractor's durationYears — detectProgrammeDuration owns this field.
  void raw.durationYears;
  const finalYearProject =
    raw.finalYearProject?.trim() ||
    findFinalProject(subjects, null)?.title ||
    null;
  const result: TranscriptExtractionResult = {
    durationYears,
    durationSource,
    subjectCount: subjects.length,
    finalYearProject,
    subjects,
  };

  if (raw.heuristic || raw.failed) {
    console.warn(
      `[transcript-read] ${raw.heuristic ? "heuristic-fallback" : "failed"} sha256=${fileSha256} — not cached`,
    );
    return result;
  }

  putCachedTranscriptRead({
    parserVersion: TRANSCRIPT_PARSER_VERSION,
    fileSha256,
    ...result,
  });
  return result;
}
