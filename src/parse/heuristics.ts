/**
 * Regex/heuristic fallbacks when Gemini is slow or unavailable.
 * Best-effort only — never invent values beyond pattern matches.
 */
import type {
  CvEducationEntry,
  CvEducationExtract,
  DegreeLevelLabel,
  DocumentTypeLabel,
  EducationExtract,
  EducationMultiExtract,
  ExperienceExtract,
  PerSourceEducation,
} from "./schemas.js";
import { finalExamYear } from "../assess/qualificationYear.js";
import { parseResultCard, resultCardTitle } from "../assess/resultCard.js";
import { sanitizeDegreeTitle } from "./sanitizeExtracted.js";

const COUNTRY_NAMES =
  "Australia|Canada|China|France|Germany|India|Ireland|Japan|Nepal|New Zealand|Philippines|Singapore|South Korea|United Kingdom|United States|United Arab Emirates|USA|UAE|Pakistan|Bangladesh|Sri Lanka|Malaysia|Indonesia|Thailand|Vietnam|Brazil|Mexico|Spain|Italy|Netherlands|Sweden|Norway|Denmark|Finland|Switzerland|Austria|Belgium|Portugal|Poland|Turkey|Egypt|South Africa|Nigeria|Kenya|Ghana|Qatar|Saudi Arabia|Zimbabwe|Zambia|Botswana|Uganda|Tanzania|Malawi|Namibia";

/** Short codes last; filtered when adjacent to ECTS noise. */
const COUNTRY_RE = new RegExp(
  `\\b(${COUNTRY_NAMES}|UK)\\b`,
  "i",
);

const JUNK_DEGREE =
  /\b(?:maximum\s+marks|be\s+availed|be\s+adaptable|be\s+an\s+asset|postive|preparatory|and\s+to\s+be|organization\s+of|mutual\s+growth)\b/i;

const JUNK_INSTITUTION =
  /\b(?:name\s+of\s+the\s+college|seal\s+of\s+the\s+university|preparatory\s+school|high\s+school|state\s+government\s+university|secondary\s+education|board\s+of\s+kenya|given\s+under|livestock\s+research|research\s+institute)\b/i;

const MONTH =
  "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";

/** Include common OCR mojibake for en-dash. */
const DASH = "[-–—~]|\\u2013|\\u2014|â€\"|�\\?T|�\"";

function emptyEducation(): EducationExtract {
  return {
    degreeTitle: null,
    institution: null,
    country: null,
    start: null,
    end: null,
    statedDuration: null,
    multipleBachelors: false,
  };
}

function clean(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = s
    .replace(/[\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s|,:;\-–—]+|[\s|,:;\-–—]+$/g, "")
    .trim();
  return t || null;
}

function normalizeCountry(raw: string | null): string | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase();
  const map: Record<string, string> = {
    usa: "United States",
    uk: "United Kingdom",
    uae: "United Arab Emirates",
    india: "India",
    pakistan: "Pakistan",
    australia: "Australia",
    kenya: "Kenya",
    turkey: "Turkey",
    egypt: "Egypt",
  };
  if (map[key]) return map[key];
  return raw
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

/** Prefer Education / academic blocks on CVs; full text otherwise. */
function educationSearchText(text: string): string {
  const normalized = text
    .replace(/â€"|â€“|â€”|�\?"|�\?T|�"|�–|�—/g, "–")
    .replace(/\uFFFD+/g, "–");
  const edu = normalized.match(
    /(?:^|\n)\s*(?:education|academic\s+information|academic\s+background)\b[:\s]*([\s\S]{20,3500}?)(?=\n\s*(?:experience|work\s+history|employment|relevant\s+experience|professional\s+experience|skills|technical|projects|certifications|other\s+employment|affiliations|languages|references|research\s+publications)\b|$)/i,
  );
  if (edu?.[1] && edu[1].trim().length > 30) {
    return edu[1];
  }
  return normalized.slice(0, Math.min(normalized.length, 2500));
}

function trimDegree(cand: string): string {
  let s = cand
    .replace(/â€"|â€“|â€”|�\?"|�\?T|�"|�–|�—/g, "–")
    .replace(/\s+/g, " ")
    .trim();
  s = s
    .replace(/^degree of /i, "")
    .replace(/^DEGREE PROGRAMME?\s*[:\-_]?\s*/i, "")
    .replace(/\s+DEGREE EXAMINATIONS[\s\S]*$/i, "")
    .replace(/\s+OFFICIAL TRANSCRIPT[\s\S]*$/i, "")
    .replace(/\s+Second Class[\s\S]*$/i, "")
    .replace(/\s+First Class[\s\S]*$/i, "")
    .replace(/\s+with all the rights[\s\S]*$/i, "")
    .replace(/\s+tn recoguition[\s\S]*$/i, "")
    .replace(/\s+in recogni[st]ion[\s\S]*$/i, "")
    .replace(/\s+on (?:[A-Za-z]+ )?\d{1,2}\b[\s\S]*$/i, "")
    .replace(/\s+from [\s\S]*$/i, "")
    .replace(/\s+and postive[\s\S]*$/i, "")
    .replace(/\s+Cankaya University[\s\S]*$/i, "")
    .replace(/\s+GCUF\b[\s\S]*$/i, "")
    .replace(/\s+DAE\b[\s\S]*$/i, "")
    .replace(/\s+Dean Honors[\s\S]*$/i, "")
    .replace(/\s+CGPA\b[\s\S]*$/i, "")
    .replace(/\s+eww\b[\s\S]*$/i, "")
    .replace(/\s+To verify\b[\s\S]*$/i, "")
    .replace(/[.\s]+$/, "")
    .trim();
  // Hard cap: stop at obvious non-degree tokens
  s = s.replace(
    /\s+(?:University|Institute|College|Campus|CGPA|GPA|First|Second|Honours|Honors|Examinations|A\.P\.J\.|APJ)(?:\s|[\s\S])*$/i,
    "",
  );
  return sanitizeDegreeTitle(s) ?? s.trim();
}

function isLikelyBachelorDegree(s: string): boolean {
  if (!s || s.length < 4 || s.length > 120) return false;
  if (JUNK_DEGREE.test(s)) return false;
  if (
    /\b(?:advanced\s+diploma|diploma\b|master|m\.?\s*sc|mba|phd|doctorate)\b/i.test(
      s,
    ) &&
    !/\bbachelor|b\.?\s*(?:sc|tech|eng|e)\b|bsc|btech|beng|\bbs\b/i.test(s)
  ) {
    return false;
  }
  return true;
}

/** Subject/field after B.Sc / Bachelor — space, en-dash, or in/of. */
const FIELD_TAIL =
  "(?:\\s*(?:\\([^)]{0,40}\\))?(?:\\s*[–—\\-]\\s*|\\s+(?:in|of)\\s+|\\s+)[A-Za-z][A-Za-z0-9\\s&\\-(),./]{2,70})?";

/** Australian VET national / training package qualification code (not unit codes). */
const TRAINING_PACKAGE_CODE = /^[A-Z]{2,4}\d{5}\b/i;

function cleanProgramField(raw: string | null | undefined): string | null {
  let s = clean(raw);
  if (!s) return null;
  s = s
    .replace(/\s+Date\s+Completed[:\s].*$/i, "")
    .replace(/\s+Award\s+Number[-:\s].*$/i, "")
    .replace(/\s+CGPA\s*:.*$/i, "")
    .replace(/\s+GPA\s*:.*$/i, "")
    .replace(/\s+Register\s+Number.*$/i, "")
    .replace(/\s+Pr\.?\s*$/i, "")
    .replace(/\s+Program\s*$/i, "")
    .replace(/^of\s+/i, "")
    .trim();
  if (TRAINING_PACKAGE_CODE.test(s)) {
    s = s.replace(TRAINING_PACKAGE_CODE, "").trim();
  }
  if (!s || s.length < 3) return null;
  if (/^(program|department|faculty|branch|course|name)$/i.test(s)) return null;
  return s;
}

/**
 * Explicit award lines (VET/RTO + Sri Lankan / university transcripts).
 * Includes Degree / Programme — "Program:" alone does not match "Programme:".
 */
function extractLabeledQualification(text: string): string | null {
  const awardGranted = extractAwardGranted(text);
  if (awardGranted) return awardGranted;

  const m = text.match(
    /(?:^|\n)\s*(?:Name\s+of\s+(?:the\s+)?Degree|Degrees?\s+Awarded|Award\s+Name|Qualification|Award|Course|Progra(?:mme|m)|Degree)\s*:\s*([^\n\r]+)/i,
  );
  if (m?.[1]) {
    const cand = sanitizeDegreeTitle(cleanProgramField(m[1]));
    if (cand && AWARD_WORD.test(cand)) return cand;
  }

  // "PROGRAMME ATTENDED: National Diploma in ..." (OCR may glue it after a date).
  const attended = text.match(/\bProgra(?:mme|m)\s+Attended\s*:\s*([^\n\r]+)/i);
  const fromAttended = attended?.[1] ? sanitizeDegreeTitle(cleanProgramField(attended[1])) : null;
  if (fromAttended && AWARD_WORD.test(fromAttended)) return fromAttended;
  return null;
}

/** Award words that make a label value an award, not a stray line. */
const AWARD_WORD =
  /\b(?:certificate|diploma|degree|bachelor|master|doctor|b\.?\s?(?:sc|eng|tech|a)|m\.?\s?(?:sc|eng|tech|a))\b/i;

/** "AWARD GRANTED" block with the award on the same or the next line. */
function extractAwardGranted(text: string): string | null {
  const m = text.match(
    /(?:^|\n)\s*Award\s*(?:\r?\n\s*)?Granted\s*:?\s*(?:\r?\n\s*)*([^\n\r]+)/i,
  );
  if (!m?.[1]) return null;
  const cand = sanitizeDegreeTitle(cleanProgramField(m[1]));
  if (!cand || !AWARD_WORD.test(cand)) return null;
  return cand;
}

/**
 * Program name glued before "COURSE NAME" on some transcripts
 * (student name often mashed onto the front via OCR).
 */
function extractProgramBeforeCourseName(text: string): string | null {
  const m = text.match(
    /([A-Za-z][A-Za-z\s&]+?Engineering)\s*COURSE\s+NAME/i,
  );
  if (!m?.[1]) return null;
  let s = m[1].trim();
  // HAMZAPetroleum → HAMZA Petroleum
  s = s
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]{2,})([A-Z][a-z])/g, "$1 $2");
  // Drop leading ALL-CAPS name tokens
  s = s.replace(/^(?:[A-Z]{2,}(?:\s+[A-Z]{2,})*\s+)+/, "").trim();
  return cleanProgramField(s);
}

/** Branch / Department / Programme field values printed on transcripts. */
function extractBranchOrDepartment(text: string): string | null {
  const labeled = text.match(
    /(?:^|\n)\s*(?:Branch|Department|Programme|Faculty)\s*[:\-]\s*([^\n\r]+)/i,
  );
  const fromLabel = cleanProgramField(labeled?.[1]);
  if (fromLabel && fromLabel.length >= 4) return fromLabel;

  // Bilingual TR/EN headers: (Program/Department)\n(Materials Science And Engineering Pr.)
  const bilingual = text.match(
    /\(\s*Program\s*\/\s*Department\s*\)\s*[\r\n]+\s*\(\s*([^)]+?)\s*\)/i,
  );
  const fromBilingual = cleanProgramField(bilingual?.[1]);
  if (fromBilingual && fromBilingual.length >= 4) return fromBilingual;

  const fromHeader = extractProgramBeforeCourseName(text);
  if (fromHeader && fromHeader.length >= 8) return fromHeader;

  return null;
}

/** Academic degree type from bilingual transcripts, e.g. (Bachelor`s Degree). */
function extractAcademicDegreeType(text: string): string | null {
  const m = text.match(
    /\(\s*Type\s+of\s+Academic\s+Degree\s*\)\s*[\r\n]+\s*\(\s*([^)]+?)\s*\)/i,
  );
  let s = clean(m?.[1]);
  if (!s) return null;
  s = s.replace(/`/g, "'").trim();
  if (/bachelor/i.test(s)) return s;
  if (/master|licence|license|associate|doctoral|phd/i.test(s)) return s;
  return null;
}

/** Abbreviation from DEGREES AWARDED block (often OCR-mashed with dates). */
function extractDegreesAwardedAbbrev(text: string): string | null {
  // Allow glue like "2015B.S.February" (no word boundary before B).
  const m = text.match(
    /DEGREES?\s*AWARDED[\s\S]{0,200}?(?:^|[^A-Za-z])(B\.?\s*S\.?|B\.?\s*Sc\.?|B\.?\s*Tech\.?|B\.?\s*Eng\.?|B\.?\s*A\.?|BSc|BTech|BEng)(?![A-Za-z])/i,
  );
  if (!m?.[1]) return null;
  const raw = m[1].replace(/\s+/g, "");
  if (/^B\.?S\.?$/i.test(raw)) return "B.S.";
  if (/^B\.?Sc\.?$/i.test(raw) || /^BSc$/i.test(raw)) return "B.Sc.";
  if (/^B\.?Tech\.?$/i.test(raw) || /^BTech$/i.test(raw)) return "B.Tech.";
  if (/^B\.?Eng\.?$/i.test(raw) || /^BEng$/i.test(raw)) return "B.Eng.";
  if (/^B\.?A\.?$/i.test(raw)) return "B.A.";
  return clean(m[1]);
}

function composeDegreeAndField(
  degreePart: string | null,
  fieldPart: string | null,
): string | null {
  // Require a degree/abbrev part — field-only is handled separately.
  if (!degreePart) return null;
  if (!fieldPart) return degreePart;
  const fieldRe = new RegExp(
    fieldPart.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    "i",
  );
  if (fieldRe.test(degreePart)) return degreePart;
  if (/\bin\b/i.test(degreePart)) return degreePart;
  // Prefer "B.S. Petroleum..." over "B.S. in Petroleum..." for short abbrevs
  if (/^(?:B\.?\s*(?:S|Sc|Tech|Eng|A)\.?|BSc|BTech|BEng)$/i.test(degreePart.trim())) {
    return `${degreePart} ${fieldPart}`;
  }
  return `${degreePart} in ${fieldPart}`;
}

/**
 * Transcript-oriented title: labeled quals, bilingual Program/Department,
 * Branch + B.Tech/B.S., DEGREES AWARDED + department header.
 */
function extractTranscriptDegreeTitle(text: string): string | null {
  const labeled = extractLabeledQualification(text);
  if (labeled) return labeled;

  const field = extractBranchOrDepartment(text);
  const academicType = extractAcademicDegreeType(text);
  const awardedAbbrev = extractDegreesAwardedAbbrev(text);

  const composed =
    composeDegreeAndField(academicType, field) ??
    composeDegreeAndField(awardedAbbrev, field);
  if (composed) {
    return sanitizeDegreeTitle(composed);
  }

  // Field-only when the transcript never prints Bachelor/B.Tech/Diploma wording
  // (otherwise prefer extractDegreeTitle, then enrich with Branch).
  const hasExplicitDegreeWording =
    /\bbachelor|b\.?\s*tech|b\.?\s*sc|b\.?\s*eng|\bbs\b|diploma\s+(?:of|in)\b|advanced\s+diploma|certificate\s+(?:of|in)\b|degree\s+of\b/i.test(
      text,
    );
  if (
    field &&
    !hasExplicitDegreeWording &&
    /engineering|technology|science|arts|business|management/i.test(field)
  ) {
    return sanitizeDegreeTitle(field);
  }
  return null;
}

function extractDiplomaTitle(text: string): string | null {
  const space = educationSearchText(text);
  const patterns: RegExp[] = [
    /\b((?:Advanced\s+)?Diploma\s+of\s+[A-Za-z][A-Za-z0-9\s&\-(),./]{2,80})/i,
    /\b((?:Adv\.?\s*)?Diploma\s+in\s+[A-Za-z][A-Za-z0-9\s&\-(),./]{2,80})/i,
    // DAE / Diploma of Associate Engineer (Pakistan PBTE).
    /\b(Diploma\s+of\s+Associate\s+Engineer)\b/i,
    /\b(DAE\s+[A-Za-z][A-Za-z0-9\s&\-(),./]{2,60})/i,
    // One line only: "National Diploma in ...", "National Certificate in ...".
    /\b((?:Higher\s+)?National\s+(?:Diploma|Certificate)\s+(?:of|in)\s+[A-Za-z][A-Za-z0-9 \t&\-(),./]{2,80})/i,
    // Award Certificate only (not "Detailed Marks Certificate").
    /\b(Certificate\s+(?:IV|III|II|I|[1-4])\s*(?:of|in)\s+[A-Za-z][A-Za-z0-9 \t&\-(),./]{2,80})/i,
    /\b(Certificate\s+(?:of|in)\s+[A-Za-z][A-Za-z0-9 \t&\-(),./]{2,80})/i,
  ];
  let best: string | null = null;
  for (const re of patterns) {
    const m = space.match(re) ?? text.match(re);
    if (!m?.[1]) continue;
    let cand = clean(m[1]);
    if (!cand || cand.length < 3 || cand.length > 120) continue;
    cand = sanitizeDegreeTitle(cand) ?? cand;
    if (!best || cand.length > best.length) best = cand;
  }
  return best;
}

/** Master / ME / MSc / MBA titles from a transcript or certificate header. */
function extractMasterTitle(text: string): string | null {
  const space = educationSearchText(text);
  const patterns: RegExp[] = [
    /\b(Master(?:'?s)?\s+of\s+(?:Engineering|Science|Technology|Arts|Business\s+Administration)(?:\s*\([^)]{1,60}\))?(?:\s+in\s+[A-Za-z][A-Za-z0-9\s&\-(),./]{2,60})?)/i,
    /\b(Master(?:'?s)?\s+(?:degree\s+)?in\s+[A-Za-z][A-Za-z0-9\s&\-(),./]{2,70})/i,
    /\b(M\.?\s*Eng\.?\s+(?:in\s+)?[A-Za-z][A-Za-z0-9\s&\-(),./]{2,60})/i,
    /\b(M\.?\s*E\.?\s+(?:in\s+)?[A-Za-z][A-Za-z0-9\s&\-(),./]{2,60})/i,
    /\b(MEng\s+(?:in\s+)?[A-Za-z][A-Za-z0-9\s&\-(),./]{2,60})/i,
    /\b(ME\s+[A-Za-z][A-Za-z0-9\s&\-(),./]{2,60})/i,
    /\b(M\.?\s*Sc\.?\s+(?:in\s+)?[A-Za-z][A-Za-z0-9\s&\-(),./]{2,60})/i,
    /\b(MSc\s+(?:in\s+)?[A-Za-z][A-Za-z0-9\s&\-(),./]{2,60})/i,
    /\b(M\.?\s*Tech\.?\s+(?:in\s+)?[A-Za-z][A-Za-z0-9\s&\-(),./]{2,60})/i,
    /\b(MBA(?:\s+(?:in\s+)?[A-Za-z][A-Za-z0-9\s&\-(),./]{2,60})?)/i,
  ];
  let best: string | null = null;
  for (const re of patterns) {
    const m = space.match(re) ?? text.match(re);
    if (!m?.[1]) continue;
    let cand = clean(m[1]);
    if (!cand || cand.length < 2 || cand.length > 120) continue;
    cand = sanitizeDegreeTitle(cand) ?? cand;
    if (!cand || cand.length < 3) continue;
    if (!best || cand.length > best.length) best = cand;
  }
  return best;
}

function extractDegreeTitle(text: string): string | null {
  const space = educationSearchText(text);
  const patterns: RegExp[] = [
    // Sri Lankan / Moratuwa wording: "Bachelor of the Science of Engineering …"
    /\b((?:Honours\s+Degree\s+of\s+)?Bachelor(?:'?s|`s)?\s+of\s+the\s+Science\s+of\s+Engineering(?:\s*\([^)]{0,80}\))?(?:\s+\((?:Honours|Hons\.?)\))?(?:\s+in\s+[A-Za-z][A-Za-z0-9\s&\-(),./]{2,80})?)/i,
    new RegExp(
      `\\b(Bachelor(?:'?s|\`s)?\\s+of\\s+(?:Science|Engineering|Arts|Technology|Commerce|Business)${FIELD_TAIL})`,
      "i",
    ),
    /\b(Bachelor(?:'?s|`s)?\s+(?:degree\s+)?in\s+[A-Za-z][A-Za-z0-9\s&\-(),./]{2,70})/i,
    /\b(Bachelor\s+of\s+Engineering(?:\s*\([^)]{0,60}\))?(?:\s*,\s*[A-Za-z][A-Za-z0-9\s&\-(),./]{2,50})?(?:\s+in\s+[A-Za-z][A-Za-z0-9\s&\-(),./]{2,60})?)/i,
    /\b(BACHELOR OF (?:TECHNOLOGY|SCIENCE|ENGINEERING|ARTS)(?:\s*\([^)]{0,40}\))?)/i,
    /\b(B\.?\s*ENG\.?\s+IN\s+[A-Z][A-Za-z0-9\s&/]{4,70})/i,
    new RegExp(`\\b(B\\.\\s*Sc\\.?${FIELD_TAIL})`, "i"),
    new RegExp(`\\b(B\\.\\s*Tech\\.?${FIELD_TAIL})`, "i"),
    new RegExp(`\\b(B\\.\\s*Eng\\.?${FIELD_TAIL})`, "i"),
    new RegExp(`\\b(BSc\\.?${FIELD_TAIL})`, "i"),
    new RegExp(`\\b(B\\.S\\.?${FIELD_TAIL})`, "i"),
    /\b(BS\s+(?:in\s+)?[A-Za-z][A-Za-z0-9\s&\-]{3,60})/i,
    /\b(degree\s+of\s+Bachelor\s+of\s+[A-Za-z][A-Za-z0-9\s&\-(),./]{3,70})/i,
    /\b(DEGREE PROGRAMME?\s*[:\-_]?\s*[A-Z][A-Za-z0-9\s.&/]{5,80})/i,
    /\b(B\.S\.)\s*(?=February|January|March|April|May|June|July|August|September|October|November|December|\d)/i,
  ];

  let best: string | null = null;
  for (const re of patterns) {
    const m = space.match(re) ?? text.match(re);
    if (!m?.[1]) continue;
    let cand = clean(trimDegree(m[1]));
    if (!cand || !isLikelyBachelorDegree(cand)) continue;
    // Prefer more specific (longer) titles, but not OCR garbage past ~90 chars
    if (cand.length > 90) cand = cand.slice(0, 90).replace(/\s+\S*$/, "");
    if (!best || scoreDegree(cand) > scoreDegree(best)) best = cand;
  }
  return best;
}

function scoreDegree(s: string): number {
  let score = s.length;
  if (/bachelor/i.test(s)) score += 20;
  if (/engineering|science|technology|arts/i.test(s)) score += 10;
  if (/^B\.?\s*Sc\.?$/i.test(s) || /^B\.S\.?$/i.test(s)) score -= 30;
  return score;
}

/** "Institution:" / "Issued by:" style lines, including providers that are not a University. */
function extractLabeledInstitution(text: string): string | null {
  const labeled = text.match(
    /(?:^|\n)\s*(?:Name\s+of\s+(?:the\s+)?(?:institution|provider|college|university)|Institution|University|College|Institute|Issued\s+by|Awarded\s+by|Provider|RTO|Registered\s+Training\s+Organi[sz]ation|Training\s+Organi[sz]ation)\s*[:\-]\s*([^\n\r]+)/i,
  );
  const value = cleanProgramField(labeled?.[1]);
  if (!value || value.length < 4 || value.length > 100) return null;
  if (JUNK_INSTITUTION.test(value)) return null;
  if (/high\s+school|secondary|livestock|research\s+institute/i.test(value)) return null;
  return value;
}

function extractInstitution(text: string): string | null {
  const labeled = extractLabeledInstitution(text);
  if (labeled) return labeled;

  const space = educationSearchText(text);
  const patterns: RegExp[] = [
    /\b((?:APJ|A\.P\.J\.)\s+Abdul\s+Kalam\s+Technological\s+University)/i,
    /\b(Middle\s+East\s+Technical\s+University(?:\s*\([^)]+\))?)/i,
    /\b(Visvesvaraya\s+Technological\s+University(?:,?\s*Belagavi)?)/i,
    /\b(Jawaharlal\s+Nehru\s+Technological\s+University(?:\s+Hyderabad)?)/i,
    /\b(Government\s+College\s+University(?:\s+Faisalabad)?)/i,
    /\b(COMSATS\s+University(?:\s+Islamabad)?)/i,
    /\b(Mohammad\s+Ali\s+Jinnah\s+University)/i,
    /\b(Moi\s+University)/i,
    /\b(MOI\s+UNIVERSITY)/,
    /\b(Suez\s+University)/i,
    /\b(Cankaya\s+University)/i,
    /\b(CANKAYA\s+UNIVERSITY)/,
    /\b(BELLA\s+COLLEGE\s+AUSTRALIA)/i,
    /\b(Habib\s+University)/i,
    /\b((?:[A-Z][A-Za-z0-9.&'`\-]+(?:\s+(?:of|and|the|for|in|at))?\s+){0,5}[A-Z][A-Za-z0-9.&'`\-]+\s+(?:University|Institute|College|Polytechnic)(?:\s+(?:of|for)\s+[A-Z][A-Za-z0-9.&'`\-\s]{2,40})?)/,
  ];

  for (const re of patterns) {
    const m = space.match(re);
    const cand = clean(m?.[1] ?? null);
    if (!cand || cand.length < 5 || cand.length > 100) continue;
    if (JUNK_INSTITUTION.test(cand)) continue;
    if (/high\s+school|secondary|livestock|research\s+institute/i.test(cand)) {
      continue;
    }
    // Strip trailing city/country after comma for institution field
    return cand.replace(/,\s*(India|Pakistan|Turkey|Kenya|Egypt|Australia)\b.*$/i, "").trim();
  }

  // Fallback: full-text known universities only (not generic Institute matcher)
  for (const re of patterns.slice(0, -1)) {
    const m = text.match(re);
    const cand = clean(m?.[1] ?? null);
    if (cand && !JUNK_INSTITUTION.test(cand)) {
      return cand.replace(/,\s*(India|Pakistan|Turkey|Kenya|Egypt|Australia)\b.*$/i, "").trim();
    }
  }
  return extractLetterheadInstitution(text) ?? extractIssuerHeaderLine(text);
}

/** Header / seal lines that carry a keyword but are not an issuer name. */
const ISSUER_LINE_JUNK =
  /\b(?:detailed\s+marks|marks\s+certificate|controller|secretary|chairman|registrar|roll\s*no|reg(?:istration)?\.?\s*no|father|name\s*:|signature|verified|tel(?:ephone)?|fax|e-?mail|www)\b/i;

const NAME_WORD = "[A-Za-z][A-Za-z.&'`\\-]*";
const ISSUER_KEYWORDS: RegExp[] = [
  new RegExp(`((?:${NAME_WORD}\\s+){0,4}Board\\s+of\\s+Technical\\s+(?:and\\s+Vocational\\s+)?Education(?:\\s*,\\s*[A-Z][A-Za-z]+)?)`, "i"),
  new RegExp(`((?:${NAME_WORD}\\s+){0,5}University(?:\\s+of\\s+${NAME_WORD}(?:\\s+(?:and\\s+)?${NAME_WORD}){0,4})?(?:\\s*,\\s*[A-Z][A-Za-z]+)?)`, "i"),
  new RegExp(`((?:${NAME_WORD}\\s+){0,5}Institute(?:\\s+of\\s+${NAME_WORD}(?:\\s+(?:and\\s+)?${NAME_WORD}){0,4})?(?:\\s*,\\s*[A-Z][A-Za-z]+)?)`, "i"),
  new RegExp(`((?:${NAME_WORD}\\s+){0,5}College(?:\\s+of\\s+${NAME_WORD}(?:\\s+(?:and\\s+)?${NAME_WORD}){0,4})?(?:\\s*,\\s*[A-Z][A-Za-z]+)?)`, "i"),
  new RegExp(`((?:${NAME_WORD}\\s+){1,5}Board(?:\\s+of\\s+${NAME_WORD}(?:\\s+(?:and\\s+)?${NAME_WORD}){0,4})?(?:\\s*,\\s*[A-Z][A-Za-z]+)?)`, "i"),
];

/**
 * Last resort before giving up: the issuer printed on a header, letterhead or
 * seal line, e.g. "PUNJAB BOARD OF TECHNICAL EDUCATION, LAHORE" on a DAE
 * Detailed Marks Certificate. Keywords are tried in order: Board of Technical
 * Education, University, Institute, College, Board. Null when none is printed.
 */
export function extractIssuerHeaderLine(text: string): string | null {
  const all = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^---\s*page\b/i.test(l));
  const seal = all.flatMap((l, i) => (/\bseal\b/i.test(l) ? [all[i - 1], l, all[i + 1]] : []));
  const lines = [...all.slice(0, 15), ...seal, ...(all.length > 15 ? all.slice(-12) : [])].filter(
    (l): l is string => Boolean(l) && !ISSUER_LINE_JUNK.test(l!),
  );
  for (const re of ISSUER_KEYWORDS) {
    for (const line of lines) {
      const m = line.match(re);
      if (!m?.[1]) continue;
      const cand = cleanInstitutionCandidate(m[1].replace(/\s*,\s*$/, ""));
      if (cand) return titleCaseIfShouting(cand);
    }
  }
  return null;
}

/** "PUNJAB BOARD OF TECHNICAL EDUCATION, LAHORE" → "Punjab Board of Technical Education, Lahore". */
function titleCaseIfShouting(value: string): string {
  if (/[a-z]/.test(value)) return value;
  return value
    .toLowerCase()
    .split(/(\s+)/)
    .map((w, i) => (i > 0 && /^(?:of|and|for|the|in|at)$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join("");
}

/** Letterhead lines that name a ministry, office, or address, not the issuer. */
const LETTERHEAD_JUNK =
  /\b(?:ministry|department\s+of|government\s+of|council|board|authority|box|street|road|avenue|tel(?:ephone)?|phone|fax|e-?mail|www|web\s*site|head\s+of|principal|signature)\b/i;

const INSTITUTION_LEAD_STOP = /^(?:the|a|an|of|and|at|in|from|this|that|seal|name|is|was)$/i;

/**
 * Issuer from letterhead (first lines) or footer / seal block (last lines).
 * Returns null when none is printed — never invent a name.
 */
function extractLetterheadInstitution(text: string): string | null {
  const all = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^---\s*page\b/i.test(l));
  const head = all.slice(0, 12);
  const tail = all.length > 12 ? all.slice(-12) : [];
  const lines = [...head, ...tail];
  const re =
    /((?:[A-Za-z][A-Za-z.&'`\-]+\s+){0,5}(?:University|College|Polytechnic|Institute)(?:\s+(?:of|for)\s+[A-Za-z][A-Za-z.&'`\-]+(?:\s+(?:and\s+)?[A-Za-z][A-Za-z.&'`\-]+){0,4})?)\b/i;
  // Near a seal / "under the seal" line, prefer the university named on that or an adjacent line.
  for (let i = 0; i < all.length; i++) {
    const line = all[i]!;
    if (!/\bseal\b/i.test(line)) continue;
    for (const nearby of [all[i - 1], line, all[i + 1]]) {
      if (!nearby) continue;
      if (
        LETTERHEAD_JUNK.test(nearby) &&
        !/\buniversity|college|institute|polytechnic\b/i.test(nearby)
      ) {
        continue;
      }
      const m = nearby.match(re);
      if (!m?.[1]) continue;
      const cand = cleanInstitutionCandidate(m[1]);
      if (cand) return cand;
    }
  }
  for (const line of lines) {
    if (LETTERHEAD_JUNK.test(line)) continue;
    const m = line.match(re);
    if (!m?.[1]) continue;
    const cand = cleanInstitutionCandidate(m[1]);
    if (cand) return cand;
  }
  return null;
}

function cleanInstitutionCandidate(raw: string): string | null {
  const words = raw.split(/\s+/);
  while (words.length > 1 && INSTITUTION_LEAD_STOP.test(words[0]!)) words.shift();
  const cand = clean(words.join(" "));
  if (!cand || cand.length < 5 || cand.length > 100) return null;
  if (!/\s/.test(cand)) return null; // a bare "College" is not a name
  if (JUNK_INSTITUTION.test(cand)) return null;
  if (/high\s+school|secondary|livestock|research\s+institute/i.test(cand)) return null;
  return cand;
}

function isFalseCountryHit(text: string, matchIndex: number, matched: string): boolean {
  const window = text.slice(Math.max(0, matchIndex - 12), matchIndex + matched.length + 20);
  // Turkish transcript ECTS column: "T U UK (ECTS)"
  if (/^uk$/i.test(matched) && /\bUK\s*\(ECTS\)|T\s+U\s+UK\b/i.test(window)) {
    return true;
  }
  // Profile marketing: "years in UK consultancy"
  if (/years?\s+in\s+UK\b|UK\s+consultancy/i.test(window)) return true;
  return false;
}

/**
 * City / state / province hints → country. A hint with one country names it;
 * a hint shared across countries (Punjab, Hyderabad, Lalitpur) only narrows
 * the choice and never decides on its own.
 */
const PLACE_HINTS: Array<{ re: RegExp; countries: string[] }> = [
  {
    re: /\b(?:Lahore|Islamabad|Karachi|Rawalpindi|Faisalabad|Peshawar|Multan|Gujranwala|Gujrat|Sialkot|Quetta|Bahawalpur|Sargodha|Sahiwal|Sukkur|Jamshoro|Nawabshah|Taxila|Abbottabad|Mardan|Sindh|Khyber\s+Pakhtunkhwa|KPK|Balochistan|Baluchistan)\b/i,
    countries: ["Pakistan"],
  },
  {
    re: /\b(?:Jalandhar|Jullundur|Ludhiana|Amritsar|Patiala|Phagwara|Mohali|Chandigarh|Bathinda|Noida|Gurugram|Gurgaon|Lucknow|Kanpur|Bhopal|Indore|Nagpur|Coimbatore|Madurai|Kochi|Cochin|Thiruvananthapuram|Trivandrum|Visakhapatnam|Vellore|Mangalore|Mangaluru|Mysore|Mysuru|Surat|Vadodara|Dehradun|Roorkee|Varanasi|Prayagraj|Patna|Bhubaneswar|Ranchi|Guwahati|Kharagpur|Warangal|Tiruchirappalli|Manipal|Maharashtra|Karnataka|Tamil\s+Nadu|Kerala|Uttar\s+Pradesh|Gujarat|Rajasthan|Haryana|Telangana|Andhra\s+Pradesh|West\s+Bengal|Madhya\s+Pradesh|Bihar|Odisha|Orissa|Himachal\s+Pradesh|Uttarakhand|Jharkhand|Chhattisgarh)\b/i,
    countries: ["India"],
  },
  { re: /\bPunjab\b/i, countries: ["India", "Pakistan"] },
  { re: /\bHyderabad\b/i, countries: ["India", "Pakistan"] },
  {
    re: /\b(?:Colombo|Kandy|Galle|Moratuwa|Peradeniya|Jaffna|Negombo|Kurunegala|Matara|Anuradhapura|Ratmalana|Malabe|Sri\s+Jayawardenepura)\b/i,
    countries: ["Sri Lanka"],
  },
  {
    re: /\b(?:Dhaka|Chittagong|Chattogram|Rajshahi|Khulna|Sylhet|Gazipur)\b/i,
    countries: ["Bangladesh"],
  },
  {
    re: /\b(?:Kathmandu|Pokhara|Bhaktapur|Biratnagar|Dharan|Butwal|Birgunj|Janakpur)\b/i,
    countries: ["Nepal"],
  },
  { re: /\bLalitpur\b/i, countries: ["Nepal", "India"] },
];

/** Single-country city hints (unchanged list for the remaining countries). */
const CITY_TO_COUNTRY: Array<{ re: RegExp; country: string }> = [
  {
    re: /\b(?:Nairobi|Mombasa|Kisumu|Nakuru|Eldoret)\b/i,
    country: "Kenya",
  },
  {
    re: /\b(?:Cairo|Alexandria|Giza)\b/i,
    country: "Egypt",
  },
  {
    re: /\b(?:Istanbul|Ankara|Izmir|Bursa|Antalya)\b/i,
    country: "Turkey",
  },
  {
    re: /\b(?:Mumbai|Delhi|New\s+Delhi|Bangalore|Bengaluru|Chennai|Kolkata|Pune|Ahmedabad|Jaipur)\b/i,
    country: "India",
  },
  {
    re: /\b(?:Harare|Bulawayo|Mutare)\b/i,
    country: "Zimbabwe",
  },
  {
    re: /\b(?:Lusaka|Ndola|Kitwe)\b/i,
    country: "Zambia",
  },
  {
    re: /\b(?:Lagos|Abuja|Ibadan|Port\s+Harcourt)\b/i,
    country: "Nigeria",
  },
  {
    re: /\b(?:Accra|Kumasi)\b/i,
    country: "Ghana",
  },
  {
    re: /\b(?:Manila|Quezon\s+City|Cebu\s+City|Davao)\b/i,
    country: "Philippines",
  },
  {
    re: /\b(?:Kuala\s+Lumpur|Johor\s+Bahru|Penang|George\s+Town)\b/i,
    country: "Malaysia",
  },
  {
    re: /\b(?:Jakarta|Surabaya|Bandung|Medan)\b/i,
    country: "Indonesia",
  },
  {
    re: /\b(?:Bangkok|Chiang\s+Mai)\b/i,
    country: "Thailand",
  },
  {
    re: /\b(?:Hanoi|Ho\s+Chi\s+Minh|Saigon)\b/i,
    country: "Vietnam",
  },
  {
    re: /\b(?:Dubai|Abu\s+Dhabi|Sharjah)\b/i,
    country: "United Arab Emirates",
  },
  {
    re: /\b(?:Doha)\b/i,
    country: "Qatar",
  },
  {
    re: /\b(?:Riyadh|Jeddah|Dammam)\b/i,
    country: "Saudi Arabia",
  },
  {
    re: /\b(?:Singapore)\b/i,
    country: "Singapore",
  },
];

type CountryCues = { named: Set<string>; narrowing: string[][] };

/** Every country cue in the text: country names, single-country places, shared places. */
function countryCues(text: string, cues: CountryCues = { named: new Set(), narrowing: [] }): CountryCues {
  if (!text?.trim()) return cues;
  const re = new RegExp(COUNTRY_RE.source, "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (isFalseCountryHit(text, m.index, m[1]!)) continue;
    // A short code next to a full country name is usually noise (ECTS columns, consultancies).
    if (/^(UK|USA|UAE)$/i.test(m[1]!) && new RegExp(`\\b(?:${COUNTRY_NAMES})\\b`, "i").test(text.replace(/\b(?:UK|USA|UAE)\b/gi, ""))) {
      continue;
    }
    const name = normalizeCountry(m[1]!);
    if (name) cues.named.add(name);
  }
  for (const { re: place, countries } of PLACE_HINTS) {
    if (!place.test(text)) continue;
    if (countries.length === 1) cues.named.add(countries[0]!);
    else cues.narrowing.push(countries);
  }
  for (const { re: city, country } of CITY_TO_COUNTRY) {
    if (city.test(text)) cues.named.add(country);
  }
  return cues;
}

/**
 * The one country the cues agree on, else null. Shared places (Punjab) must
 * agree with a named country; on their own they count only if together they
 * leave exactly one (never the case for one shared place).
 */
function uniqueCountry(cues: CountryCues): string | null {
  const named = [...cues.named];
  if (named.length > 1) return null;
  if (named.length === 1) {
    const only = named[0]!;
    return cues.narrowing.every((set) => set.includes(only)) ? only : null;
  }
  if (!cues.narrowing.length) return null;
  const common = cues.narrowing.reduce((acc, set) => acc.filter((c) => set.includes(c)));
  return common.length === 1 ? common[0]! : null;
}

/** Country only when exactly one country matches across the texts — never invented. */
export function countryFromTexts(texts: Array<string | null | undefined>): string | null {
  const cues: CountryCues = { named: new Set(), narrowing: [] };
  for (const t of texts) if (t?.trim()) countryCues(t, cues);
  return uniqueCountry(cues);
}

/** Opening letterhead / address block where issuer country is usually printed. */
function letterheadWindow(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  const pages = trimmed
    .split(/---\s*page\s+\d+\s*---/i)
    .map((p) => p.trim())
    .filter(Boolean);
  const head = pages[0] ?? trimmed;
  return head.slice(0, 2_000);
}

function extractCountry(text: string): string | null {
  return countryFromTexts([educationSearchText(text)]);
}

/**
 * After education extraction: deterministic country lookup over the
 * institution, address and letterhead text (country names plus city / state
 * hints). Filled only when exactly one country matches; otherwise null.
 */
export function inferCountryFromEducation(input: {
  institution?: string | null;
  address?: string | null;
  text?: string | null;
}): string | null {
  return countryFromTexts([
    input.institution,
    input.address,
    input.text ? letterheadWindow(input.text) : null,
  ]);
}

function extractYears(text: string): {
  start: string | null;
  end: string | null;
  statedDuration: string | null;
} {
  let start: string | null = null;
  let end: string | null = null;
  const space = educationSearchText(text);

  // Year of Admission / academic year of entry: take first year only (2013-2014 → start 2013)
  const admissionRange = text.match(
    /\b(?:year\s+of\s+admission|academic\s+year)\s*[:\-.]?\s*((?:19|20)\d{2})\s*[-–—/]\s*((?:19|20)\d{2})/i,
  );
  if (admissionRange) {
    start = admissionRange[1] ?? null;
    // Do not set end from admission academic-year pair
  }

  const admissionShort = text.match(
    /\b(?:year\s+of\s+admission|academic\s+year)\s*[:\-.]?\s*((?:19|20)\d{2})\s*[-/]\s*\d{2}\b/i,
  );
  if (admissionShort?.[1]) start = start ?? admissionShort[1];

  const session = text.match(
    /\b(?:session|batch)\s*[:\-.]?\s*((?:19|20)\d{2})\s*[-–—/to]+\s*((?:19|20)\d{2})/i,
  );
  if (session) {
    start = start ?? session[1] ?? null;
    end = end ?? session[2] ?? null;
  }

  // Packed METU-style: September 02, 2015B.S.February 08, 2021
  const packed = text.match(
    /(?:DATE OF ENTRY|September|January|February|March|April|May|June|July|August|October|November|December)\s+\d{1,2},?\s*((?:19|20)\d{2})\s*B\.?S\.?\s*(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s*((?:19|20)\d{2})/i,
  );
  if (packed) {
    start = start ?? packed[1] ?? null;
    end = end ?? packed[2] ?? null;
  }

  const entry = text.match(
    /\b(?:date\s+of\s+entry|admitted\s+(?:towards|to|on)|student\s+admitted)[^\n]{0,80}?((?:19|20)\d{2})/i,
  );
  if (entry?.[1]) start = start ?? entry[1];

  const grad = text.match(
    /\b(?:date\s+of\s+graduation|successfully\s+completed[^\n]{0,80}?on|month\s*&\s*year\s+of\s+final\s+exam)\s*[:\-.]?\s*[^\n]{0,40}?((?:19|20)\d{2})/i,
  );
  if (grad?.[1]) end = end ?? grad[1];

  // Final exam: "May,2017"
  const finalExam = text.match(
    /\b(?:month\s*&\s*year\s+of\s+final\s+exam|final\s+exam)\s*[:\-.]?\s*[A-Za-z]+,?\s*((?:19|20)\d{2})/i,
  );
  if (finalExam?.[1]) end = end ?? finalExam[1];

  // Final examination / issue date beats an admission year (2014-15 vs April 2018).
  const issued = finalExamYear(text);
  if (issued) end = String(issued);

  // CV education date range (year-year or Mon YYYY – Mon YYYY)
  if (!start || !end) {
    const monthYearRange = space.match(
      new RegExp(
        `\\b(?:${MONTH})\\s+((?:19|20)\\d{2})\\s*[-–—to/]+\\s*(?:${MONTH}\\s+)?((?:19|20)\\d{2}|present|current|ongoing)\\b`,
        "i",
      ),
    );
    if (monthYearRange) {
      start = start ?? monthYearRange[1] ?? null;
      const endRaw = monthYearRange[2] ?? null;
      end =
        end ??
        (endRaw
          ? /present|current|ongoing/i.test(endRaw)
            ? "Present"
            : endRaw
          : null);
    }
  }

  if (!start || !end) {
    const range = space.match(
      /\b((?:19|20)\d{2})\s*[-–—to/]+\s*((?:19|20)\d{2}|present|current|ongoing)\b/i,
    );
    if (range) {
      const a = Number(range[1]);
      const bRaw = range[2]!;
      const b = /present|current|ongoing/i.test(bRaw) ? null : Number(bRaw);
      if (b == null || b - a >= 2) {
        start = start ?? range[1] ?? null;
        end = end ?? (b == null ? "Present" : String(b));
      } else if (!start && !admissionRange) {
        start = range[1] ?? null;
      }
    }
  }

  // statedDuration: only near education wording, never "N years experience/consultancy"
  let statedDuration: string | null = null;
  const durContextual = space.match(
    /\b(?:duration|programme\s+is|program\s+is|comprising|of)\s+[^\n]{0,40}?(\d{1,2}\s*(?:years?|yrs?))\b/i,
  );
  const fourYears = text.match(
    /\b((?:four|4|three|3|five|5)\s+years?(?:\s+duration)?)\b/i,
  );
  if (durContextual?.[1] && !/experience|consultanc|employment/i.test(durContextual[0]!)) {
    statedDuration = clean(durContextual[1]);
  } else if (
    fourYears?.[1] &&
    /graduate\s+program|programme\s+is|comprising|duration/i.test(
      text.slice(Math.max(0, (fourYears.index ?? 0) - 80), (fourYears.index ?? 0) + 40),
    )
  ) {
    statedDuration = clean(
      fourYears[1]!
        .replace(/four/i, "4")
        .replace(/three/i, "3")
        .replace(/five/i, "5"),
    );
  }

  return { start, end, statedDuration };
}

export function heuristicsEducationFromText(text: string): EducationExtract {
  const extract = emptyEducation();
  if (!text.trim()) return extract;

  // Prefer transcript labels (Qualification / Branch / Program/Department / DEGREES AWARDED)
  extract.degreeTitle = extractTranscriptDegreeTitle(text);

  const isDiplomaOnly =
    /\badvanced\s+diploma\b|\bdiploma\s+(?:of|in)\b|\bdae\b|\bcertificate\s+(?:IV\s+|III\s+|II\s+|I\s+)?(?:of|in)\b/i.test(
      text,
    ) &&
    !/\bbachelor|b\.?\s*sc|b\.?\s*tech|b\.?\s*eng|\bbs\b|master|m\.?\s*e\.?|m\.?\s*sc|mba\b/i.test(
      text,
    );

  const hasMaster =
    /\bmaster(?:'?s)?\s+(?:of|in)\b|\b(?:m\.?\s*eng|m\.?\s*e\.?|meng|msc|m\.?\s*sc|m\.?\s*tech|mba)\b/i.test(
      text,
    );

  if (!extract.degreeTitle) {
    if (hasMaster) {
      extract.degreeTitle = extractMasterTitle(text);
    }
    if (!extract.degreeTitle && isDiplomaOnly) {
      extract.degreeTitle = extractDiplomaTitle(text);
    }
    if (!extract.degreeTitle) {
      extract.degreeTitle = extractDegreeTitle(text) ?? extractMasterTitle(text) ?? extractDiplomaTitle(text);
    }
  }

  // Enrich bare B.Tech / Bachelor of Technology with Branch: field when present
  if (extract.degreeTitle) {
    const field = extractBranchOrDepartment(text);
    const enriched = composeDegreeAndField(extract.degreeTitle, field);
    if (enriched) {
      extract.degreeTitle = sanitizeDegreeTitle(enriched) ?? extract.degreeTitle;
    }
  }

  extract.institution = extractInstitution(text);
  extract.country = extractCountry(text);

  const years = extractYears(text);
  extract.start = years.start;
  extract.end = years.end;
  extract.statedDuration = years.statedDuration;

  const card = parseResultCard(text);
  const cardTitle = card ? resultCardTitle(card) : null;
  if (cardTitle) extract.degreeTitle = cardTitle;
  if (card?.examYear) extract.end = String(card.examYear);
  if (card?.board && !extract.institution) extract.institution = card.board;

  return extract;
}

function guessDegreeLevel(line: string): DegreeLevelLabel | null {
  if (/\b(ph\.?\s*d|doctorate|doctor\s+of\s+philosophy|dphil|edd)\b/i.test(line)) {
    return "phd";
  }
  if (
    /\b(master|m\.?\s*sc|msc|m\.?\s*eng|m\.?\s*e\.?|meng|mba|mphil|postgraduate)\b/i.test(
      line,
    )
  ) {
    return "master";
  }
  if (/\badvanced\s+diploma|adv\.?\s*diploma|graduate\s+diploma\b/i.test(line)) {
    return "advanced_diploma";
  }
  if (
    /\b(bachelor|b\.?\s*sc|bsc|b\.?\s*tech|b\.?\s*eng|beng|undergraduate|\bbs\b|\bba\b)\b/i.test(
      line,
    )
  ) {
    return "bachelor";
  }
  if (/\bdiploma\b/i.test(line)) return "diploma";
  return null;
}

/**
 * Best-effort multi-entry CV education parse (heuristics fallback).
 * Returns every detectable award line tagged with a degreeLevel guess.
 */
export function heuristicsCvEducationEntries(text: string): CvEducationExtract {
  const entries: CvEducationEntry[] = [];
  if (!text.trim()) return { entries };

  const eduBlock =
    text.match(
      /(?:^|\n)\s*(?:education|qualifications|academic\s+background|academic\s+information)\b[:\s]*([\s\S]{20,5000}?)(?=\n\s*(?:experience|work\s+history|employment|skills|technical|projects|certifications|languages|references)\b|$)/i,
    )?.[1] ?? text;

  const lines = eduBlock
    .split(/\n+/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 4);

  for (const line of lines) {
    const level = guessDegreeLevel(line);
    if (!level) continue;
    const base = heuristicsEducationFromText(line);
    // Prefer title from the line itself when extractDegreeTitle works on the snippet
    if (!base.degreeTitle) {
      base.degreeTitle = sanitizeDegreeTitle(line.slice(0, 120));
    }
    if (!base.degreeTitle && !base.institution) continue;
    entries.push({
      ...base,
      degreeLevel: level,
      multipleBachelors: false,
    });
  }

  // Fallback: single bachelor extract from full text if nothing line-matched
  if (!entries.length) {
    const one = heuristicsEducationFromText(text);
    if (one.degreeTitle || one.institution) {
      entries.push({
        ...one,
        degreeLevel: guessDegreeLevel(text) ?? "bachelor",
      });
    }
  }

  return { entries };
}

export function heuristicsEducationMulti(
  labeled: Array<{
    documentId: string;
    documentType: DocumentTypeLabel;
    text: string;
  }>,
): EducationMultiExtract {
  return {
    sources: labeled.map((d) => ({
      documentId: d.documentId,
      documentType: d.documentType,
      ...heuristicsEducationFromText(d.text),
    })),
  };
}

export function heuristicsPerSource(
  labeled: Array<{
    documentId: string;
    documentType: DocumentTypeLabel;
    text: string;
  }>,
): PerSourceEducation[] {
  return labeled.map((d) => ({
    documentId: d.documentId,
    documentType: d.documentType,
    extract: heuristicsEducationFromText(d.text),
  }));
}

const DATE_RANGE_INLINE = new RegExp(
  `\\b((?:${MONTH}\\s+)?(?:19|20)\\d{2}|\\d{1,2}\\/(?:19|20)\\d{2})\\s*(?:${DASH}|to)+\\s*((?:${MONTH}\\s+)?(?:19|20)\\d{2}|\\d{1,2}\\/(?:19|20)\\d{2}|present|current|ongoing)\\b`,
  "i",
);

const DATE_RANGE_TO = new RegExp(
  `\\b((?:${MONTH}\\s+)?(?:19|20)\\d{2})\\s+TO\\s+((?:${MONTH}\\s+)?(?:19|20)\\d{2}|PRESENT|CURRENT)\\b`,
  "i",
);

function parseDateEnd(endRaw: string | null | undefined): string | null {
  if (!endRaw) return null;
  if (/present|current|ongoing/i.test(endRaw)) return "Present";
  return clean(endRaw);
}

function looksLikeTitle(s: string): boolean {
  return /\b(engineer|developer|manager|analyst|intern|officer|consultant|lead|director|specialist|technician|assembler|professor|associate|coordinator|supervisor|draughtsman|assistant|architect|presales|field\s+engineer|research|scanning|production)\b/i.test(
    s,
  );
}

function looksLikeJunkJobLine(s: string): boolean {
  return /^(key\s+responsibilities|summary|profile|education|skills|projects|references|•|\*)/i.test(
    s,
  );
}

/**
 * Best-effort engineering-related flag from title/employer only.
 * Returns null when the text is too thin to decide (matches prompt: don't guess).
 */
export function guessEngineeringRelated(
  title: string | null | undefined,
  employer?: string | null,
): boolean | null {
  const blob = `${title ?? ""} ${employer ?? ""}`.trim();
  if (!blob) return null;
  if (
    /\b(engineer|engineering|draughtsman|draftsman|site\s+supervisor|site\s+engineer|civil|mechanical|electrical|structural|construction|maintenance\s+engineer|field\s+engineer|geotech|petroleum\s+engineer|software\s+engineer|hardware\s+engineer)\b/i.test(
      blob,
    )
  ) {
    return true;
  }
  // Clear non-engineering titles we can reject without duties text
  if (
    /\b(accountant|teacher|nurse|chef|marketer|sales\s+executive|receptionist|cashier|waiter|barista)\b/i.test(
      blob,
    )
  ) {
    return false;
  }
  return null;
}

export function heuristicsExperienceFromText(text: string): ExperienceExtract {
  const rows: ExperienceExtract["rows"] = [];
  if (!text.trim()) return { rows };

  const normalized = text
    .replace(/â€"|â€“|â€”|�\?"|�\?T|�"|�–|�—/g, "–")
    .replace(/\uFFFD+/g, "–");

  const section =
    normalized.match(
      /(?:work\s+(?:history|experience)|professional\s+experience|relevant\s+experience|employment|experience)\s*[:\n]+([\s\S]{30,12000}?)(?:\n\s*(?:education|academic|skills|technical\s+skills|projects|certifications|core\s+competencies|affiliations|other\s+employment|languages|references|research\s+publications)\b|$)/i,
    )?.[1] ?? normalized;

  const pushRow = (
    employer: string | null,
    title: string | null,
    start: string | null,
    end: string | null,
  ) => {
    let e = clean(employer);
    let t = clean(title);
    if (!e && !t) return;
    if (e && looksLikeJunkJobLine(e)) return;
    if (t && looksLikeJunkJobLine(t)) return;
    // Skip education rows mixed into experience (Ahmad CV lists degrees under same date style)
    if (
      t &&
      /\b(bachelor|b\.?\s*sc|b\.?\s*tech|bs\b|be\b|master|m\.?\s*sc|ms\b|mba|phd|diploma)\b/i.test(
        t,
      )
    ) {
      return;
    }
    if (e && e.length > 80) e = e.slice(0, 80);
    // Employer shouldn't be a lone country
    if (e && /^(UK|USA|India|Pakistan|Turkey|Egypt|Australia|Kenya)$/i.test(e)) {
      e = null;
    }
    if (
      rows.some(
        (r) =>
          r.employer === e &&
          r.title === t &&
          r.start === clean(start) &&
          r.end === parseDateEnd(end),
      )
    ) {
      return;
    }
    // Dedupe same title+dates even if employer varies slightly
    if (
      t &&
      rows.some(
        (r) =>
          r.title === t &&
          r.start === clean(start) &&
          r.end === parseDateEnd(end) &&
          (clean(start) != null || parseDateEnd(end) != null),
      )
    ) {
      return;
    }
    rows.push({
      employer: e,
      title: t,
      start: clean(start),
      end: parseDateEnd(end),
      domainMatch: guessEngineeringRelated(t, e),
    });
  };

  const lines = section
    .split(/\n+/)
    .map((l) => l.replace(/\t+/g, "  ").trim())
    .filter(Boolean);

  for (let i = 0; i < lines.length && rows.length < 12; i++) {
    const line = lines[i]!;
    if (looksLikeJunkJobLine(line)) continue;

    // Pattern A: Title | Employer | dates  (require a date on the SAME line)
    // Use dash separators only — word "TO" is handled by empTo below.
    const pipe = line.match(
      new RegExp(
        `^(.{2,70}?)\\s*\\|\\s*(.{2,70}?)\\s*\\|?\\s*((?:${MONTH}|\\d{1,2}/)[^|]*?(?:19|20)\\d{2})\\s*(?:${DASH})+\\s*((?:${MONTH}\\s+)?(?:19|20)\\d{2}|\\d{1,2}/(?:19|20)\\d{2}|[Pp]resent|[Cc]urrent|[A-Za-z]{3,9}\\s+(?:19|20)\\d{2})`,
        "i",
      ),
    );
    if (pipe) {
      pushRow(pipe[2], pipe[1], pipe[3], pipe[4]);
      continue;
    }

    // Title | Employer   dates without third pipe
    const pipe2 = line.match(
      new RegExp(
        `^(.{2,70}?)\\s*\\|\\s*(.{2,70}?)\\s+((?:${MONTH}|\\d{1,2}/)[^|]*?(?:19|20)\\d{2})\\s*(?:${DASH})+\\s*((?:${MONTH}\\s+)?(?:19|20)\\d{2}|\\d{1,2}/(?:19|20)\\d{2}|[Pp]resent|[Cc]urrent|[A-Za-z]{3,9}\\s+(?:19|20)\\d{2})`,
        "i",
      ),
    );
    if (pipe2) {
      pushRow(pipe2[2], pipe2[1], pipe2[3], pipe2[4]);
      continue;
    }

    // Title + dates on same line (spaced): "Enterprise Presales Engineer  April 2024 – Present"
    const titleDates = line.match(
      new RegExp(
        `^(.{5,80}?)\\s{2,}(${MONTH}\\s+(?:19|20)\\d{2})\\s*(?:${DASH})+\\s*((?:${MONTH}\\s+)?(?:19|20)\\d{2}|[Pp]resent|[Cc]urrent)\\s*$`,
        "i",
      ),
    );
    if (titleDates) {
      const next = lines[i + 1] ?? null;
      let employer: string | null = null;
      if (
        next &&
        !DATE_RANGE_INLINE.test(next) &&
        !looksLikeJunkJobLine(next)
      ) {
        employer = next
          .replace(/\s+Key Responsibilities.*$/i, "")
          .trim();
        if (!employer || /key\s+responsibilities/i.test(employer)) {
          employer = null;
        }
      }
      pushRow(employer, titleDates[1], titleDates[2], titleDates[3]);
      continue;
    }

    // Employer  MON YYYY TO PRESENT  then title next line (Ahmad)
    const empTo = line.match(
      new RegExp(
        `^(.{3,80}?)\\s+(${MONTH}\\s+(?:19|20)\\d{2}|(?:19|20)\\d{2})\\s+TO\\s+((?:${MONTH}\\s+)?(?:19|20)\\d{2}|PRESENT|CURRENT)\\s*$`,
        "i",
      ),
    );
    if (empTo) {
      const next = lines[i + 1] ?? null;
      const title =
        next && !DATE_RANGE_TO.test(next) && !DATE_RANGE_INLINE.test(next)
          ? next
          : null;
      // "IBEX | Global Pakistan" → employer IBEX / Global Pakistan
      let employer = empTo[1]!;
      if (employer.includes("|")) {
        employer = employer.split("|").map((p) => p.trim()).filter(Boolean).join(" ");
      }
      pushRow(employer, title, empTo[2], empTo[3]);
      continue;
    }

    // Dates alone; previous line is "Title – … – Company"
    const dateOnly = line.match(DATE_RANGE_INLINE) || line.match(DATE_RANGE_TO);
    if (dateOnly && line.length < 45) {
      const prev = lines[i - 1] ?? null;
      if (!prev) continue;
      const dash = prev.match(
        /^(.{3,80}?)\s+[–—-]\s+(.{3,80}?)(?:\s+[–—-]\s+(.+))?$/,
      );
      if (dash) {
        const left = clean(dash[1]);
        const mid = clean(dash[2]);
        const right = clean(dash[3] ?? null);
        if (right) {
          const employer = right.split(",")[0]?.trim() ?? right;
          pushRow(employer, left, dateOnly[1], dateOnly[2]);
        } else {
          pushRow(mid, left, dateOnly[1], dateOnly[2]);
        }
      } else if (prev.includes("|")) {
        const parts = prev.split("|").map((p) => p.trim()).filter(Boolean);
        if (parts.length >= 2) {
          pushRow(parts[1]!, parts[0]!, dateOnly[1], dateOnly[2]);
        }
      } else {
        const prev2 = lines[i - 2] ?? null;
        if (prev2 && looksLikeTitle(prev2)) {
          pushRow(prev, prev2, dateOnly[1], dateOnly[2]);
        } else if (looksLikeTitle(prev)) {
          pushRow(prev2, prev, dateOnly[1], dateOnly[2]);
        }
      }
    }
  }

  // Duration-only lines (no calendar dates), e.g.
  // "3 Years experience as a Site Supervisor in UCC Pvt. Ltd"
  const durationOnlyRe =
    /(\d{1,2})\s*(?:years?|yrs?)\s+(?:of\s+)?experience\s+as\s+(?:an?\s+)?([^,\n]+?)\s+(?:in|at|with|for)\s+([^\n]+?)(?=\s*(?:\n|$))/gi;
  const durationSearch = `${section}\n${normalized}`;
  let dm: RegExpExecArray | null;
  durationOnlyRe.lastIndex = 0;
  while ((dm = durationOnlyRe.exec(durationSearch)) && rows.length < 12) {
    const years = Number(dm[1]);
    const title = clean(dm[2]);
    const employer = clean(dm[3]?.replace(/[.,;]+$/g, "") ?? null);
    if (!Number.isFinite(years) || years <= 0) continue;
    pushRow(employer, title, null, null);
  }

  return { rows: rows.slice(0, 12) };
}
