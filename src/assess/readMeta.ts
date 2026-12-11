/**
 * Diagnostic record of how the transcript was read: parser version, build,
 * where the education fields came from, the duration evidence and cache use.
 * Stored on case-wide FieldSource rows (no schema change); never used by
 * scoring, thresholds or ranking.
 */
import { prisma } from "../lib/prisma.js";
import { buildCommit } from "../lib/buildInfo.js";
import {
  detectProgrammeDuration,
  durationRawFromText,
  type DurationConflict,
} from "./detectProgrammeDuration.js";
import { TRANSCRIPT_PARSER_VERSION } from "./transcriptReadCache.js";

/** Case-wide row: finalValue = JSON ReadMeta of the last transcript read. */
export const TRANSCRIPT_READ_META_FIELD = "transcript.readMeta";
/** Per degree level row: finalValue = JSON EducationReadMeta of the last education read. */
export const EDUCATION_READ_META_FIELD = "transcript.educationRead";

export type EducationSource = "llm" | "llm-retry" | "heuristic";

export type EducationReadMeta = {
  source: EducationSource;
  rejectReason: string | null;
};

export type DurationRaw = {
  documentId: string;
  header: string | null;
  headings: string[];
};

/** Duration per qualification level, exactly as Verify details shows it (countDuration → detector). */
export type LevelDuration = {
  degreeLevel: string;
  years: number | null;
  source: string | null;
  conflict: string | null;
};

export type ReadMeta = {
  parserVersion: string;
  gitCommit: string;
  educationSource: EducationSource | null;
  educationRejectReason: string | null;
  durationSource: string | null;
  /** Years for the first qualification shown (null on conflict / nothing printed). */
  durationYears?: number | null;
  durationByLevel?: LevelDuration[];
  durationRaw: DurationRaw[];
  durationConflicts: Array<DurationConflict & { documentId: string }>;
  pagesFailed: number[];
  cacheHit: boolean;
};

/**
 * Education source for one level read. Heuristic only when the Groq call
 * failed (after its one retry) or returned unparseable JSON; llm-retry when
 * Groq needed a retry or left the title empty (filled from the page text);
 * llm otherwise. Empty fields never make a read "heuristic".
 */
export function educationReadMetaOf(input: {
  groqError: string | null;
  emptyFields: boolean;
  attempts: number | null;
  titleFilledFromText: boolean;
}): EducationReadMeta {
  if (input.groqError) {
    return { source: "heuristic", rejectReason: input.groqError.slice(0, 200) };
  }
  if (input.titleFilledFromText) {
    return { source: "llm-retry", rejectReason: "empty_title" };
  }
  if ((input.attempts ?? 1) > 1) {
    return { source: "llm-retry", rejectReason: `retried (${input.attempts} attempts)` };
  }
  return { source: "llm", rejectReason: null };
}

/** readMeta returned with one education read; the UI's "Heuristic fallback" label reads only this. */
export function educationResultReadMeta(meta: EducationReadMeta | null): {
  educationSource: EducationSource | null;
  educationRejectReason: string | null;
} {
  return { educationSource: meta?.source ?? null, educationRejectReason: meta?.rejectReason ?? null };
}

/** Worst source across degree levels: heuristic > llm-retry > llm. */
export function combineEducationMeta(
  metas: readonly EducationReadMeta[],
): { source: EducationSource | null; rejectReason: string | null } {
  if (!metas.length) return { source: null, rejectReason: null };
  const rank: Record<EducationSource, number> = { llm: 0, "llm-retry": 1, heuristic: 2 };
  const worst = metas.reduce((a, b) => (rank[b.source] > rank[a.source] ? b : a));
  const reasons = [...new Set(metas.map((m) => m.rejectReason).filter((r): r is string => !!r))];
  return { source: worst.source, rejectReason: reasons.length ? reasons.join("; ") : null };
}

/** Pure: assemble the read record from the transcripts and the read outcome. */
export function buildReadMeta(input: {
  transcripts: ReadonlyArray<{ id: string; text: string | null }>;
  education: readonly EducationReadMeta[];
  pagesFailed: readonly number[];
  cacheHit: boolean;
  gitCommit?: string;
}): ReadMeta {
  const durationRaw: DurationRaw[] = [];
  const durationConflicts: ReadMeta["durationConflicts"] = [];
  const sources: string[] = [];
  for (const t of input.transcripts) {
    const text = t.text ?? "";
    if (!text.trim()) continue;
    const detected = detectProgrammeDuration(text);
    if (detected.source) sources.push(detected.source);
    for (const c of detected.conflicts) durationConflicts.push({ ...c, documentId: t.id });
    durationRaw.push({ documentId: t.id, ...durationRawFromText(text) });
  }
  const education = combineEducationMeta(input.education);
  return {
    parserVersion: TRANSCRIPT_PARSER_VERSION,
    gitCommit: input.gitCommit ?? buildCommit(),
    educationSource: education.source,
    educationRejectReason: education.rejectReason,
    durationSource: sources.length ? [...new Set(sources)].join("; ") : null,
    durationRaw,
    durationConflicts,
    pagesFailed: [...new Set(input.pagesFailed)].sort((a, b) => a - b),
    cacheHit: input.cacheHit,
  };
}

/**
 * Replace the per-document duration guess with the per-level result the
 * summary computed, so readMeta always matches the Duration field.
 */
export function withLevelDurations(meta: ReadMeta, levels: readonly LevelDuration[]): ReadMeta {
  if (!levels.length) return meta;
  const sources = [...new Set(levels.map((l) => l.source).filter((s): s is string => !!s))];
  return {
    ...meta,
    durationSource: sources.length ? sources.join("; ") : meta.durationSource,
    durationYears: levels[0]!.years,
    durationByLevel: [...levels],
  };
}

function parseJson<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function parseEducationReadMeta(raw: string | null | undefined): EducationReadMeta | null {
  const v = parseJson<Partial<EducationReadMeta>>(raw);
  if (!v || (v.source !== "llm" && v.source !== "llm-retry" && v.source !== "heuristic")) return null;
  return { source: v.source, rejectReason: typeof v.rejectReason === "string" ? v.rejectReason : null };
}

export function parseReadMeta(raw: string | null | undefined): ReadMeta | null {
  const v = parseJson<ReadMeta>(raw);
  return v && typeof v.parserVersion === "string" ? v : null;
}

export async function saveEducationReadMeta(
  caseId: string,
  degreeLevel: string,
  meta: EducationReadMeta,
): Promise<void> {
  const finalValue = JSON.stringify(meta);
  await prisma.fieldSource.upsert({
    where: {
      caseId_field_degreeLevel: {
        caseId,
        field: EDUCATION_READ_META_FIELD,
        degreeLevel: degreeLevel as never,
      },
    },
    create: {
      caseId,
      field: EDUCATION_READ_META_FIELD,
      degreeLevel: degreeLevel as never,
      extractedValue: meta.source,
      finalValue,
    },
    update: { extractedValue: meta.source, finalValue },
  });
}

/** Education metas saved for the case (all degree levels). */
export function educationMetasFrom(
  fieldSources: ReadonlyArray<{ field: string; finalValue: string | null }>,
): EducationReadMeta[] {
  return fieldSources
    .filter((f) => f.field === EDUCATION_READ_META_FIELD)
    .map((f) => parseEducationReadMeta(f.finalValue))
    .filter((m): m is EducationReadMeta => m != null);
}

export function savedReadMetaFrom(
  fieldSources: ReadonlyArray<{ field: string; degreeLevel?: unknown; finalValue: string | null }>,
): ReadMeta | null {
  const row = fieldSources.find((f) => f.field === TRANSCRIPT_READ_META_FIELD && f.degreeLevel == null);
  return parseReadMeta(row?.finalValue);
}

/** Case-wide row (degreeLevel null): Prisma upsert cannot match a null in a compound key. */
export async function saveReadMeta(caseId: string, meta: ReadMeta): Promise<void> {
  const finalValue = JSON.stringify(meta);
  const existing = await prisma.fieldSource.findFirst({
    where: { caseId, field: TRANSCRIPT_READ_META_FIELD, degreeLevel: null },
  });
  if (existing) {
    await prisma.fieldSource.update({
      where: { id: existing.id },
      data: { extractedValue: meta.parserVersion, finalValue },
    });
  } else {
    await prisma.fieldSource.create({
      data: {
        caseId,
        field: TRANSCRIPT_READ_META_FIELD,
        degreeLevel: null,
        extractedValue: meta.parserVersion,
        finalValue,
      },
    });
  }
}
