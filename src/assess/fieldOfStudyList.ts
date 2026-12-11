/**
 * Shared field-of-study list (id + label + ANZSCO mapping).
 * Source of truth: src/lib/field-of-study.json (copied to the frontend lib/).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeFieldOfStudyLabel } from "./businessDegree.js";

export const FIELD_OF_STUDY_ID_FIELD = "fieldOfStudyId";

export type StudyFieldId = string;

export type StudyFieldDef = {
  id: StudyFieldId;
  label: string;
  /** @deprecated Prefer matchingAnzsco; kept for older readers. */
  anzscoCodes: readonly string[];
  /** ANZSCO codes that match this field (no mismatch penalty). */
  matchingAnzsco: readonly string[];
  /** Sibling occupations kept in the list with FIELD_MISMATCH_PENALTY. */
  relatedAnzsco: readonly string[];
  matchedTitle: string | null;
  aliases: readonly string[];
  /** When true, selecting this field triggers the business-degree Gate 1 path. */
  business?: boolean;
  /** Non-engineering subject (Computer Science, IT): Gate 1 flags NON_ENGINEERING_DEGREE from the label. */
  nonEngineering?: boolean;
};

export type FieldOfStudyConfig = {
  /** When true, id "others" sends the case to manual review (FIELD_NOT_LISTED). */
  othersRequiresManualReview: boolean;
  fields: readonly StudyFieldDef[];
};

type RawConfig = {
  othersRequiresManualReview?: boolean;
  fields: Array<{
    id: string;
    label: string;
    anzscoCodes?: string[];
    matchingAnzsco?: string[];
    relatedAnzsco?: string[];
    matchedTitle?: string | null;
    aliases?: string[];
    business?: boolean;
    nonEngineering?: boolean;
  }>;
};

const __dirname = dirname(fileURLToPath(import.meta.url));

function loadConfig(): FieldOfStudyConfig {
  const path = join(__dirname, "..", "lib", "field-of-study.json");
  const raw = JSON.parse(readFileSync(path, "utf8")) as RawConfig;
  return {
    othersRequiresManualReview: raw.othersRequiresManualReview !== false,
    fields: (raw.fields ?? []).map((f) => {
      const matching = f.matchingAnzsco ?? f.anzscoCodes ?? [];
      return {
        id: f.id,
        label: f.label,
        anzscoCodes: matching,
        matchingAnzsco: matching,
        relatedAnzsco: f.relatedAnzsco ?? [],
        matchedTitle: f.matchedTitle ?? null,
        aliases: f.aliases ?? [],
        ...(f.business ? { business: true } : {}),
        ...(f.nonEngineering ? { nonEngineering: true } : {}),
      };
    }),
  };
}

let cached: FieldOfStudyConfig | null = null;

/** Loaded list + Others flag. Cached for the process lifetime. */
export function fieldOfStudyConfig(): FieldOfStudyConfig {
  if (!cached) cached = loadConfig();
  return cached;
}

/** Test helper: drop the cached config after editing the JSON in-memory isn't possible. */
export function resetFieldOfStudyConfigCache(): void {
  cached = null;
}

export function studyFields(): readonly StudyFieldDef[] {
  return fieldOfStudyConfig().fields;
}

export function studyFieldById(id: string | null | undefined): StudyFieldDef | null {
  if (!id) return null;
  return studyFields().find((f) => f.id === id) ?? null;
}

export function othersRequiresManualReview(): boolean {
  return fieldOfStudyConfig().othersRequiresManualReview;
}

function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const CORE_DROP = new Set(["engineering", "engineer", "engg", "eng", "and"]);

/** norm() key without engineering words / "and", each token singular. "" when nothing is left. */
export function fieldCoreKey(normalised: string): string {
  return normalised
    .split(" ")
    .filter((t) => t && !CORE_DROP.has(t))
    .map((t) => (t.length > 4 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t))
    .join(" ");
}

/** Expand "BS CS" / "CS" / "IT" before alias matching and Others plain text. */
function expandFieldText(text: string | null | undefined): string {
  return (normalizeFieldOfStudyLabel(text) ?? (text ?? "").trim()).trim();
}

/** Longest-alias-first so "electrical and electronics" wins over "electrical". */
function aliasEntries(): Array<{ field: StudyFieldDef; alias: string; key: string }> {
  const out: Array<{ field: StudyFieldDef; alias: string; key: string }> = [];
  for (const field of studyFields()) {
    if (field.id === "others") continue;
    out.push({ field, alias: field.label, key: norm(field.label) });
    for (const alias of field.aliases) {
      out.push({ field, alias, key: norm(alias) });
    }
  }
  out.sort((a, b) => b.key.length - a.key.length || a.field.id.localeCompare(b.field.id));
  return out;
}

/** Single-token aliases that must not match inside a longer unrelated phrase. */
const EXACT_OR_FIELD_ONLY = new Set([
  "management",
  "finance",
  "economics",
  "marketing",
  "accounting",
  "commerce",
  "business",
  "water",
  "naval",
  "marine",
  "industrial",
  "production",
  "manufacturing",
]);

const AWARD_NOISE_TOKEN =
  /^(?:bachelor|master|of|in|and|the|with|honours|honors|hons|degree|engg?|science|technology|tech|studies|b|be|beng|btech|m|meng|mtech|sc|a)$/i;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Map free text to a list entry. Exact / clear alias hits only — never map a
 * bare "Engineering" (or similar) onto Electrical & Electronics via reverse
 * containment. Abbreviations are expanded first.
 */
export function matchStudyFieldText(text: string | null | undefined): StudyFieldDef | null {
  const raw = expandFieldText(text);
  if (!raw) return null;
  const key = norm(raw);
  if (!key) return null;

  for (const entry of aliasEntries()) {
    if (!entry.key) continue;
    if (key === entry.key) return entry.field;
  }

  // "Electronic Engineering" / "Mechatronics Engg." / "Electrical & Electronic"
  // compared without engineering words, "and", punctuation or plural -s.
  const core = fieldCoreKey(key);
  if (core) {
    const droppedEngineering = /\b(?:engineering|engineer|engg|eng)\b/.test(key);
    for (const entry of aliasEntries()) {
      // "Engineering Management" is not Business; "CS and Engineering" is not plain CS.
      if (droppedEngineering && (entry.field.business || entry.field.nonEngineering)) continue;
      if (fieldCoreKey(entry.key) === core) return entry.field;
    }
  }

  for (const entry of aliasEntries()) {
    if (!entry.key || entry.key.length < 3) continue;
    const multi = entry.key.includes(" ");
    if (multi) {
      if (key.includes(entry.key)) return entry.field;
      continue;
    }
    // Short codes (ee, me, eee) — whole token only.
    if (entry.key.length <= 3) {
      const re = new RegExp(`(?:^|\\s)${escapeRe(entry.key)}(?:\\s|$)`);
      if (re.test(key)) return entry.field;
      continue;
    }
    // Single-word alias as a whole token; reject weak aliases inside compounds
    // ("Engineering Management" must not become Business via "management").
    const re = new RegExp(`(?:^|\\s)${escapeRe(entry.key)}(?:\\s|$)`);
    if (!re.test(key)) continue;
    if (EXACT_OR_FIELD_ONLY.has(entry.key) && key !== entry.key) {
      const rest = key
        .replace(new RegExp(`(?:^|\\s)${escapeRe(entry.key)}(?=\\s|$)`, "g"), " ")
        .replace(/\s+/g, " ")
        .trim();
      const tokens = rest.split(" ").filter(Boolean);
      if (!(tokens.length && tokens.every((t) => AWARD_NOISE_TOKEN.test(t)))) continue;
      // Still reject when "engineering" remains beside a business-family word.
      if (tokens.includes("engineering") || tokens.includes("eng")) continue;
    }
    // Do not reverse-match: alias.contains(key) mapped "engineering" → EEE.
    if (key.includes(entry.key)) return entry.field;
  }
  return null;
}

/**
 * Resolve a stored id, or migrate free text to the closest list entry.
 * Unclear free text → Others (caller keeps the original label text).
 */
export function resolveStudyField(input: {
  fieldOfStudyId?: string | null;
  fieldOfStudy?: string | null;
}): { id: StudyFieldId | null; def: StudyFieldDef | null; migrated: boolean } {
  const idRaw = input.fieldOfStudyId?.trim() || null;
  if (idRaw) {
    const def = studyFieldById(idRaw);
    return { id: def?.id ?? idRaw, def, migrated: false };
  }
  const text = input.fieldOfStudy?.trim() || null;
  if (!text) return { id: null, def: null, migrated: false };
  const matched = matchStudyFieldText(text);
  if (matched) return { id: matched.id, def: matched, migrated: true };
  const others = studyFieldById("others");
  return { id: "others", def: others, migrated: true };
}

/** Plain-text value to store alongside the id (label, or typed Others text). */
export function studyFieldPlainText(
  id: string | null | undefined,
  othersText?: string | null,
): string | null {
  if (!id) return null;
  if (id === "others") {
    const t = expandFieldText(othersText);
    return t || studyFieldById("others")?.label || "Others";
  }
  return studyFieldById(id)?.label ?? (expandFieldText(othersText) || null);
}

export type FieldNotListedFlag = {
  status: "MANUAL_REVIEW";
  reasonCode: "FIELD_NOT_LISTED";
  reason: string;
  reasonMessage: string;
  fieldOfStudy: string | null;
};

export function fieldNotListedFlag(fieldOfStudy: string | null): FieldNotListedFlag {
  const shown = fieldOfStudy?.trim() ? `'${fieldOfStudy.trim()}'` : "This field of study";
  return {
    status: "MANUAL_REVIEW",
    reasonCode: "FIELD_NOT_LISTED",
    reason: `field of study is not on the standard list (${fieldOfStudy?.trim() || "Others"}).`,
    reasonMessage: `${shown} is not on the standard field-of-study list, so this tool can't verify it against an ANZSCO occupation automatically. Please assess manually.`,
    fieldOfStudy: fieldOfStudy?.trim() || null,
  };
}
