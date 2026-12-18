import { config } from "../config.js";
import { prisma } from "../lib/prisma.js";
import { LATERAL_FIELD, priorStudyDocumentIds } from "../assess/lateralEntry.js";
import { detectProgrammeDuration } from "../assess/detectProgrammeDuration.js";
import { isStudyExperience } from "../assess/workExperience.js";
import {
  formatGroqErrorForLog,
  loadGroqKeys,
} from "../lib/groqClient.js";
import { acquireParseSlot } from "../lib/rateLimit.js";
import { degreeReaderWindow } from "../parse/degreeReaderText.js";
import {
  generateJsonGroqSplit,
  mergeCvEducationParts,
  mergeExperienceParts,
} from "../parse/groqFormParse.js";
import {
  guessEngineeringRelated,
  heuristicsCvEducationEntries,
  heuristicsExperienceFromText,
} from "../parse/heuristics.js";
import { rolesFromDurationLayout, withLlmDomainMatch } from "../parse/cvRoleLayout.js";
import { mergeEducation } from "../parse/mergeEducation.js";
import {
  alignResultCardSources,
  applyPrintedCompletionYear,
  completionYearFromSources,
} from "../parse/resultCardEducation.js";
import {
  educationResultFlags,
  type LevelMismatch,
} from "../parse/levelMismatch.js";
import { readLevelEducation } from "../parse/levelEducationRead.js";
import {
  educationResultReadMeta,
  saveEducationReadMeta,
  type EducationReadMeta,
} from "../assess/readMeta.js";
import {
  cvEducationSystemPrompt,
  educationMultiSystemPrompt,
  experienceSystemPrompt,
} from "../parse/prompts.js";
import {
  cvEducationExtractSchema,
  experienceExtractSchema,
  type CvEducationEntry,
  type DegreeLevelLabel,
  type DocumentTypeLabel,
  type EducationExtract,
  type PerSourceEducation,
} from "../parse/schemas.js";
import { correctOcrEducationText } from "../parse/ocrCorrect.js";
import {
  EDUCATION_GROQ_RETRY_DELAYS_MS,
  educationFileHash,
  educationRequestTimeoutMs,
  imageNeedsOcr,
} from "../parse/educationGroq.js";
import { readImageWithOcr } from "./extract.js";
import {
  clientNameFromCvText,
  saveClientName,
  sanitizeClientName,
} from "../lib/clientName.js";
import {
  sanitizeEducationExtract,
  sanitizeExtractedLabel,
} from "../parse/sanitizeExtracted.js";

async function ocrImageBeforeRead<
  T extends {
    id: string;
    caseId: string;
    type: string;
    format: "PDF" | "PNG" | "JPG" | "DOCX";
    originalName: string;
    text: string | null;
    extractionMethod: string | null;
    sha256: string;
  },
>(doc: T): Promise<T> {
  if (!imageNeedsOcr(doc)) return doc;
  console.log(
    `[parse/education] image doc=${doc.id} sha256=${doc.sha256} — OCR before Groq`,
  );
  const text = await readImageWithOcr(doc);
  if (!text?.trim()) return doc;
  return { ...doc, text, extractionMethod: "ocr" };
}

/**
 * Parse every education entry on a CV, each tagged with a degreeLevel guess.
 * Does not filter by case.selectedDegreeLevels — callers do that.
 */
export async function parseCvEducationEntries(
  cvText: string,
  opts?: { sha256?: string | null; timeoutMs?: number },
): Promise<{ entries: CvEducationEntry[]; fallback: boolean; geminiRaw: unknown }> {
  const cleaned = correctOcrEducationText(cvText.slice(0, 20_000), "cv").text;
  let data: unknown;
  let fallback = false;

  try {
    await acquireParseSlot(config.parseRpm);
    const out = await generateJsonGroqSplit({
      bodyText: cleaned,
      header: "--- CV text ---",
      systemPrompt: cvEducationSystemPrompt(),
      responseSchema: cvEducationExtractSchema,
      mergeParts: mergeCvEducationParts,
      maxTokens: 3072,
      requestTimeoutMs: opts?.timeoutMs,
      retryDelaysMs: EDUCATION_GROQ_RETRY_DELAYS_MS,
      retryTimeout: true,
    });
    data = out.data;
  } catch (err) {
    console.warn(
      `[parse/cv-education] Groq failed (${formatGroqErrorForLog(err, opts?.sha256)}) — heuristics fallback`,
    );
    data = heuristicsCvEducationEntries(cleaned);
    fallback = true;
  }

  let parsed = cvEducationExtractSchema.safeParse(data);
  if (!parsed.success || !parsed.data.entries.length) {
    if (!fallback) {
      console.warn(
        "[parse/cv-education] empty/invalid Groq entries — heuristics fallback",
      );
    }
    data = heuristicsCvEducationEntries(cleaned);
    parsed = cvEducationExtractSchema.safeParse(data);
    fallback = true;
  }

  const entries = (parsed.success ? parsed.data.entries : []).map((e) => ({
    ...sanitizeEducationExtract(e),
    degreeLevel: e.degreeLevel,
  }));

  return { entries, fallback, geminiRaw: data };
}

/** Filter CV multi-entries down to one degree level (first match). */
export function pickCvEntryForLevel(
  entries: CvEducationEntry[],
  degreeLevel: DegreeLevelLabel,
): EducationExtract | null {
  const hit = entries.find((e) => e.degreeLevel === degreeLevel);
  if (!hit) return null;
  const { degreeLevel: _level, ...rest } = hit;
  return rest;
}

export async function parseEducation(
  caseId: string,
  degreeLevel: DegreeLevelLabel = "bachelor",
) {
  const caseRow = await prisma.case.findUnique({
    where: { id: caseId },
    select: { selectedDegreeLevels: true },
  });
  if (
    caseRow?.selectedDegreeLevels?.length &&
    !caseRow.selectedDegreeLevels.includes(degreeLevel)
  ) {
    return {
      qualification: null,
      bachelors: null,
      degreeLevel,
      fields: {},
      fromCvOnly: false,
      flags: ["level_not_selected"],
      message: `Degree level "${degreeLevel}" is not in selectedDegreeLevels`,
      geminiRaw: null,
      fallback: false,
    };
  }

  const docs = await prisma.document.findMany({
    where: {
      caseId,
      status: "DONE",
      text: { not: null },
      OR: [
        { type: "CV" },
        {
          type: { in: ["TRANSCRIPT", "CERTIFICATE"] },
          degreeLevel,
        },
        // Legacy single-degree docs stored without degreeLevel → treat as bachelor
        ...(degreeLevel === "bachelor"
          ? [
              {
                type: {
                  in: ["TRANSCRIPT", "CERTIFICATE"] as Array<
                    "TRANSCRIPT" | "CERTIFICATE"
                  >,
                },
                degreeLevel: null,
              },
            ]
          : []),
      ],
    },
  });

  // Earlier-study transcripts (lateral entry) are not part of this qualification.
  const priorStudy = priorStudyDocumentIds(
    await prisma.fieldSource.findMany({ where: { caseId, field: LATERAL_FIELD } }),
  );
  const cvDoc = docs.find((d) => d.type === "CV");
  const levelDocs = docs.filter((d) => d.type !== "CV" && !priorStudy.has(d.id));
  const preparedLevels = [];
  for (const doc of levelDocs) preparedLevels.push(await ocrImageBeforeRead(doc));
  const preparedCv = cvDoc ? await ocrImageBeforeRead(cvDoc) : null;

  if (!cvDoc && !levelDocs.length) {
    return {
      qualification: null,
      bachelors: null,
      degreeLevel,
      fields: {},
      fromCvOnly: false,
      flags: ["no_documents"],
      message: "No extracted documents to read for this degree level",
      geminiRaw: null,
      fallback: false,
    };
  }

  const labeled = preparedLevels
    .map((doc) => {
      const raw = (doc.text ?? "").trim();
      if (!raw) return null;
      const { text } = correctOcrEducationText(raw, doc.id);
      return {
        documentId: doc.id,
        documentType: doc.type as DocumentTypeLabel,
        text,
      };
    })
    .filter((d): d is NonNullable<typeof d> => d != null);

  let sources: PerSourceEducation[] = [];
  let data: Record<string, unknown> = { sources: [] };
  let fallback = false;
  let geminiMeta: { keyUsed?: string; modelUsed?: string } = {};
  let cvGeminiRaw: unknown = null;
  let levelMismatches: LevelMismatch[] = [];
  let educationMeta: EducationReadMeta | null = null;

  // Transcript / certificate — one Groq call on the opening and closing pages.
  // Subject lines stay on the parallel multi-key extract.
  if (labeled.length) {
    await acquireParseSlot(config.parseRpm);
    const bodyText = labeled
      .map(
        (d) =>
          `=== SOURCE documentId=${d.documentId} documentType=${d.documentType} ===\n${degreeReaderWindow(d.text)}`,
      )
      .join("\n\n");
    const header =
      `Target degreeLevel=${degreeLevel}. Extract fields for this level. ` +
      `If a TRANSCRIPT or CERTIFICATE prints only one award and it is a different level ` +
      `(e.g. National Certificate, National Diploma), still copy that award and its issuer. ` +
      `Priority fields: degreeTitle and institution, copied from the printed award and the issuing body. ` +
      `Each source below is the opening and the closing of that file. ` +
      `The unit list in the middle is omitted. A unit line is not a degree title.`;

    const keys = loadGroqKeys();
    const fileHash = educationFileHash(preparedLevels);
    const requestTimeoutMs = educationRequestTimeoutMs(preparedLevels);
    console.log(
      `[parse/education/${degreeLevel}] groq timeoutMs=${requestTimeoutMs} sha256=${fileHash ?? "n/a"} keys=${keys.length} retries=1`,
    );
    const resolved = await readLevelEducation({
      labeled,
      degreeLevel,
      prompt: `${header}\n\n${bodyText}`,
      systemPrompt: educationMultiSystemPrompt(),
      keys,
      requestTimeoutMs,
      retryDelayMs: EDUCATION_GROQ_RETRY_DELAYS_MS[0],
      fileHash,
    });
    geminiMeta = resolved.geminiMeta;
    sources = resolved.sources;
    data = resolved.data;
    fallback = resolved.fallback;
    levelMismatches = resolved.levelMismatches;
    educationMeta = resolved.meta;
    await saveEducationReadMeta(caseId, degreeLevel, educationMeta).catch((err) =>
      console.warn(
        `[parse/education/${degreeLevel}] read meta not saved: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
  }

  // CV contribution: multi-entry parse, keep only this degreeLevel
  if (preparedCv?.text?.trim()) {
    const cvParsed = await parseCvEducationEntries(preparedCv.text, {
      sha256: preparedCv.sha256,
      timeoutMs: educationRequestTimeoutMs([preparedCv]),
    });
    cvGeminiRaw = cvParsed.geminiRaw;
    if (cvParsed.fallback) fallback = true;
    educationMeta ??= cvParsed.fallback
      ? { source: "heuristic", rejectReason: "cv_read_failed" }
      : { source: "llm", rejectReason: null };
    const cvExtract = pickCvEntryForLevel(cvParsed.entries, degreeLevel);
    if (cvExtract) {
      sources.push({
        documentId: preparedCv.id,
        documentType: "CV",
        extract: sanitizeEducationExtract(cvExtract),
        degreeLevel,
      });
    }
  }

  if (!sources.length) {
    return {
      qualification: null,
      bachelors: null,
      degreeLevel,
      fields: {},
      fromCvOnly: false,
      flags: ["no_text"],
      message: `No usable education text for ${degreeLevel}`,
      geminiRaw: { levelDocs: data, cv: cvGeminiRaw },
      fallback,
      readMeta: educationResultReadMeta(educationMeta),
    };
  }

  const levelTexts = new Map(labeled.map((d) => [d.documentId, d.text]));
  const printed = applyPrintedCompletionYear(sources, levelTexts);
  printed.forEach((source, i) => {
    const before = sources[i]?.extract.end ?? null;
    if (source.extract.end === before) return;
    const text = levelTexts.get(source.documentId) ?? "";
    const at = text.search(/final\s+exam|date\s+of\s+(?:issue|passing)/i);
    console.info(
      `[parse/education/${degreeLevel}] doc=${source.documentId} end ${before ?? "none"} → ${source.extract.end} from ${JSON.stringify(at >= 0 ? text.slice(Math.max(0, at - 40), at + 80) : "")}`,
    );
  });
  sources = alignResultCardSources(printed, levelTexts);
  // Single source of truth: detectProgrammeDuration after extraction, before merge/cache.
  sources = sources.map((source) => {
    const text = levelTexts.get(source.documentId) ?? "";
    const detected = detectProgrammeDuration(text);
    if (detected.conflicts.length) {
      console.info(
        `[duration] doc=${source.documentId} conflict=${JSON.stringify(detected.conflicts)}`,
      );
      return {
        ...source,
        extract: { ...source.extract, statedDuration: null },
      };
    }
    if (detected.years != null) {
      return {
        ...source,
        extract: {
          ...source.extract,
          statedDuration: `${detected.years} years`,
        },
      };
    }
    // Bypass LLM/heuristic statedDuration guesses when the detector found nothing.
    if (source.extract.statedDuration?.trim()) {
      console.info(
        `[duration] doc=${source.documentId} bypassing extract stated=${source.extract.statedDuration}`,
      );
    }
    return {
      ...source,
      extract: { ...source.extract, statedDuration: null },
    };
  });

  const merged = mergeEducation(sources);

  const completionYear = completionYearFromSources(
    sources.map((s) => ({ documentType: s.documentType, end: s.extract.end })),
  );

  const qualificationData = {
    degreeTitle: merged.fields.degreeTitle.value,
    institution: merged.fields.institution.value,
    country: merged.fields.country.value,
    ...(completionYear != null ? { completionYear } : {}),
  };

  await prisma.qualification.upsert({
    where: { caseId_degreeLevel: { caseId, degreeLevel } },
    create: {
      caseId,
      degreeLevel,
      ...qualificationData,
    },
    update: qualificationData,
  });

  const fieldEntries = Object.entries(merged.fields) as Array<
    [keyof typeof merged.fields, (typeof merged.fields)[keyof typeof merged.fields]]
  >;

  for (const [field, meta] of fieldEntries) {
    await prisma.fieldSource.upsert({
      where: {
        caseId_field_degreeLevel: {
          caseId,
          field,
          degreeLevel,
        },
      },
      create: {
        caseId,
        field,
        degreeLevel,
        sourceDocumentId: meta.sourceDocumentId,
        extractedValue: meta.value,
        finalValue: meta.value,
        confidence: meta.confidence,
        alternatives: meta.alternatives,
      },
      update: {
        sourceDocumentId: meta.sourceDocumentId,
        extractedValue: meta.value,
        finalValue: meta.value,
        confidence: meta.confidence,
        alternatives: meta.alternatives,
      },
    });
  }

  const block = qualificationData;

  return {
    qualification: { degreeLevel, ...block },
    /** @deprecated Compat for single-bachelor UI — same as qualification when level is bachelor */
    bachelors: degreeLevel === "bachelor" ? block : null,
    degreeLevel,
    fields: merged.fields,
    fromCvOnly: merged.fromCvOnly,
    flags: educationResultFlags(merged.flags, fallback, levelMismatches),
    levelMismatches,
    geminiRaw: { levelDocs: data, cv: cvGeminiRaw },
    fallback,
    readMeta: educationResultReadMeta(educationMeta),
    geminiMeta,
    perSource: sources.map((s) => ({
      documentId: s.documentId,
      documentType: s.documentType,
      degreeLevel: s.degreeLevel ?? degreeLevel,
      extract: s.extract,
    })),
  };
}

export async function parseExperience(caseId: string) {
  const cv = await prisma.document.findFirst({
    where: { caseId, type: "CV", status: "DONE", text: { not: null } },
    orderBy: { updatedAt: "desc" },
  });
  if (!cv?.text?.trim()) {
    throw new Error("CV text is not ready");
  }

  await acquireParseSlot(config.parseRpm);

  const cvText = correctOcrEducationText(
    cv.text.slice(0, 20_000),
    cv.id,
  ).text;
  let data: Record<string, unknown>;
  let fallback = false;
  let geminiMeta: { keyUsed?: string; modelUsed?: string } = {};

  try {
    const out = await generateJsonGroqSplit({
      bodyText: cvText,
      header: "--- CV text ---",
      systemPrompt: experienceSystemPrompt(),
      responseSchema: experienceExtractSchema,
      mergeParts: mergeExperienceParts,
      maxTokens: 6144,
      splitAcrossKeys: false,
    });
    data = out.data;
    geminiMeta = { keyUsed: out.keyUsed, modelUsed: out.modelUsed };
  } catch (err) {
    console.warn(
      `[parse/experience] Groq failed (${formatGroqErrorForLog(err)}) — using heuristics fallback`,
    );
    data = heuristicsExperienceFromText(cvText) as unknown as Record<
      string,
      unknown
    >;
    fallback = true;
  }

  let parsed = experienceExtractSchema.safeParse(data);
  // Applicant name for the Clients page (kept even if rows fall back to heuristics).
  const llmName =
    !fallback && parsed.success
      ? sanitizeClientName(parsed.data.applicantName ?? null)
      : null;
  if (!parsed.success || !parsed.data.rows.length) {
    if (!fallback) {
      console.warn(
        "[parse/experience] empty/invalid Groq rows — heuristics fallback",
      );
    }
    data = heuristicsExperienceFromText(cvText) as unknown as Record<
      string,
      unknown
    >;
    parsed = experienceExtractSchema.safeParse(data);
    fallback = true;
  }

  const llmRows = parsed.success ? parsed.data.rows : [];
  const layoutRows = rolesFromDurationLayout(cvText);
  if (layoutRows.length >= 2 && layoutRows.length !== llmRows.length) {
    console.log(
      `[parse/experience] case=${caseId} roles from the CV's Duration/Position lines: ${layoutRows.length} (AI read ${llmRows.length})`,
    );
  }
  const roleRows =
    layoutRows.length >= 2
      ? withLlmDomainMatch(layoutRows, llmRows).map((row) => ({
          ...row,
          domainMatch: row.domainMatch ?? guessEngineeringRelated(row.title, row.employer),
        }))
      : llmRows;

  // Keep any row with employer and/or title — dates are optional.
  const rows = roleRows
    .map((r) => ({
      ...r,
      employer: sanitizeExtractedLabel(r.employer),
      title: sanitizeExtractedLabel(r.title),
      start: sanitizeExtractedLabel(r.start),
      end: sanitizeExtractedLabel(r.end),
    }))
    .filter((r) => !isStudyExperience(r.title) && Boolean(r.employer?.trim() || r.title?.trim()));

  const sorted = [...rows].sort(
    (a, b) =>
      compareExperienceDates(b.start, b.end) -
      compareExperienceDates(a.start, a.end),
  );

  if (llmName) {
    await saveClientName(caseId, cv.id, llmName, "cv_llm");
  } else {
    await saveClientName(caseId, cv.id, clientNameFromCvText(cv.text), "cv_text");
  }

  await prisma.experienceRow.deleteMany({ where: { caseId } });

  if (!sorted.length) {
    await prisma.experienceRow.create({
      data: {
        caseId,
        employer: null,
        title: null,
        start: null,
        end: null,
        domainSuggested: null,
        domainFinal: null,
        sortOrder: 0,
      },
    });
  } else {
    await prisma.experienceRow.createMany({
      data: sorted.map((row, index) => ({
        caseId,
        employer: row.employer,
        title: row.title,
        start: row.start,
        end: row.end,
        domainSuggested: row.domainMatch,
        domainFinal: row.domainMatch,
        sortOrder: index,
      })),
    });
  }

  const saved = await prisma.experienceRow.findMany({
    where: { caseId },
    orderBy: { sortOrder: "asc" },
  });

  return {
    rows: saved,
    sourceDocumentId: cv.id,
    // The name is stored for the Clients page only — keep it out of the Step 2 read result.
    geminiRaw: withoutApplicantName(data),
    fallback,
    geminiMeta,
  };
}

function compareExperienceDates(
  start: string | null | undefined,
  end: string | null | undefined,
): number {
  const raw = end && !/present|current|ongoing/i.test(end) ? end : start;
  if (raw) {
    const m = raw.match(/(19|20)\d{2}/);
    if (m) return Number(m[0]);
  }
  return 0;
}

function withoutApplicantName(data: Record<string, unknown>): Record<string, unknown> {
  if (!data || typeof data !== "object" || !("applicantName" in data)) return data;
  const { applicantName: _name, ...rest } = data;
  return rest;
}
