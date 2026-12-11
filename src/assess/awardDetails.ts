/**
 * Award details for Upload & details (Phase 1): award level (with AQF level)
 * and field of study. Award level comes from the extracted degree title.
 * Field of study comes from that title, or from a Branch / Major /
 * Specialisation / Stream line when the title has no specialisation.
 * Deterministic: no extra LLM call.
 */
import { prisma } from "../lib/prisma.js";
import {
  inlineFieldOfStudy,
  isTrailingTitleLabel,
  sanitizeDegreeTitle,
  stripTrailingLabelWords,
} from "../parse/sanitizeExtracted.js";
import { AQF, AWARD_LABELS, detectAwardLevel } from "./gate1.js";
import { degreeLevelToQualification } from "./extractSubjects.js";
import { expandFieldAbbreviations, normalizeFieldOfStudyLabel } from "./businessDegree.js";
import {
  FIELD_OF_STUDY_ID_FIELD,
  matchStudyFieldText,
  studyFieldById,
  studyFieldPlainText,
  type StudyFieldDef,
} from "./fieldOfStudyList.js";
import type { Gate1AwardLevel } from "./schemas.js";

export const AWARD_LEVEL_FIELD = "awardLevel";
export const FIELD_OF_STUDY_FIELD = "fieldOfStudy";
export { FIELD_OF_STUDY_ID_FIELD };

export const AWARD_LEVELS = Object.keys(AQF) as Gate1AwardLevel[];

export type AwardDetails = {
  awardLevel: Gate1AwardLevel;
  aqfLevel: number | null;
  awardLabel: string;
  fieldOfStudy: string | null;
};

/** A stored award level value, or null when empty / not a known level. */
export function parseAwardLevel(value: string | null | undefined): Gate1AwardLevel | null {
  const v = (value ?? "").trim();
  if (!v || v === "unknown") return null;
  return (AWARD_LEVELS as string[]).includes(v) ? (v as Gate1AwardLevel) : null;
}

export function awardLabel(level: Gate1AwardLevel): string {
  return AWARD_LABELS[level];
}

export function deriveAwardDetails(input: {
  degreeLevel: string | null;
  title: string | null;
  texts?: string[];
}): AwardDetails {
  // One cleaned title for award + field — Upload and Verify both reuse this.
  const title = sanitizeDegreeTitle(input.title) ?? input.title;
  const { award, aqfLevel } = detectAwardLevel({
    level: degreeLevelToQualification(input.degreeLevel, title),
    title,
    rawLevel: input.degreeLevel,
    texts: input.texts ?? [],
  });
  const expanded = expandFieldAbbreviations(title);
  const rawField =
    inlineFieldOfStudy(input.title) ??
    fieldOfStudyFromTitle(title) ??
    (expanded && expanded !== title ? fieldOfStudyFromTitle(expanded) ?? bareFieldTitle(expanded) : null) ??
    fieldOfStudyFromTexts(input.texts ?? []);
  const field =
    rawField && !isTrailingTitleLabel(rawField)
      ? normalizeFieldOfStudyLabel(rawField) ?? rawField
      : null;
  return {
    awardLevel: award,
    aqfLevel,
    awardLabel: AWARD_LABELS[award],
    fieldOfStudy: field,
  };
}

/**
 * Degree title shown beside field of study. Keep "(Honours)", "(Mechanical)",
 * "in X", and "– X" — never truncate before the specialisation.
 */
export function displayDegreeTitle(title: string | null | undefined): string | null {
  const cleaned = sanitizeDegreeTitle(title) ?? title?.replace(/\s+/g, " ").trim() ?? null;
  return cleaned || null;
}

/** "BSCS" → expanded "Computer Science": the whole title is the field. */
function bareFieldTitle(expanded: string): string | null {
  const t = expanded.replace(/^(?:b\.?\s*s\.?\s*c?\.?|b\.?\s*e\.?|b\.?\s*tech\.?)\s+/i, "").trim();
  return t && matchStudyFieldText(t) ? t : null;
}

/**
 * Dropdown value for an extracted field: a list entry (alias / normalised
 * match), else Others with the printed field text. Null only when the
 * transcript has no field at all — never Electrical & Electronics by default.
 */
export function studyFieldSuggestion(field: string | null | undefined): {
  id: string;
  label: string;
  def: StudyFieldDef | null;
} | null {
  const raw = (field ?? "").replace(/\s+/g, " ").trim();
  if (!raw) return null;
  const matched = matchStudyFieldText(raw);
  if (matched && matched.id !== "others") return { id: matched.id, label: matched.label, def: matched };
  return { id: "others", label: raw, def: studyFieldById("others") };
}

const FIELD_LINE =
  /(?:^|\n)\s*(?:Field\s+of\s+Study|Branch|Major|Specialisation|Specialization|Stream)\s*[:\-]\s*([^\n\r]+)/i;

/** Field printed beside the award, when the degree title itself has no specialisation. */
export function fieldOfStudyFromTexts(texts: string[]): string | null {
  for (const text of texts) {
    const match = text.match(FIELD_LINE);
    // Glued labels too: "…EngineeringField of Study: Electronics Engineering".
    const value = cleanFieldLine(match?.[1]) ?? cleanFieldLine(inlineFieldOfStudy(text) ?? undefined);
    if (value) return value;
  }
  for (const text of texts) {
    const tech = text.match(/\b([A-Za-z]{3,})\s+technology\b/i);
    if (!tech?.[1] || /^technical$/i.test(tech[1])) continue;
    const word = tech[1].toLowerCase();
    const value = cleanFieldLine(`${word.charAt(0).toUpperCase()}${word.slice(1)} Technology`);
    if (value) return value;
  }
  return null;
}

function cleanFieldLine(raw: string | undefined): string | null {
  const value = stripTrailingLabelWords(
    (raw ?? "")
      .replace(/\s+/g, " ")
      .replace(/[.,;:]+$/g, "")
      .trim(),
  );
  if (value.length < 3 || value.length > 80) return null;
  if (AWARD_WORDS.test(value) || isTrailingTitleLabel(value)) return null;
  if (/\b(?:bachelor|master|diploma|certificate|doctorate|doctor)\b/i.test(value)) return null;
  return value;
}

const AWARD_WORDS =
  /^(?:bachelor|master|masters|diploma|advanced diploma|associate degree|degree|certificate|graduate diploma|honours|honors|doctor|doctorate|science|arts|engineering|engineering technology)$/i;

/**
 * Field of study from a degree title, e.g.
 * "Bachelor of Engineering in Civil Engineering" → "Civil Engineering",
 * "Bachelor of Civil Engineering" → "Civil Engineering",
 * "B.Tech Mechanical Engineering" → "Mechanical Engineering",
 * "Bachelor of Engineering (Honours) (Mechanical)" → "Mechanical".
 * Null when nothing beyond the award name is in the title.
 * Never returns form labels (Student, Major, Name, …).
 */
export function fieldOfStudyFromTitle(title: string | null | undefined): string | null {
  let t = stripTrailingLabelWords((title ?? "").replace(/\s+/g, " ").trim());
  if (!t) return null;
  // Qualification codes and honours markers carry no field — keep other brackets.
  t = t
    .replace(/\b[A-Z]{3}\d{5}\b/g, " ")
    .replace(/\((?:hons?\.?|honours|honors|with honours)\)/gi, " ")
    .replace(/\bwith (?:first class |second class )?hono(?:u)?rs\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const pick = (raw: string | undefined): string | null => {
    let v = stripTrailingLabelWords(
      (raw ?? "")
        .replace(/^[\s,:;–—-]+|[\s,:;.–—-]+$/g, "")
        .replace(/^(?:the|a)\s+/i, "")
        .trim(),
    );
    // "Master of Engineering (Electrical)" → field "Electrical".
    v = v.replace(/^\(([^)]+)\)$/g, "$1").trim();
    v = stripTrailingLabelWords(v);
    if (v.length < 3 || AWARD_WORDS.test(v) || isTrailingTitleLabel(v)) return null;
    return v;
  };
  // Prefer the last bracketed specialisation: "(Honours) (Mechanical)" → Mechanical.
  const allParens = [...t.matchAll(/\(([^)]+)\)/g)].map((m) => m[1] ?? "");
  for (let i = allParens.length - 1; i >= 0; i--) {
    const v = pick(allParens[i]);
    if (v && !/^(?:hons?|honours|honors)$/i.test(v)) return v;
  }
  const daeField = /^(?:DAE)\s+(.+)$/i.exec(t);
  if (daeField) {
    const v = pick(daeField[1]);
    if (v) return v;
  }
  const inMatch = /\b(?:majoring in|major in|specialis(?:ation|ed) in|speciali[sz]ation in|in)\s+(.+)$/i.exec(t);
  if (inMatch) {
    const v = pick(inMatch[1]);
    if (v) return v;
  }
  const dash = /\s[–—-]\s|,\s/.exec(t);
  if (dash) {
    const v = pick(t.slice(dash.index + dash[0].length));
    if (v) return v;
  }
  const ofMatch = /\bof\s+(.+)$/i.exec(t);
  if (ofMatch) {
    const v = pick(ofMatch[1]);
    // "Bachelor of Science Computer Science" → "Computer Science".
    // Keep "Engineering Management" as a whole — do not peel to "Management".
    const broad = v ? /^(?:applied science|science|arts)\s+(.+)$/i.exec(v) : null;
    const rest = broad ? pick(broad[1]) : null;
    if (rest && !/^(?:technology|studies)$/i.test(rest)) return rest;
    const engRest = v ? /^engineering\s+(.+)$/i.exec(v) : null;
    if (engRest) {
      const specialty = pick(engRest[1]);
      // "Engineering Management" / "Engineering Physics" stay as the full phrase.
      if (specialty && !isTrailingTitleLabel(specialty)) {
        return pick(`Engineering ${specialty}`) ?? specialty;
      }
    }
    // "Associate Engineer" is the award, not the technology.
    if (v && !/^associate engineer$/i.test(v) && !/^engineering$/i.test(v)) return v;
  }
  const abbr =
    /^(?:B\.?\s?(?:E|Eng|Tech|Sc|S|A|Arch)|M\.?\s?(?:E|Eng|Tech|Sc|S|A)|BEng|MEng|BSc|MSc|BTech|MTech|BE|ME)\.?\s+(?:in\s+)?(.+)$/i.exec(t);
  if (abbr) return pick(abbr[1]);
  return null;
}

type EducationReadResult = {
  qualification?: { degreeTitle?: string | null } | null;
  fields?: Record<string, { value: string | null; sourceDocumentId?: string | null } & Record<string, unknown>>;
} & Record<string, unknown>;

/**
 * Add award level + field of study to an education read result (fresh or
 * cached) and save them on FieldSource for the level. A new read resets the
 * award level to "detect from title" (finalValue null), like every other
 * field a read fills in.
 */
export async function attachAwardDetails<T extends object>(
  caseId: string,
  degreeLevel: string,
  result: T,
  texts: string[],
): Promise<T> {
  const r = result as unknown as EducationReadResult;
  const title = r.qualification?.degreeTitle ?? r.fields?.degreeTitle?.value ?? null;
  if (!r.fields || !title) return result;
  // Clean once — same title drives award level (Honours → AQF 8) and field.
  const cleanedTitle = sanitizeDegreeTitle(title) ?? title;
  // Raw title: deriveAwardDetails cleans it, and reads an inline "Field of Study:" first.
  const details = deriveAwardDetails({ degreeLevel, title, texts });
  const shownTitle = displayDegreeTitle(cleanedTitle) ?? cleanedTitle;
  const sourceDocumentId = r.fields.degreeTitle?.sourceDocumentId ?? null;
  const documentType = (r.fields.degreeTitle as { documentType?: unknown } | undefined)?.documentType ?? null;
  // Never fall back to the full title (that mapped bare "Engineering" onto
  // Electrical & Electronics). A printed field that is not on the list → Others + that text.
  const suggested = studyFieldSuggestion(details.fieldOfStudy);
  const suggestedId = suggested?.id ?? null;
  const suggestedLabel = suggested?.label ?? null;
  console.log(
    `[field-of-study] ${degreeLevel} title=${JSON.stringify(cleanedTitle)} extracted=${JSON.stringify(details.fieldOfStudy)} → ${suggestedId ?? "none"}`,
  );
  const rows: Array<{ field: string; extractedValue: string | null; finalValue: string | null }> = [
    { field: AWARD_LEVEL_FIELD, extractedValue: details.awardLevel, finalValue: null },
    { field: FIELD_OF_STUDY_FIELD, extractedValue: suggestedLabel, finalValue: null },
    { field: FIELD_OF_STUDY_ID_FIELD, extractedValue: suggestedId, finalValue: null },
  ];
  // Persist the cleaned title (labels stripped, specialisation kept) on both steps.
  if (shownTitle && shownTitle !== title) {
    rows.unshift({ field: "degreeTitle", extractedValue: shownTitle, finalValue: null });
  }
  for (const row of rows) {
    await prisma.fieldSource.upsert({
      where: {
        caseId_field_degreeLevel: { caseId, field: row.field, degreeLevel: degreeLevel as never },
      },
      create: {
        caseId,
        field: row.field,
        degreeLevel: degreeLevel as never,
        sourceDocumentId,
        extractedValue: row.extractedValue,
        finalValue: row.finalValue,
        confidence: null,
      },
      update: {
        sourceDocumentId,
        extractedValue: row.extractedValue,
        finalValue: row.finalValue,
        confidence: null,
      },
    });
  }
  const meta = (value: string | null) => ({
    value,
    confidence: null,
    sourceDocumentId,
    documentType,
    alternatives: [],
    conflict: false,
  });
  return {
    ...result,
    qualification: r.qualification
      ? { ...r.qualification, degreeTitle: shownTitle }
      : r.qualification,
    fields: {
      ...r.fields,
      degreeTitle: {
        ...((r.fields.degreeTitle as object) ?? {}),
        ...meta(shownTitle),
      },
      [AWARD_LEVEL_FIELD]: meta(details.awardLevel),
      [FIELD_OF_STUDY_FIELD]: meta(suggestedLabel),
      [FIELD_OF_STUDY_ID_FIELD]: meta(suggestedId),
    },
    award: { level: details.awardLevel, label: details.awardLabel, aqfLevel: details.aqfLevel },
    fieldOfStudySuggestion: suggestedId
      ? { id: suggestedId, label: suggestedId === "others" ? suggestedLabel : studyFieldPlainText(suggestedId, suggestedLabel) }
      : null,
  } as T;
}
