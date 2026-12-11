/**
 * Non-engineering degree flag (Business, Computer Science, Physics, …): a
 * Bachelor / Master / Doctorate whose title or field of study is not an
 * engineering subject. With no engineering qualification on file the case
 * goes to manual review; next to an engineering qualification it is not used
 * for assessment. Engineering-named exceptions (Computer Engineering,
 * Software Engineering, Engineering Physics, Chemical Engineering) stay on
 * the engineering path.
 */

export type BusinessDegreeFlag = {
  title: string | null;
  field: string | null;
  /** The non-engineering subject / keyword that matched. */
  keyword: string;
  reason: string;
  /** Structured routing for the UI and Clients list. */
  status: "MANUAL_REVIEW";
  reasonCode: "NON_ENGINEERING_DEGREE";
  /** Shown as "Non-engineering degree (Computer Science)" etc. */
  reasonCategory: string;
  reasonMessage: string;
  /** Exact title or field-of-study text that triggered the keyword. */
  matchedOn: string;
};

/** Business-family keywords → reasonCategory "Business". Most specific first. */
export const BUSINESS_KEYWORDS: ReadonlyArray<{ keyword: string; re: RegExp }> = [
  { keyword: "Business Administration", re: /\bbusiness\s+administration\b/i },
  { keyword: "Public Administration", re: /\bpublic\s+administration\b/i },
  { keyword: "MBA", re: /\bm\.?\s?b\.?\s?a\b\.?/i },
  { keyword: "BBA", re: /\bb\.?\s?b\.?\s?a\b\.?/i },
  { keyword: "B.Com", re: /\bb\.?\s?com\b\.?/i },
  { keyword: "Commerce", re: /\bcommerce\b/i },
  { keyword: "Business", re: /\bbusiness\b/i },
  { keyword: "Accounting", re: /\baccount(?:ing|ancy)\b/i },
  { keyword: "Finance", re: /\bfinanc(?:e|ial)\b/i },
  { keyword: "Economics", re: /\beconomics?\b/i },
  { keyword: "Marketing", re: /\bmarketing\b/i },
  { keyword: "Management", re: /\bmanagement\b/i },
];

/** Other non-engineering subjects (category = keyword). Most specific first. */
export const NON_ENGINEERING_SUBJECT_KEYWORDS: ReadonlyArray<{ keyword: string; re: RegExp }> = [
  { keyword: "Computer Science", re: /\bcomputer\s+science\b/i },
  { keyword: "Information Technology", re: /\binformation\s+technology\b/i },
  { keyword: "Software", re: /\bsoftware\b/i },
  { keyword: "Mathematics", re: /\bmathematics\b|\bmaths?\b/i },
  { keyword: "Statistics", re: /\bstatistics\b/i },
  { keyword: "Chemistry", re: /\bchemistry\b/i },
  { keyword: "Physics", re: /\bphysics\b/i },
];

const ALL_NON_ENGINEERING_KEYWORDS: ReadonlyArray<{ keyword: string; re: RegExp }> = [
  ...NON_ENGINEERING_SUBJECT_KEYWORDS,
  ...BUSINESS_KEYWORDS,
];

const BUSINESS_KEYWORD_SET = new Set(BUSINESS_KEYWORDS.map((k) => k.keyword));

export const ENGINEERING_WORD =
  /(?<![\w-])(?:engineering|engineer|engg|b\.?\s?e\b\.?|b\.?\s?eng\b|m\.?\s?eng\b|b\.?\s?tech\b|m\.?\s?tech\b|b\.?\s?sc\.?\s?(?:\(\s*)?engg?\b)/i;

/**
 * Expand common field / title abbreviations before matching.
 * "BS CS", "BSCS", "CS" → Computer Science; "IT" → Information Technology.
 */
export function expandFieldAbbreviations(text: string | null | undefined): string {
  let t = (text ?? "").replace(/\s+/g, " ").trim();
  if (!t) return "";

  // Whole-string short forms (field alone).
  if (/^(?:b\.?\s*s\.?\s*c\.?\s*s|bs\s*cs|bscs|cs)$/i.test(t)) return "Computer Science";
  if (/^(?:i\.?\s*t\.?)$/i.test(t)) return "Information Technology";

  // Compact / spaced BS-CS / BSCS embedded in longer text.
  t = t.replace(/\bb\.?\s*s\.?\s*c\.?\s*s\b/gi, "Computer Science");
  t = t.replace(/\bbs\s*[-./]?\s*cs\b/gi, "Computer Science");
  t = t.replace(/\bbscs\b/gi, "Computer Science");

  // "BSc CS", "B.S. CS", "Bachelor of Science CS", "… in CS", "… of CS".
  t = t.replace(
    /\b((?:bachelor(?:\s+of\s+science)?|b\.?\s*sc\.?|b\.?\s*s\.?)(?:\s+in)?|of|in)\s+cs\b/gi,
    "$1 Computer Science",
  );
  // Remaining standalone CS token (field fragments).
  t = t.replace(/(^|[\s(/])cs(?=[\s)/.,]|$)/gi, "$1Computer Science");

  // IT after degree / of / in, or whole token.
  t = t.replace(
    /\b((?:bachelor(?:\s+of\s+science)?|b\.?\s*sc\.?|b\.?\s*s\.?)(?:\s+in)?|of|in)\s+i\.?t\.?\b/gi,
    "$1 Information Technology",
  );
  t = t.replace(/\binformation\s+tech\b/gi, "Information Technology");
  t = t.replace(/(^|[\s(/])i\.?t\.?(?=[\s)/.,]|$)/gi, "$1Information Technology");

  return t.replace(/\s+/g, " ").trim();
}

/** Prefer the expanded label when the raw field was an abbreviation. */
export function normalizeFieldOfStudyLabel(field: string | null | undefined): string | null {
  const raw = (field ?? "").trim();
  if (!raw) return null;
  const expanded = expandFieldAbbreviations(raw);
  return expanded || raw;
}

function reasonCategoryFor(keyword: string): string {
  return BUSINESS_KEYWORD_SET.has(keyword) ? "Business" : keyword;
}

/** True when the field of study is a non-engineering subject (shared list + free text). */
export function isBusinessNonEngineeringField(
  field: string | null | undefined,
  fieldOfStudyId?: string | null,
): boolean {
  if (fieldOfStudyId === "business") return true;
  const f = (field ?? "").trim();
  if (!f) return false;
  if (/\bnon[\s-]*engineering\b/i.test(f)) return true;
  return businessKeyword(null, f) != null;
}

/**
 * The non-engineering keyword in title / field / raw field text, or null.
 * Abbreviations are expanded first; engineering-named exceptions win.
 */
export function businessKeyword(
  title: string | null | undefined,
  field?: string | null,
  rawField?: string | null,
): string | null {
  const parts = [title, field, rawField]
    .map((v) => (v ?? "").trim())
    .filter(Boolean);
  if (!parts.length) return null;
  const joined = parts.join(" ");
  const text = expandFieldAbbreviations(joined);
  if (!text) return null;
  // "non-engineering" must not veto a Business field (lookbehind + strip).
  const forEng = text.replace(/non[\s-]*engineering/gi, " ");
  // Computer / Software / Engineering Physics / Chemical Engineering, etc.
  if (ENGINEERING_WORD.test(forEng)) return null;
  return ALL_NON_ENGINEERING_KEYWORDS.find((k) => k.re.test(text))?.keyword ?? null;
}

/** Prefer the field of study when that is what matched; else the title. */
export function businessMatchedOn(
  title: string | null | undefined,
  field: string | null | undefined,
  keyword: string,
  rawField?: string | null,
): string {
  const entry = ALL_NON_ENGINEERING_KEYWORDS.find((k) => k.keyword === keyword);
  const fieldText = normalizeFieldOfStudyLabel(field) || "";
  const rawText = normalizeFieldOfStudyLabel(rawField) || "";
  const titleText = expandFieldAbbreviations(title?.trim() || "") || title?.trim() || "";
  if (entry && fieldText && entry.re.test(expandFieldAbbreviations(fieldText))) return fieldText;
  if (entry && rawText && entry.re.test(expandFieldAbbreviations(rawText))) return rawText;
  if (entry && titleText && entry.re.test(titleText)) return title?.trim() || titleText;
  return fieldText || rawText || titleText || keyword;
}

export function businessDegreeReasonMessage(matchedOn: string): string {
  // No outer quotes — matchedOn may already include Field of study "…".
  const shown = matchedOn.trim() || "This qualification";
  return `${shown} is not an engineering qualification, so this tool can't verify it against an ANZSCO occupation. Please assess manually.`;
}

export function businessDegreeReason(title: string | null, keyword: string): string {
  const name = title?.trim() ? `"${title.trim()}"` : "The degree";
  const category = reasonCategoryFor(keyword);
  return `${name} is a non-engineering degree (${category}, matched "${keyword}"), so it goes to manual review, not automatic scoring.`;
}

/** The flag Gate 1 saved on an assessment result (undefined when the result predates it). */
export function businessDegreeOfResult(resultJson: unknown): BusinessDegreeFlag | null | undefined {
  const gate = (resultJson as { gate1?: { businessDegree?: BusinessDegreeFlag | null } } | null)?.gate1;
  if (!gate || !("businessDegree" in gate)) return undefined;
  return gate.businessDegree ?? null;
}

const DEGREE_LEVEL_ORDER = ["phd", "master", "bachelor"] as const;

/**
 * Case-level manual-review flag for the Clients list and Approval: Gate 1's
 * flag once the case is assessed, else the same rule on the qualification
 * titles (degrees only). None when another qualification has an engineering
 * word, or the engineering-titled tick is set and a non-business degree is on
 * file (the tick belongs to that degree, never to the business degree).
 */
export function caseBusinessDegree(input: {
  resultJson?: unknown;
  qualifications: ReadonlyArray<{ degreeLevel: string; degreeTitle: string | null }>;
  fieldsOfStudy?: ReadonlyMap<string, string | null>;
  engineeringTitledDegree?: boolean | null;
}): BusinessDegreeFlag | null {
  const saved = businessDegreeOfResult(input.resultJson);
  if (saved !== undefined) return saved;
  const fieldOf = (level: string) => input.fieldsOfStudy?.get(level) ?? null;
  const engineeringOnFile = input.qualifications.some((q) =>
    ENGINEERING_WORD.test(
      expandFieldAbbreviations(`${q.degreeTitle ?? ""} ${fieldOf(q.degreeLevel) ?? ""}`),
    ),
  );
  if (engineeringOnFile) return null;
  const tickedOtherDegree =
    input.engineeringTitledDegree === true &&
    input.qualifications.some(
      (q) =>
        (DEGREE_LEVEL_ORDER as readonly string[]).includes(q.degreeLevel) &&
        !businessKeyword(q.degreeTitle, fieldOf(q.degreeLevel)),
    );
  if (tickedOtherDegree) return null;
  for (const level of DEGREE_LEVEL_ORDER) {
    const q = input.qualifications.find((x) => x.degreeLevel === level);
    const flag = q ? businessDegreeFlag(q.degreeTitle, fieldOf(level)) : null;
    if (flag) return flag;
  }
  return null;
}

export function businessDegreeFlag(
  title: string | null | undefined,
  field?: string | null,
  rawField?: string | null,
): BusinessDegreeFlag | null {
  const keyword = businessKeyword(title, field, rawField);
  if (!keyword) return null;
  const cleanTitle = title?.trim() || null;
  const cleanField = normalizeFieldOfStudyLabel(field);
  const matchedOn = businessMatchedOn(cleanTitle, field, keyword, rawField);
  const category = reasonCategoryFor(keyword);
  return {
    title: cleanTitle,
    field: cleanField,
    keyword,
    reason: businessDegreeReason(cleanTitle, keyword),
    status: "MANUAL_REVIEW",
    reasonCode: "NON_ENGINEERING_DEGREE",
    reasonCategory: category,
    reasonMessage: businessDegreeReasonMessage(matchedOn),
    matchedOn,
  };
}
