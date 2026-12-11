/**
 * Post-extract cleanup for Gemini/heuristic education (and similar) string fields.
 * Strips OCR/JSON junk without inventing missing words.
 */

/** Remove braces and collapse whitespace. */
function stripJunkChars(value: string): string {
  return value
    .replace(/[{}⟦⟧‹›«»]/g, "")
    .replace(/[\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Drop an unfinished trailing parenthetical, e.g.
 * "Bachelor of Science in Electrical (Pow" → "Bachelor of Science in Electrical"
 * Balanced parens like "(Hons.)" or "(Power)" are kept.
 */
function stripUnbalancedParens(value: string): string {
  let s = value;
  const open = (s.match(/\(/g) ?? []).length;
  const close = (s.match(/\)/g) ?? []).length;
  if (open > close) {
    const idx = s.lastIndexOf("(");
    if (idx >= 0) {
      s = s.slice(0, idx).trim();
    }
  }
  // Dangling closers with no open
  if ((s.match(/\)/g) ?? []).length > (s.match(/\(/g) ?? []).length) {
    s = s.replace(/\)+$/g, "").trim();
  }
  return s;
}

/** Drop trailing cut-off fragments like "Pow" / "Eng" after cleanup left a short stub. */
function stripTrailingCutoffStub(value: string): string {
  // "… Electrical Pow" (no paren) when last token is suspiciously short & capitalized
  return value
    .replace(/\s+[A-Z][a-z]{0,2}$/g, "")
    .replace(/[,\s;:\-–—|/]+$/g, "")
    .trim();
}

/**
 * Drop exam session, sitting, and candidate-name text that PBTE result cards
 * print on the same line as the award.
 * "DIPLOMA OF ASSOCIATE ENGINEER, FIRST ANNUAL EXAMINATION, 2015 Name of the Candidate"
 * → "DIPLOMA OF ASSOCIATE ENGINEER".
 */
export function stripExamBoilerplate(value: string): string {
  return value
    .replace(
      /,?\s*(?:\b(?:first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th)\s+)?annual\s+examination\b[\s\S]*$/i,
      "",
    )
    .replace(/,?\s*name\s+of\s+the\s+candidate\b[\s\S]*$/i, "")
    .replace(/,?\s*\bsession\b\s*[:\-]?\s*(?:19|20)\d{2}\b[\s\S]*$/i, "")
    // JNTU marks memo: "… ENGINEERING MM NO.C0864686 Serial No. 21277"
    .replace(/\bmm\s*no\.?\s*[A-Z0-9\-]+\b/gi, " ")
    .replace(/\bserial\s*no\.?\s*[A-Z0-9\-]+\b/gi, " ")
    .replace(/[,\s]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Trailing form-header label words (with or without a preceding space).
 * Strip repeatedly until stable. Never keep these as part of the award or field.
 */
export const TRAILING_TITLE_LABEL_RE =
  /(?:^|[\s,;:|/–—-]+)(?:field\s+of\s+study|specialis(?:ation|ation)|programme|program|student|major|name|index|id|reg(?:istration)?(?:\s*no\.?)?|roll(?:\s*no\.?)?|date|field)\s*$/i;

/** True when a candidate field-of-study value is only a form label. */
export function isTrailingTitleLabel(value: string | null | undefined): boolean {
  const s = (value ?? "").replace(/\s+/g, " ").trim();
  if (!s) return true;
  return /^(?:field\s+of\s+study|specialis(?:ation|ation)|programme|program|student|major|name|index|id|reg(?:istration)?(?:\s*no\.?)?|roll(?:\s*no\.?)?|date|field)$/i.test(
    s,
  );
}

/** Strip trailing label words case-insensitively until the string stops changing. */
export function stripTrailingLabelWords(value: string): string {
  let s = value.replace(/\s+/g, " ").trim();
  for (let i = 0; i < 12; i++) {
    const next = s.replace(TRAILING_TITLE_LABEL_RE, "").replace(/\s+/g, " ").trim();
    if (next === s) break;
    s = next;
  }
  return s.replace(/[,\s;:\-–—|/]+$/g, "").trim();
}

/**
 * Document-type names printed as a heading, never part of the award and never
 * used to decide Certificate vs Diploma. Strip wherever they appear.
 */
const DOCUMENT_LABEL_RE =
  /\b(?:detailed\s+marks\s+certificate|marks?\s+sheets?|transcript\s+of\s+records|statement\s+of\s+marks|academic\s+records?|grade\s+sheets?)\b/gi;

/** Form labels followed by a colon; longer labels first so "Student Name:" wins over "Name:". */
const INLINE_LABEL_RE =
  /(?:Student\s*Name|Name|Field\s*of\s*Study|Major|Programme|Program|Registration\s*No\.?|Reg\.?\s*No\.?|Roll\s*No\.?|ID|Date|Index|Institution)\s*:/gi;

/**
 * Where a glued inline label starts ("EngineeringName: …", "… Field of Study: …"),
 * or -1. No space is needed before the label, but a label glued to a preceding
 * letter must start with a capital ("EngineeringName:"), so words that merely
 * end in a label ("Fluid:", "Candidate:") are not cut.
 */
export function inlineLabelIndex(value: string): number {
  for (const m of value.matchAll(INLINE_LABEL_RE)) {
    const at = m.index ?? 0;
    const glued = at > 0 && /[A-Za-z]/.test(value[at - 1]!);
    if (glued && !/[A-Z]/.test(m[0][0]!)) continue;
    return at;
  }
  return -1;
}

/** Cut the title at the first inline "Label:" (Name:, Field of Study:, Reg No:, …). */
export function cutAtInlineLabel(value: string): string {
  let s = value.trim();
  // A leading label ("Programme: Bachelor of …") is dropped, not cut to nothing.
  for (let lead = /^[\s,;|]*/.exec(s)![0].length; inlineLabelIndex(s) === lead && lead < s.length; ) {
    const m = new RegExp(INLINE_LABEL_RE.source, "iy");
    m.lastIndex = lead;
    const hit = m.exec(s);
    if (!hit) break;
    s = s.slice(lead + hit[0].length).trim();
    lead = 0;
  }
  const at = inlineLabelIndex(s);
  return at < 0 ? s : s.slice(0, at).trim();
}

/** "…Field of Study: Electronics Engineering" → "Electronics Engineering" (up to the next label). */
export function inlineFieldOfStudy(value: string | null | undefined): string | null {
  const s = String(value ?? "");
  const m = /Field\s*of\s*Study\s*:\s*/i.exec(s);
  if (!m) return null;
  const rest = s.slice(m.index + m[0].length).split(/\r?\n/)[0] ?? "";
  const next = inlineLabelIndex(rest);
  const field = (next < 0 ? rest : rest.slice(0, next))
    .replace(/\s+/g, " ")
    .replace(/[,\s;:\-–—|/.]+$/g, "")
    .trim();
  return field.length >= 2 ? field : null;
}

export function stripDocumentLabels(value: string): string {
  return value
    .replace(DOCUMENT_LABEL_RE, " ")
    .replace(/\s+/g, " ")
    .replace(/[,\s;:\-–—|/]+$/g, "")
    .replace(/^[,\s;:\-–—|/]+/g, "")
    .trim();
}

/**
 * Expand ME / MEng / MSc / MBA into a stable award title. A trailing field is
 * kept in parentheses so field-of-study parsing still sees it:
 * "ME Electrical" → "Master of Engineering (Electrical)".
 */
export function expandMasterAwardTitle(value: string): string {
  const s = value.replace(/\s+/g, " ").trim();
  if (!s) return s;

  const fieldOf = (raw: string | undefined): string | null => {
    let v = (raw ?? "").replace(/^[\s,:;–—-]+|[\s,:;.–—-]+$/g, "").trim();
    v = v.replace(/^\(([^)]+)\)$/g, "$1").trim();
    return v.length >= 2 ? v : null;
  };
  const withField = (award: string, field: string | null): string =>
    field ? `${award} (${field})` : award;

  // Already a full master title with a parenthetical field — normalize the award words.
  const fullParen =
    /^(Master\s+of\s+(?:Engineering|Science|Technology|Arts|Business\s+Administration))\s*\(([^)]+)\)\s*$/i.exec(
      s,
    );
  if (fullParen?.[1]) {
    const kind = fullParen[1].toLowerCase();
    const award = kind.includes("business")
      ? "Master of Business Administration"
      : kind.includes("engineering")
        ? "Master of Engineering"
        : kind.includes("science")
          ? "Master of Science"
          : kind.includes("technology")
            ? "Master of Technology"
            : "Master of Arts";
    return withField(award, fieldOf(fullParen[2]));
  }

  // ME / M.E. / MEng / M.Eng [in] Electrical
  const me = /^(?:M\.?\s*E\.?|M\.?\s*Eng\.?|MEng)\.?\s+(?:in\s+)?(.+)$/i.exec(s);
  if (me) return withField("Master of Engineering", fieldOf(me[1]));

  // MSc / M.Sc [in] …  (avoid bare "MS" matching "Master …" words)
  const msc = /^(?:M\.?\s*Sc\.?|MSc)\.?\s+(?:in\s+)?(.+)$/i.exec(s);
  if (msc) return withField("Master of Science", fieldOf(msc[1]));

  const mtech = /^(?:M\.?\s*Tech\.?|MTech)\.?\s+(?:in\s+)?(.+)$/i.exec(s);
  if (mtech) return withField("Master of Technology", fieldOf(mtech[1]));

  const mba = /^(?:MBA|M\.?\s*B\.?\s*A\.?)\.?\s+(?:in\s+)?(.+)$/i.exec(s);
  if (mba) return withField("Master of Business Administration", fieldOf(mba[1]));

  // Bare abbreviations (must not come back empty)
  if (/^(?:M\.?\s*E\.?|M\.?\s*Eng\.?|MEng)\.?$/i.test(s)) return "Master of Engineering";
  if (/^(?:M\.?\s*Sc\.?|MSc)\.?$/i.test(s)) return "Master of Science";
  if (/^(?:M\.?\s*Tech\.?|MTech)\.?$/i.test(s)) return "Master of Technology";
  if (/^(?:MBA|M\.?\s*B\.?\s*A\.?)\.?$/i.test(s)) return "Master of Business Administration";

  return s;
}

/**
 * Award title without a trailing parenthetical field — for Upload & details
 * ("Master of Engineering (Electrical)" → "Master of Engineering").
 */
export function awardTitleWithoutField(value: string | null | undefined): string | null {
  if (value == null) return null;
  const s = String(value).replace(/\s+/g, " ").trim();
  if (!s) return null;
  const stripped = s.replace(/\s*\(([^)]+)\)\s*$/g, "").trim();
  return stripped.length >= 3 ? stripped : s;
}

/**
 * True when the title is only an award level with no discipline
 * ("Bachelor's", "Master Degree", "Diploma").
 */
export function isBareAwardLevelTitle(value: string): boolean {
  const s = value.trim().replace(/\.+$/, "");
  return /^(?:bachelor'?s?|master'?s?|doctorate|doctoral|phd|ph\.?d\.?|honours?|graduate\s+diploma|advanced\s+diploma|associate(?:\s+degree)?|diploma|certificate)(?:\s+degree)?$/i.test(
    s,
  );
}

/**
 * Sanitize a degree title (or similar education string) from model/OCR output.
 */
export function sanitizeDegreeTitle(
  value: string | null | undefined,
): string | null {
  if (value == null) return null;
  let s = stripExamBoilerplate(stripJunkChars(String(value)));
  if (!s) return null;

  // Glued form labels: "…Electronics EngineeringName: Test Applicant…" → "…Electronics Engineering".
  s = cutAtInlineLabel(s);
  if (!s) return null;

  // Australian VET national / training package code prefix (e.g. ICT60220, BSB50420)
  s = s.replace(/^[A-Z]{2,4}\d{5}\s+/i, "").trim();

  // Document headings before award-level guesses (Detailed Marks Certificate ≠ Certificate).
  s = stripDocumentLabels(s);
  if (!s) return null;

  s = stripUnbalancedParens(s);
  s = stripTrailingCutoffStub(s);
  s = stripTrailingLabelWords(s);

  // Common OCR/model leftovers
  s = s
    .replace(/\s+on\s+(?:[A-Za-z]+\s+)?\d{1,2}\b[\s\S]*$/i, "")
    .replace(/\s+DEGREE\s+EXAMINATIONS[\s\S]*$/i, "")
    .replace(/\s+OFFICIAL\s+TRANSCRIPT[\s\S]*$/i, "")
    .trim();

  // Labels may reappear after other cleanup — strip again until stable.
  s = stripTrailingLabelWords(s);

  if (s.length < 3) return null;

  s = expandMasterAwardTitle(s);
  s = stripTrailingLabelWords(s);

  // Bare level with no discipline → treat as unread so the UI asks for a title.
  // Expanded masters ("Master of Engineering", MBA → full name) stay.
  if (isBareAwardLevelTitle(s) && !/^Master of /i.test(s)) return null;
  return s;
}

/** Lighter cleanup for institution / country / job strings. */
export function sanitizeExtractedLabel(
  value: string | null | undefined,
): string | null {
  if (value == null) return null;
  let s = stripJunkChars(String(value));
  if (!s) return null;
  s = stripUnbalancedParens(s);
  s = s.replace(/[,\s;:\-–—|/]+$/g, "").trim();
  if (s.length < 2) return null;
  return s;
}

export function sanitizeEducationExtract<
  T extends {
    degreeTitle?: string | null;
    institution?: string | null;
    country?: string | null;
  },
>(extract: T): T {
  return {
    ...extract,
    degreeTitle: sanitizeDegreeTitle(extract.degreeTitle ?? null),
    institution: sanitizeExtractedLabel(extract.institution ?? null),
    country: sanitizeExtractedLabel(extract.country ?? null),
  };
}
