/**
 * Gate 1: qualification eligibility, decided BEFORE any scoring.
 *
 * Australian Advanced Diplomas with RPL or CT go straight to manual review.
 * The remaining rules are checked top to bottom and the first match decides:
 *  1. Counted duration under 2 years (under 1 year for an Advanced Diploma),
 *     or certificate-level only → NOT ELIGIBLE (nothing is scored). A
 *     Bachelor / Master / PhD that is not an engineering title still opens
 *     Engineering Technologist (spec §8); diploma-level "not engineering"
 *     stays not eligible.
 *  2. Unusual case → MANUAL REVIEW (nothing is scored): a Diploma (AQF 5) that
 *     is not clearly engineering, or is not the first-phase qualification
 *     (a bachelor is on file or lateral entry is confirmed); a
 *     3-year degree from a programme / country that may be recognised higher
 *     (config hook); a combined degree (3+2); a non-engineering bachelor
 *     followed by an engineering master; an engineering master (or doctorate)
 *     with no bachelor on file; part-time, bridging or credit-transfer
 *     study; no duration available (nothing counted and nothing entered).
 *     A qualification that is not clearly engineering still follows these
 *     level and duration rules. A 3-year bachelor with a separate master
 *     opens Engineering Technologist.
 *  3. Engineering Bachelor / Honours / Master counted ≥ 4 years → Professional
 *     Engineer (priority 1) + Engineering Technologist (priority 2).
 *  4. Engineering Bachelor counted 3 to < 4 years → Engineering Technologist only.
 *  5. Advanced Diploma counted ≥ 1 year / Associate Degree counted ≥ 2 years /
 *     engineering Diploma (AQF 5) counted ≥ 2 years that is the first-phase
 *     qualification (not lateral entry / earlier study) → Engineering Associate only.
 *
 * With several qualifications the highest-level engineering qualification is
 * used (durations are never added together). Engineering relevance comes
 * before level: with an engineering qualification on file, a business degree
 * or a qualification that is not engineering is set aside (never used, its
 * subjects are not scored), even at a higher AQF level. The duration is the one entered
 * by the assessor in Transcript data, else counted from the printed years /
 * semesters, else converted from the credit total (flagged, see
 * evidenceConfig.duration.credits). With none of these it goes to manual review.
 *
 * Detection is heuristic (titles, training-package codes, transcript text):
 * no schema change, no LLM call.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizeDegreeTitle } from "../parse/sanitizeExtracted.js";
import { ASSOCIATE_FALLBACK_THRESHOLD, NEC_ANZSCO } from "./associateFallback.js";
import {
  businessDegreeFlag,
  businessDegreeReasonMessage,
  type BusinessDegreeFlag,
} from "./businessDegree.js";
import {
  durationConflictFlag,
  durationUncertainFlag,
  durationUnknownFlag,
  isDurationUncertainReason,
  type DurationUncertainFlag,
  type DurationUnknownFlag,
} from "./durationUncertain.js";
import type { DurationConflict } from "./detectProgrammeDuration.js";
import { evidenceConfig } from "./evidenceConfig.js";
import {
  fieldNotListedFlag,
  othersRequiresManualReview,
  studyFieldById,
  type FieldNotListedFlag,
} from "./fieldOfStudyList.js";
import { degreeLevelFromTitle } from "./extractSubjects.js";
import { selectDegreeField } from "./degreeField.js";
import type { VocationalOccupation } from "./loadRubric.js";
import { qualificationOrigin } from "./origin.js";
import type { QualificationInfo } from "./qualificationCheck.js";
import {
  countDuration,
  creditContextOf,
  decideEngineering,
  isReliableCount,
} from "./qualificationEvidence.js";
import { classifyQualification, findQualificationCodes } from "./route.js";
import { entryStatusGrade } from "./schemas.js";
import { hasIct60220, TELECOM_ANZSCO_CODES } from "./telecomGroup.js";
import type {
  EngineeringDecision,
  ExtractedSubjectRow,
  Gate1AwardLevel,
  Gate1Decision,
  Gate1Qualification,
  Gate1Track,
  Gate1TrackId,
} from "./schemas.js";

// ---------------------------------------------------------------------------
// Tracks (from src/lib/anzsco_skill_levels.json)
// ---------------------------------------------------------------------------

type SkillLevelsFile = {
  occupations: Array<{ anzscoCode: string; occupation: string; category: string; skillLevel: number }>;
};

const CATEGORY_TO_TRACK: Record<string, Gate1TrackId> = {
  "Professional Engineer": "professional_engineer",
  "Engineering Technologist": "engineering_technologist",
  "Engineering Associate": "engineering_associate",
};

export const TRACK_LABELS: Record<Gate1TrackId, string> = {
  professional_engineer: "Professional Engineer",
  engineering_technologist: "Engineering Technologist",
  engineering_associate: "Engineering Associate",
};

const TRACK_ORDER: Gate1TrackId[] = [
  "professional_engineer",
  "engineering_technologist",
  "engineering_associate",
];

let skillLevels: SkillLevelsFile | null = null;
function loadSkillLevels(): SkillLevelsFile {
  if (!skillLevels) {
    const here = dirname(fileURLToPath(import.meta.url));
    const path = resolve(here, "../lib/anzsco_skill_levels.json");
    skillLevels = JSON.parse(readFileSync(path, "utf8")) as SkillLevelsFile;
  }
  return skillLevels;
}

export function trackOccupations(track: Gate1TrackId): Array<{ anzscoCode: string; occupation: string }> {
  return loadSkillLevels().occupations.filter((o) => CATEGORY_TO_TRACK[o.category] === track);
}

/** Track an ANZSCO code belongs to (null when not an Engineers Australia occupation). */
export function trackForAnzsco(anzscoCode: string): Gate1TrackId | null {
  const code = anzscoCode.replace(/\s+/g, "");
  const occ = loadSkillLevels().occupations.find((o) => o.anzscoCode === code);
  return occ ? (CATEGORY_TO_TRACK[occ.category] ?? null) : null;
}

// ---------------------------------------------------------------------------
// Award level / AQF
// ---------------------------------------------------------------------------

export const AQF: Record<Gate1AwardLevel, number | null> = {
  certificate: 4,
  diploma: 5,
  advanced_diploma: 6,
  associate_degree: 6,
  bachelor: 7,
  honours: 8,
  graduate_diploma: 8,
  master: 9,
  doctorate: 10,
  unknown: null,
};

const ROMAN_CERT: Record<string, number> = { i: 1, ii: 2, iii: 3, iv: 4, "1": 1, "2": 2, "3": 3, "4": 4 };

/** Award level + AQF level of one qualification. */
export function awardLevelOf(
  q: Pick<QualificationInfo, "level" | "title" | "rawLevel" | "texts" | "awardOverride">,
): {
  award: Gate1AwardLevel;
  aqfLevel: number | null;
} {
  // Award level chosen by the assessor (Upload & details / Verify details).
  if (q.awardOverride && q.awardOverride in AQF) {
    return { award: q.awardOverride, aqfLevel: AQF[q.awardOverride] };
  }
  return detectAwardLevel(q);
}

/** Award level read from the title, DB level and qualification codes (no override). */
export function detectAwardLevel(q: Pick<QualificationInfo, "level" | "title" | "rawLevel" | "texts">): {
  award: Gate1AwardLevel;
  aqfLevel: number | null;
} {
  // Same cleaned title Upload uses — Honours stays AQF 8 on Verify.
  const title = (sanitizeDegreeTitle(q.title) ?? q.title ?? "").trim();
  const t = title.toLowerCase();
  const titleLevel = degreeLevelFromTitle(title);
  const codeDigit = (() => {
    const codes = findQualificationCodes(title);
    const fromTexts = codes.length ? codes : (q.texts ?? []).flatMap((x) => findQualificationCodes(x));
    const digits = [...new Set(fromTexts.map((c) => Number(c[3])))].filter((d) => d >= 1 && d <= 8);
    return digits.length === 1 ? digits[0] : null;
  })();
  const out = (award: Gate1AwardLevel, aqf: number | null = AQF[award]) => ({ award, aqfLevel: aqf });

  if (q.rawLevel === "phd" || /\b(?:ph\.?\s?d|doctor\s+of|doctorate|d\.?\s?eng)\b/.test(t)) {
    return out("doctorate");
  }
  if (/\b(?:post\s*-?\s*graduate|graduate)\s+(?:diploma|certificate)\b/.test(t)) {
    return out("graduate_diploma");
  }
  const degreeInTitle = titleLevel === "bachelor" || titleLevel === "master";
  // Clear Diploma / Advanced Diploma / Associate Degree in the title beats a
  // mismatched Bachelor or Master upload tag, and beats a document-name
  // "Certificate" (Detailed Marks Certificate) that is not the award.
  if (titleLevel === "master") return out("master");
  if (titleLevel === "associate_degree") return out("associate_degree");
  if (titleLevel === "advanced_diploma") return out("advanced_diploma");
  if (titleLevel === "diploma") {
    if (codeDigit === 6) return out("advanced_diploma");
    if (codeDigit === 8) return out("graduate_diploma");
    return out("diploma");
  }
  // Certificate only when the award itself says so (Certificate I–IV / in|of),
  // never from document headings like "Detailed Marks Certificate".
  const certMatch =
    /\b(?:national\s+)?cert(?:ificate)?\.?\s*(iv|iii|ii|i|[1-4])\b/.exec(t) ??
    /\b(?:national\s+)?cert(?:ificate)?\.?\s+(?:in|of)\b/.exec(t);
  if (!degreeInTitle && certMatch) {
    const levelTok = certMatch[1]?.toLowerCase();
    const n = levelTok ? ROMAN_CERT[levelTok] : null;
    return out("certificate", n ?? 4);
  }
  if (!degreeInTitle && !titleLevel && codeDigit != null && codeDigit <= 4) {
    return out("certificate", codeDigit);
  }
  if (titleLevel === "bachelor" || q.level === "bachelor") {
    return /\bhon(?:ou)?rs?\b|\bhons\b/.test(t) ? out("honours") : out("bachelor");
  }
  if (q.level === "master") return out("master");
  if (q.level === "associate_degree") return out("associate_degree");
  if (q.level === "advanced_diploma") return out("advanced_diploma");
  if (q.level === "diploma") {
    if (codeDigit === 6) return out("advanced_diploma");
    if (codeDigit === 8) return out("graduate_diploma");
    return out("diploma");
  }
  if (codeDigit === 5) return out("diploma");
  if (codeDigit === 6) return out("advanced_diploma");
  if (codeDigit === 8) return out("graduate_diploma");
  return out("unknown");
}

const isDegreeAward = (a: Gate1AwardLevel) =>
  a === "bachelor" || a === "honours" || a === "master" || a === "doctorate";
const isPostgraduate = (a: Gate1AwardLevel) =>
  a === "master" || a === "doctorate" || a === "graduate_diploma";

// ---------------------------------------------------------------------------
// Unusual-case flags (heuristic)
// ---------------------------------------------------------------------------

export const FLAG = {
  combined: "combined / integrated degree (3+2)",
  partTime: "part-time study",
  bridging: "bridging / lateral-entry study",
  creditTransfer: "credit transfer / advanced standing",
  recognisedHigher: "3-year degree that may be recognised at a higher level",
} as const;

const COMBINED_TITLE_RE =
  /\b(?:integrated|dual[\s-]degree|double[\s-]degree|combined[\s-]degree)\b|\b(?:b\.?\s?(?:e|eng|tech|sc)|bachelor)\b\.?[^,;]*?(?:[/&+]|\band\b|-)\s*(?:m\.?\s?(?:e|eng|tech|sc)|master)\b/i;
const COMBINED_TEXT_RE = /\b(?:integrated|dual|double|combined)\s+(?:degree|programme|program|course)\b|\b3\s*\+\s*2\b/i;
const PART_TIME_TITLE_RE = /\bpart[\s-]?time\b/i;
const PART_TIME_TEXT_RE =
  /\b(?:mode(?:\s+of\s+(?:study|attendance))?|attendance(?:\s+(?:mode|type))?|study\s+(?:mode|load|type)|enrol(?:l)?ment(?:\s+(?:type|status))?|load|status)\s*[:\-]?\s*part[\s-]?time\b|\bpart[\s-]?time\s+(?:student|study|programme|program|course|basis|mode)\b/i;
export const BRIDGING_TITLE_RE = /\b(?:bridging|lateral\s+entry|top[\s-]?up|conversion)\b/i;
export const BRIDGING_TEXT_RE =
  /\blateral\s+entry\b|\bbridging\s+(?:course|program(?:me)?|study|studies|subject|unit)s?\b|\bdirect\s+(?:second|2nd|third|3rd)[\s-]year\s+(?:entry|admission)\b/i;
export const CREDIT_TITLE_RE = /\bcredit\s+transfer\b|\badvanced\s+standing\b/i;
export const CREDIT_TEXT_RE =
  /\b(?:credit\s+transfer|advanced\s+standing|exemptions?)\s+(?:granted|awarded|approved|given)\b|\b(?:granted|awarded|approved)\s+(?:credit\s+transfer|advanced\s+standing|exemptions?)\b/i;
export const CREDIT_GRADE_RE =
  /^(?:ct|crt|credit\s*transfer(?:red)?|transfer(?:red)?(?:\s+credit)?|advanced\s+standing|adv\.?\s*st(?:anding)?|ex|exe|exempt(?:ed|ion)?|rpl|recogni[sz]ed\s+prior\s+learning)$/i;
export const CREDIT_NAME_RE = /\b(?:credit\s+transfer|advanced\s+standing|exempt(?:ed|ion)?|rpl)\b/i;
/** Rows with a credit-transfer grade / name at or above which the flag is raised. */
const CREDIT_ROWS_MIN = 2;

function advancedDiplomaCreditReason(q: QualificationInfo, rows: readonly ExtractedSubjectRow[]): string | null {
  if (qualificationOrigin({ qualifications: [q], rows }).origin !== "australian") return null;

  // Read recorded outcomes in saved transcript text as well as in unit rows.
  // Older extracts stored RPL and CT under the same grade.
  const outcomes = new Set(rows.map((r) =>
    r.grade === "Credit transfer" ? "credited" : entryStatusGrade(r.grade),
  ));
  for (const text of q.texts ?? []) {
    for (const line of text.split(/\r?\n/)) {
      const result = /^\s*(?:(?:assessment|qualification|course|overall)\s+)?(?:outcome|result)\s*[:|]\s*(.+?)\s*$/i.exec(line);
      const unit = /^\s*[A-Z]{3,8}\d{3,5}[A-Z]?\b.+?\s+(RPL|CT|Recognition of Prior Learning|Credit Transfer)\s*$/i.exec(line);
      const outcome = result?.[1] ?? unit?.[1];
      if (outcome) outcomes.add(entryStatusGrade(outcome));
    }
  }
  // The legacy grade was ambiguous. Prefer explicit evidence from the text.
  if (outcomes.has("RPL")) {
    return outcomes.has("CT")
      ? "Recognition of Prior Learning (RPL) and Credit Transfer (CT)"
      : "Recognition of Prior Learning (RPL)";
  }
  if (outcomes.has("CT")) return "Credit Transfer (CT)";
  if (outcomes.has("credited") || outcomes.has("Credit transfer")) return "a recorded credit outcome (RPL or CT)";
  if (q.incompleteUnitRead || !rows.length) return "an incomplete unit read";
  if (rows.some((row) => entryStatusGrade(row.grade) !== "C")) {
    return "units that are not marked Competent";
  }
  return null;
}

function flagsFor(
  q: QualificationInfo,
  rows: readonly ExtractedSubjectRow[],
): string[] {
  const title = q.title ?? "";
  const texts = q.texts ?? [];
  const anyText = (re: RegExp) => texts.some((t) => re.test(t));
  const flags: string[] = [];
  if (COMBINED_TITLE_RE.test(title) || anyText(COMBINED_TEXT_RE)) flags.push(FLAG.combined);
  if (PART_TIME_TITLE_RE.test(title) || anyText(PART_TIME_TEXT_RE)) flags.push(FLAG.partTime);
  const creditRows = rows.filter(
    (r) => CREDIT_GRADE_RE.test((r.grade ?? "").trim()) || CREDIT_NAME_RE.test(r.name ?? ""),
  ).length;
  if (CREDIT_TITLE_RE.test(title) || anyText(CREDIT_TEXT_RE) || creditRows >= CREDIT_ROWS_MIN) {
    flags.push(FLAG.creditTransfer);
  }
  return flags;
}

/** Config hook: does this qualification match a "may be recognised higher" entry? */
export function matchesRecognisedHigher(
  q: Pick<QualificationInfo, "title" | "country" | "institution">,
  entries: typeof evidenceConfig.gate.recognisedHigherProgrammes = evidenceConfig.gate.recognisedHigherProgrammes,
): string | null {
  const has = (hay: string | null | undefined, needle: string) =>
    (hay ?? "").toLowerCase().includes(needle.toLowerCase());
  for (const e of entries) {
    if (!e.titlePattern && !e.country && !e.institution) continue;
    let ok = true;
    if (e.titlePattern) {
      try {
        ok &&= new RegExp(e.titlePattern, "i").test(q.title ?? "");
      } catch {
        ok = false;
      }
    }
    if (e.country) ok &&= has(q.country, e.country);
    if (e.institution) ok &&= has(q.institution, e.institution);
    if (ok) return e.note ?? FLAG.recognisedHigher;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

export type Gate1Input = {
  qualifications: readonly QualificationInfo[];
  rows: readonly ExtractedSubjectRow[];
  /** Step 2 checkbox (assessor confirmed an engineering-titled degree). */
  engineeringTitledDegree?: boolean | null;
  vocational?: readonly VocationalOccupation[];
  /** ANZSCO codes that have an academic scoring rubric (for "assess manually" notes). */
  rubricCodes?: readonly string[];
  /**
   * Lateral-entry check decided Route 2 or 3 for the bachelor: its bridging /
   * credit-transfer review flags are already answered and are skipped.
   */
  lateralEntryDecided?: boolean;
  /**
   * Lateral entry confirmed (Route 3: Yes, and the earlier-study transcript
   * has been read). A 3 to under 4-year engineering bachelor then uses the
   * 4-year gate (Professional Engineer first, Technologist second). A 2 to
   * under 3-year bachelor opens the Technologist track instead of the
   * top-up / bridging manual review.
   */
  lateralEntryConfirmed?: boolean;
  /**
   * Assessor pressed "Send to manual review" on Verify details because the
   * programme duration could not be read. When a duration is still missing,
   * Gate 1 returns DURATION_UNKNOWN (same manual-review stop as a business
   * degree). Ignored once a duration has been entered.
   */
  durationManualReview?: boolean;
};

type QualEval = {
  q: QualificationInfo;
  award: Gate1AwardLevel;
  aqf: number | null;
  engineering: EngineeringDecision;
  counted: number | null;
  used: number | null;
  /**
   * "manual": assessor entry; "counted": transcript/credits; "default": Advanced
   * Diploma fallback; "none": unavailable (manual review).
   */
  source: "manual" | "counted" | "none" | "default";
  /** True when the counted duration was entered by the assessor. */
  manualCount: boolean;
  /** Flag text when the counted duration was converted from credits. */
  creditConversion: string | null;
  method: string;
  /** Header vs term-heading disagreement from the detector (null once the assessor entered a duration). */
  conflict: DurationConflict | null;
  flags: string[];
  /** Business-degree flag on this qualification's own title / field of study (degrees only). */
  business: BusinessDegreeFlag | null;
};

type Outcome =
  | { kind: "open"; rule: 3 | 4 | 5; reason: string; lateral?: true }
  | { kind: "manual"; reason: string; durationUncertain?: true }
  | { kind: "fail"; reason: string }
  | { kind: "skip"; reason: string };

const EPS = 1e-9;
const yrs = (n: number) => `${n} year${n === 1 ? "" : "s"}`;
const label = (e: QualEval) => e.q.title?.trim() || AWARD_LABELS[e.award];

export const AWARD_LABELS: Record<Gate1AwardLevel, string> = {
  certificate: "Certificate",
  diploma: "Diploma",
  advanced_diploma: "Advanced Diploma",
  associate_degree: "Associate Degree",
  bachelor: "Bachelor",
  honours: "Honours degree",
  graduate_diploma: "Graduate Diploma / Certificate",
  master: "Master",
  doctorate: "Doctorate",
  unknown: "Qualification (level not identified)",
};

export const RULE_LABELS: Record<1 | 2 | 3 | 4 | 5, string> = {
  1: "Rule 1: not eligible (not engineering, under 2 years or under 1 year for an Advanced Diploma, or certificate only)",
  2: "Rule 2: unusual case, manual review",
  3: "Rule 3: engineering Bachelor / Honours / Master, 4 years or more",
  4: "Rule 4: engineering Bachelor, 3 to under 4 years",
  5: "Rule 5: Advanced Diploma 1 year or more / Associate Degree 2 years or more / engineering Diploma (first-phase qualification)",
};

function basisLabel(e: Pick<QualEval, "source" | "manualCount" | "creditConversion">): string {
  if (e.source === "default") return "default: no duration found on the transcript";
  if (e.source === "manual" || e.manualCount) return "counted duration entered manually";
  if (e.source !== "counted") return "no duration";
  return e.creditConversion ? "converted from credits" : "counted from the transcript";
}

/** Title used for the engineering title signal: degree title plus field of study. */
function withFieldOfStudy(q: QualificationInfo): QualificationInfo {
  const field = q.fieldOfStudy?.trim();
  const title = q.title?.trim() ?? "";
  if (!field || title.toLowerCase().includes(field.toLowerCase())) return q;
  return { ...q, title: title ? `${title} (${field})` : field };
}

export function rowsFor(
  q: QualificationInfo,
  rows: readonly ExtractedSubjectRow[],
  single: boolean,
): ExtractedSubjectRow[] {
  return rows.filter(
    (r) =>
      (q.level !== "unknown" && r.qualification === q.level) ||
      (single && r.qualification === "unknown"),
  );
}

function evaluateQualification(
  q: QualificationInfo,
  input: Gate1Input,
  single: boolean,
  degreeCount: number,
): QualEval {
  const { award, aqfLevel } = awardLevelOf(q);
  const rows = rowsFor(q, input.rows, single);
  const routed = classifyQualification(
    { level: q.level, rawLevel: q.rawLevel, title: q.title, texts: q.texts },
    input.vocational ?? [],
  );
  const business = businessFlagOf(q, award);
  // The Step 2 tick says "an engineering-titled degree": apply it to a degree
  // when it is the only non-business degree, or when the degree has no title
  // on file. It never applies to a business degree.
  const tickApplies =
    input.engineeringTitledDegree === true &&
    isDegreeAward(award) &&
    !business &&
    (degreeCount === 1 || !q.title?.trim());
  const decided = decideEngineering({
    qualifications: [withFieldOfStudy(q)],
    rows,
    relatedField: routed.route === "vocational" || routed.route === "draftsperson_academic",
    engineeringTitledDegree: tickApplies ? true : null,
    subjectShareOverride: q.engineeringShareOverride ?? null,
  });
  // Business / non-engineering field: Gate 1 Engineering is No (manual review).
  const engineering = business
    ? {
        ...decided,
        decision: "no" as const,
        reason: business.reasonMessage,
        titleSignal: "other" as const,
        note: business.reasonMessage,
      }
    : decided;
  const count = countDuration(rows, creditContextOf(q));
  // A counted duration entered by the assessor (Transcript data / Verify
  // details) replaces the transcript count and is marked source "manual".
  const manualCount = q.countedYearsOverride ?? null;
  const countedAuto = isReliableCount(count) ? count.countedYears : null;
  const counted = manualCount ?? countedAuto;
  // Advanced Diploma with no duration at all: use the configured default.
  // A header-vs-headings conflict is not "no duration": it stays for review.
  const defaultYears =
    counted == null && !count.conflict && award === "advanced_diploma"
      ? evidenceConfig.gate.advancedDiplomaDefaultYears
      : null;
  return {
    q,
    award,
    aqf: aqfLevel,
    engineering,
    counted,
    used: counted ?? defaultYears,
    source:
      manualCount != null ? "manual" : countedAuto != null ? "counted" : defaultYears != null ? "default" : "none",
    manualCount: manualCount != null,
    creditConversion:
      manualCount == null && countedAuto != null ? count.creditConversion?.label ?? null : null,
    method:
      manualCount != null
        ? `entered manually (transcript count: ${count.countedYears != null ? yrs(count.countedYears) : "none"}; ${count.method})`
        : defaultYears != null
          ? `${yrs(defaultYears)} (default: no duration found on the transcript)`
          : count.method,
    conflict: manualCount == null ? (count.conflict ?? null) : null,
    flags: flagsFor(q, rows),
    business,
  };
}

function conflictFlagOf(e: QualEval, c: DurationConflict): DurationUncertainFlag {
  return durationConflictFlag({
    qualification: label(e),
    headerYears: c.headerYears,
    blockYears: c.blockYears,
    method: e.method,
    message: c.message,
  });
}

function businessFlagOf(q: QualificationInfo, award: Gate1AwardLevel): BusinessDegreeFlag | null {
  if (!isDegreeAward(award)) return null;
  // Shared list "Business (non-engineering)" uses the existing issue-1 path.
  if (q.fieldOfStudyId === "business" || studyFieldById(q.fieldOfStudyId)?.business) {
    const fieldLabel =
      q.fieldOfStudy?.trim() ||
      studyFieldById("business")?.label ||
      "Business (non-engineering)";
    // Match on a clean "Business" token so "(non-engineering)" does not trip
    // the engineering-word veto; then rewrite matchedOn/field to the label.
    const base = businessDegreeFlag(null, "Business") ?? businessDegreeFlag("Business", null);
    if (!base) return null;
    const matchedOn = `Field of study "${fieldLabel}"`;
    return {
      ...base,
      title: q.title?.trim() || null,
      field: fieldLabel,
      matchedOn,
      reason: `${matchedOn} is a non-engineering degree (Business, matched "${base.keyword}"), so it goes to manual review, not automatic scoring.`,
      reasonMessage: businessDegreeReasonMessage(matchedOn),
    };
  }
  // Title + field + raw Others text (before field-listed). Abbreviations
  // like "BS CS" expand to Computer Science inside businessDegreeFlag.
  return businessDegreeFlag(q.title, q.fieldOfStudy, q.fieldOfStudy);
}

/**
 * Minimum counted years for an award: below it the qualification is not
 * eligible. An Advanced Diploma uses gate.advancedDiplomaMinYears; every
 * other award uses gate.notEligibleBelowYears.
 */
function notEligibleBelowFor(award: Gate1AwardLevel): number {
  const g = evidenceConfig.gate;
  return award === "advanced_diploma" ? g.advancedDiplomaMinYears : g.notEligibleBelowYears;
}

function yearsWord(n: number): string {
  return `${n} ${n === 1 ? "year" : "years"}`;
}

function outcomeFor(e: QualEval, all: readonly QualEval[], lateralEntryConfirmed = false): Outcome {
  const g = evidenceConfig.gate;
  const name = label(e);
  const d = e.used;
  const basis = basisLabel(e);
  if (e.award === "certificate") {
    return { kind: "fail", reason: `"${name}" is certificate level (below AQF 5).` };
  }
  // Spec §1 / §8: Bachelor / Master / PhD still gets Engineering Technologist
  // even when the title is not engineering. Professional Engineer stays closed.
  if (e.engineering.decision === "no" && isDegreeAward(e.award)) {
    if (d == null) {
      return {
        kind: "manual",
        durationUncertain: true,
        reason: `the duration of "${name}" could not be determined confidently from the transcript and was not entered in Transcript data.`,
      };
    }
    const floor = notEligibleBelowFor(e.award);
    if (!isPostgraduate(e.award) && d < floor - EPS) {
      return { kind: "fail", reason: `"${name}" is under ${yearsWord(floor)} (${yrs(d)}, ${basis}).` };
    }
    if (isPostgraduate(e.award) || d >= g.technologistMinYears - EPS) {
      return {
        kind: "open",
        rule: 4,
        reason: `"${name}" is a ${AWARD_LABELS[e.award]} of ${yrs(d)} (${basis}); the title is not engineering, so Engineering Technologist only.`,
      };
    }
    return {
      kind: "manual",
      reason: `${AWARD_LABELS[e.award]} "${name}" is only ${yrs(d)} (possible top-up or bridging degree).`,
    };
  }
  if (isPostgraduate(e.award) && !(d != null && isDegreeAward(e.award) && d >= g.professionalMinYears - EPS)) {
    // Decision (b): a postgraduate engineering award is judged together with
    // the bachelor; with no bachelor on file it goes to manual review.
    const bachelorOnFile = all.some((o) => o.award === "bachelor" || o.award === "honours");
    if (!bachelorOnFile) {
      return {
        kind: "manual",
        reason: `engineering ${AWARD_LABELS[e.award]} "${name}" with no bachelor on file.`,
      };
    }
    return { kind: "skip", reason: `${AWARD_LABELS[e.award]}: the bachelor on file decides.` };
  }
  if (d == null) {
    return {
      kind: "manual",
      durationUncertain: true,
      reason: `the duration of "${name}" could not be determined confidently from the transcript and was not entered in Transcript data.`,
    };
  }
  const floor = notEligibleBelowFor(e.award);
  if (d < floor - EPS) {
    return { kind: "fail", reason: `"${name}" is under ${yearsWord(floor)} (${yrs(d)}, ${basis}).` };
  }
  if (e.award === "diploma") {
    // An engineering Diploma opens Engineering Associate only when it is the
    // first-phase qualification: not when it is the earlier study behind a
    // lateral-entry bachelor (lateral entry confirmed, or a bachelor on file).
    // Earlier-study (prior-study) documents never reach ctx.qualifications.
    const bachelorOnFile = all.some((o) => o !== e && isDegreeAward(o.award));
    if (e.engineering.decision === "yes" && !lateralEntryConfirmed && !bachelorOnFile) {
      return {
        kind: "open",
        rule: 5,
        reason: `"${name}" is an engineering Diploma (AQF 5) of ${yrs(d)} (${basis}), the first-phase qualification.`,
      };
    }
    const why =
      e.engineering.decision !== "yes"
        ? "not clearly engineering"
        : "earlier study / lateral entry, not the first-phase qualification";
    return { kind: "manual", reason: `"${name}" is a Diploma (AQF 5) (${why}).` };
  }
  const higher = e.award === "bachelor" || e.award === "honours" ? matchesRecognisedHigher(e.q) : null;
  if (higher && d >= g.technologistMinYears - EPS && d < g.professionalMinYears - EPS) {
    return { kind: "manual", reason: `"${name}" is a 3-year degree that may be recognised at a higher level (${higher}).` };
  }
  if (isDegreeAward(e.award) && d >= g.professionalMinYears - EPS) {
    return {
      kind: "open",
      rule: 3,
      reason: `"${name}" is an engineering ${AWARD_LABELS[e.award]} of ${yrs(d)} (${basis}).`,
    };
  }
  if (e.award === "bachelor" || e.award === "honours") {
    const confirmedBachelor =
      lateralEntryConfirmed && (e.q.rawLevel ?? e.q.level) === "bachelor";
    // A 3-year transcript after confirmed lateral entry (diploma uploaded and
    // read) is the shortened part of a 4-year programme, so it uses that gate.
    if (
      confirmedBachelor &&
      d >= g.technologistMinYears - EPS &&
      d < g.professionalMinYears - EPS
    ) {
      return {
        kind: "open",
        rule: 3,
        lateral: true,
        reason: `"${name}" is an engineering ${AWARD_LABELS[e.award]} of ${yrs(d)} (${basis}) entered by confirmed lateral entry, so it is assessed on the 4-year gate.`,
      };
    }
    if (d >= g.technologistMinYears - EPS) {
      return {
        kind: "open",
        rule: 4,
        reason: `"${name}" is an engineering ${AWARD_LABELS[e.award]} of ${yrs(d)} (${basis}).`,
      };
    }
    if (confirmedBachelor) {
      return {
        kind: "open",
        rule: 4,
        lateral: true,
        reason: `"${name}" is an engineering ${AWARD_LABELS[e.award]} of ${yrs(d)} (${basis}) entered by confirmed lateral entry.`,
      };
    }
    return {
      kind: "manual",
      reason: `engineering ${AWARD_LABELS[e.award]} "${name}" is only ${yrs(d)} (possible top-up or bridging degree).`,
    };
  }
  if (e.award === "advanced_diploma" || e.award === "associate_degree") {
    const associateMin = e.award === "advanced_diploma" ? g.advancedDiplomaMinYears : g.associateMinYears;
    if (d >= associateMin - EPS) {
      return {
        kind: "open",
        rule: 5,
        reason: `"${name}" is an engineering ${AWARD_LABELS[e.award]} of ${yrs(d)} (${basis}).`,
      };
    }
  }
  return { kind: "manual", reason: `the level of "${name}" could not be identified.` };
}

function trackNotes(track: Gate1TrackId, input: Gate1Input): string[] {
  const notes: string[] = [];
  const rubricCodes = new Set(input.rubricCodes ?? []);
  const vocational = input.vocational ?? [];
  const telecomApplies = hasIct60220(input.qualifications);
  for (const o of trackOccupations(track)) {
    if (telecomApplies && (TELECOM_ANZSCO_CODES as readonly string[]).includes(o.anzscoCode)) continue;
    const voc = vocational.find((v) => v.anzsco === o.anzscoCode);
    if (rubricCodes.has(o.anzscoCode)) continue;
    if (voc?.scoringEnabled) continue;
    if (o.anzscoCode === NEC_ANZSCO) {
      // Fallback only (no rubric): never for ICT60220 holders.
      if (!telecomApplies) {
        notes.push(
          `${o.occupation} (${o.anzscoCode}): fallback only, no rubric; suggested when no specific Associate ANZSCO reaches ${ASSOCIATE_FALLBACK_THRESHOLD}%.`,
        );
      }
      continue;
    }
    notes.push(
      voc
        ? `${o.occupation} (${o.anzscoCode}): unit-code scoring is not switched on yet (${voc.disabledReason ?? "rubric incomplete"}); assess manually.`
        : `${o.occupation} (${o.anzscoCode}): no scoring rubric yet; assess manually.`,
    );
  }
  return input.rubricCodes ? notes : [];
}

const BELOW_PE =
  "Below the minimum level and duration required for Professional Engineer assessment (an engineering Bachelor, Honours or Master of at least 4 years).";
const BELOW_TECH =
  "Below the minimum level and duration required for Engineering Technologist assessment (an engineering Bachelor of at least 3 years).";

function buildTracks(
  rule: 1 | 2 | 3 | 4 | 5,
  input: Gate1Input,
  blockedReason: string,
  lateral = false,
): Gate1Track[] {
  const open: Partial<Record<Gate1TrackId, { priority: number; reason: string }>> = {};
  const closed: Partial<Record<Gate1TrackId, string>> = {};
  if (rule === 3) {
    open.professional_engineer = { priority: 1, reason: "4-year engineering qualification: assess first." };
    open.engineering_technologist = { priority: 2, reason: "Also open (a 4-year degree meets the 3-year minimum)." };
    closed.engineering_associate =
      "Not assessed: the qualification meets the Professional Engineer level (Associate is for Advanced Diploma / Associate Degree qualifications).";
  } else if (rule === 4) {
    open.engineering_technologist = {
      priority: 1,
      reason: lateral
        ? "Engineering bachelor entered by lateral entry (earlier study counted)."
        : "3-year engineering bachelor.",
    };
    closed.professional_engineer = BELOW_PE;
    closed.engineering_associate = "Not assessed: the qualification meets the Engineering Technologist level.";
  } else if (rule === 5) {
    open.engineering_associate = {
      priority: 1,
      reason:
        "Engineering Advanced Diploma of 1 year or more / Associate Degree of 2 years or more / engineering Diploma as the first-phase qualification.",
    };
    closed.professional_engineer = BELOW_PE;
    closed.engineering_technologist = BELOW_TECH;
  }
  return TRACK_ORDER.map((track) => {
    const o = open[track];
    return {
      track,
      label: TRACK_LABELS[track],
      open: Boolean(o),
      priority: o?.priority ?? null,
      reason: o?.reason ?? closed[track] ?? `Not assessed: ${blockedReason}`,
      anzscoCodes: trackOccupations(track).map((x) => x.anzscoCode),
      notes: o ? trackNotes(track, input) : [],
    };
  });
}

export function evaluateGate1(input: Gate1Input): Gate1Decision {
  const quals = input.qualifications;
  const single = quals.length === 1;
  const degreeCount = quals.filter((q) => {
    const { award } = awardLevelOf(q);
    return isDegreeAward(award) && !businessFlagOf(q, award);
  }).length;
  const evals = quals.map((q) => evaluateQualification(q, input, single, degreeCount));
  const outcomes = new Map<QualEval, Outcome>();
  const notes: string[] = [];
  // With an engineering qualification on file, a business degree or a
  // qualification that is not engineering is never used, whatever its level.
  const engineeringOnFile = evals.some((e) => !e.business && e.engineering.decision === "yes");
  const bachelor = evals.find((e) => e.award === "bachelor" || e.award === "honours");
  const master = evals.find((e) => e.award === "master");
  const isIct = (e: QualEval) =>
    /^(?:computer_engineering|computer_science|software_engineering)$/.test(e.q.fieldOfStudyId ?? "") ||
    /\b(?:ict|information\s+technology|information\s+(?:and|&)\s+communication(?:s)?\s+technology|computer\s+(?:science|engineering)|software\s+engineering)\b/i.test(
      `${e.q.title ?? ""} ${e.q.fieldOfStudy ?? ""}`,
    );
  const ictBachelor = Boolean(bachelor && master && isIct(bachelor));
  const isNonEngineeringMaster = (e: QualEval) => e.award === "master" && (
    isIct(e) || Boolean(e.business) || e.engineering.decision === "no" ||
    (e.engineering.titleSignal === "other" &&
      /\b(?:master\s+of\s+(?:arts|education|laws?|humanities)|history|literature|linguistics|philosophy)\b/i.test(`${e.q.title ?? ""} ${e.q.fieldOfStudy ?? ""}`))
  );
  const nonEngineeringMaster = evals.find(isNonEngineeringMaster);
  const bachelorField = bachelor?.q.fieldOfStudyId !== "others" && bachelor && selectDegreeField([bachelor.q]).fieldId;
  const bachelorOnly = bachelor && nonEngineeringMaster && !bachelor.business &&
    bachelor.engineering.decision === "yes" && bachelorField;
  const setAside = (e: QualEval) =>
    (ictBachelor && e.award === "master") ||
    (Boolean(bachelorOnly) && isNonEngineeringMaster(e)) ||
    (engineeringOnFile && !(ictBachelor && e === bachelor) && (Boolean(e.business) || e.engineering.decision === "no"));
  for (const e of evals.filter(setAside)) {
    notes.push(
      ictBachelor && e.award === "master"
        ? `"${label(e)}" is set aside for the ICT bachelor's Engineering Technologist assessment.`
        : e.business
        ? `"${label(e)}" is a business degree (matched "${e.business.keyword}"): not used for assessment, the engineering qualification is assessed.`
        : `"${label(e)}" is not an engineering qualification: not used for assessment, the engineering qualification is assessed.`,
    );
  }

  const finish = (
    result: Gate1Decision["result"],
    rule: 1 | 2 | 3 | 4 | 5,
    reason: string,
    usedEval: QualEval | null,
    businessDegree: BusinessDegreeFlag | null = null,
    durationUncertain: DurationUncertainFlag | null = null,
    fieldNotListed: FieldNotListedFlag | null = null,
    durationUnknown: DurationUnknownFlag | null = null,
  ): Gate1Decision => {
    const blocked =
      result === "not_eligible" ? "Gate 1 result is not eligible." : "Gate 1 needs manual review.";
    return {
      result,
      rule,
      ruleLabel: RULE_LABELS[rule],
      reason,
      qualificationUsed: usedEval ? label(usedEval) : null,
      tracks: buildTracks(
        rule,
        input,
        blocked,
        Boolean(usedEval && (outcomes.get(usedEval) as { lateral?: true } | undefined)?.lateral),
      ),
      qualifications: evals.map((e) => ({
        title: e.q.title?.trim() || null,
        level: e.q.level,
        award: e.award,
        aqfLevel: e.aqf,
        engineering: e.engineering.decision,
        engineeringReason: e.engineering.reason,
        countedYears: e.counted,
        durationYears: e.used,
        durationSource: e.source,
        durationMethod: e.method,
        creditConversion: e.creditConversion,
        flags: e.flags,
        used: e === usedEval,
        outcome: setAside(e)
          ? "Not used for assessment"
          : outcomeText(e, outcomes.get(e)),
        businessDegree: e.business,
        notUsedForAssessment: setAside(e),
      })),
      creditConversionNote: usedEval?.creditConversion ?? null,
      engineering: usedEval ? usedEval.engineering : null,
      businessDegree,
      durationUncertain,
      fieldNotListed,
      durationUnknown,
      notes,
    };
  };

  // No qualification on file.
  if (!evals.length) {
    return finish("manual_review", 2, "Manual review needed: no qualification is on file for this case.", null);
  }

  if (bachelor && master && !ictBachelor && !bachelorOnly &&
      (bachelor.business || bachelor.engineering.decision !== "yes" || !bachelorField)) {
    if (bachelor.business || bachelor.engineering.decision !== "yes") {
      const finding = bachelor.business || bachelor.engineering.decision === "no"
        ? `The Bachelor's qualification, "${label(bachelor)}", was identified as non-engineering.`
        : `The available evidence did not confirm "${label(bachelor)}" as an engineering Bachelor's qualification.`;
      return finish(
        "manual_review",
        2,
        `${finding} Automatic assessment of a Bachelor's and Master's pair requires an identifiable engineering Bachelor's for this pathway. The Master's qualification ("${label(master)}") does not satisfy that requirement on its own. Please verify the Bachelor's transcript and field of study, then record the outcome of the manual review.`,
        bachelor,
        bachelor.business,
      );
    }
    const flag = fieldNotListedFlag(bachelor.q.fieldOfStudy ?? null);
    return finish("manual_review", 2, `Manual review needed: the field of study for "${label(bachelor)}" could not be classified.`, bachelor, null, null, flag);
  }

  for (const e of evals) {
    if (e.award !== "advanced_diploma") continue;
    const credit = advancedDiplomaCreditReason(e.q, rowsFor(e.q, input.rows, single));
    if (!credit) continue;
    outcomes.set(e, { kind: "manual", reason: credit });
    const reason = `The transcript for "${label(e)}" shows ${credit}. Automatic matching requires every unit to be verified as Competent (C), so no ANZSCO suggestion or match percentage was generated. Please check the unit results against the original transcript and record your decision in Final Client Verification.`;
    const gate = finish("manual_review", 2, reason, e);
    return {
      ...gate,
      advancedDiplomaCredit: true,
      tracks: gate.tracks.map((track) => ({ ...track, anzscoCodes: [] })),
    };
  }

  if (ictBachelor && bachelor) {
    const reason = "ICT bachelor: assess through the Engineering Technologist pathway.";
    const gate = finish("open", 4, reason, bachelor);
    return {
      ...gate,
      tracks: gate.tracks.map((track) => track.track === "engineering_technologist" ? { ...track, reason } : track),
    };
  }

  if (bachelor && master && !nonEngineeringMaster &&
      (master.engineering.decision !== "yes" || !selectDegreeField([master.q]).fieldId)) {
    const flag = fieldNotListedFlag(master.q.fieldOfStudy ?? null);
    return finish("manual_review", 2, `Manual review needed: the field of study for "${label(master)}" could not be classified.`, master, null, null, flag);
  }

  // ---- Rule 1: not eligible ----------------------------------------------
  // Diploma / certificate that is not engineering stays blocked. Bachelor+
  // still proceeds so Engineering Technologist can open (spec §8).
  if (evals.every((e) => e.engineering.decision === "no")) {
    const e = evals[0];
    const bachelorPlus = evals.some((x) => isDegreeAward(x.award));
    if (!bachelorPlus) {
      return finish(
        "not_eligible",
        1,
        `Not eligible: the qualification on file is not an engineering qualification (${e.engineering.reason}).`,
        e,
      );
    }
  }
  const knownAwards = evals.filter((e) => e.award !== "unknown");
  if (knownAwards.length && knownAwards.every((e) => e.award === "certificate")) {
    return finish(
      "not_eligible",
      1,
      "Not eligible: certificate-level qualification only (below AQF 5).",
      knownAwards[0],
    );
  }
  // Not a clear "no": level and duration still decide, including when the
  // title and subjects are not clear enough to call it engineering.
  const proceeding = evals.filter(
    (e) => !setAside(e) && (e.engineering.decision !== "no" || isDegreeAward(e.award)),
  );
  // Postgraduate awards are never failed on length here (decision b handles them).
  if (
    proceeding.length &&
    proceeding.every(
      (e) => !isPostgraduate(e.award) && e.used != null && e.used < notEligibleBelowFor(e.award) - EPS,
    )
  ) {
    const top = [...proceeding].sort((a, b) => (b.used ?? 0) - (a.used ?? 0))[0];
    return finish(
      "not_eligible",
      1,
      `Not eligible: the engineering qualification is under ${yearsWord(notEligibleBelowFor(top.award))} (${yrs(top.used!)}, ${basisLabel(top)}).`,
      top,
    );
  }

  // ---- Rule 2 (case-level): non-engineering degree -------------------------
  // BEFORE field-listed ("Others"): Computer Science / Physics / Business etc.
  // must route as NON_ENGINEERING_DEGREE, not FIELD_NOT_LISTED.
  const business = businessDegreeOf(evals);
  if (business) {
    const category = business.flag.reasonCategory || business.flag.keyword;
    const matched =
      business.flag.matchedOn?.trim() ||
      (business.flag.field
        ? `Field of study "${business.flag.field}"`
        : `"${label(business.e)}", matched "${business.flag.keyword}"`);
    return finish(
      "manual_review",
      2,
      `Manual review needed: non-engineering degree (${category}) — ${matched}. It goes to manual review, not automatic scoring.`,
      business.e,
      business.flag,
    );
  }

  // ---- Rule 2 (case-level): field of study not on the list ("Others") ------
  // A non-engineering Master's set aside in favour of the Bachelor's cannot block it.
  if (othersRequiresManualReview()) {
    const othersEval = evals.find((e) => e.q.fieldOfStudyId === "others" && !(bachelorOnly && e.award === "master" && setAside(e)));
    if (othersEval) {
      const flag = fieldNotListedFlag(othersEval.q.fieldOfStudy ?? null);
      return finish(
        "manual_review",
        2,
        `Manual review needed: ${flag.reason}`,
        othersEval,
        null,
        null,
        flag,
      );
    }
  }

  // ---- Rule 2 (case-level): assessor sent an unknown duration to review ----
  // Same stop as a business degree: nothing is scored. A duration entered
  // afterwards clears this and Gate 1 runs as usual.
  if (input.durationManualReview) {
    const missing = proceeding.find((e) => e.used == null);
    if (missing?.conflict) {
      const flag = conflictFlagOf(missing, missing.conflict);
      return finish("manual_review", 2, `Manual review needed: ${flag.reason}`, missing, null, flag);
    }
    if (missing) {
      const flag = durationUnknownFlag(label(missing));
      return finish(
        "manual_review",
        2,
        `Manual review needed: ${flag.reasonMessage}`,
        missing,
        null,
        null,
        null,
        flag,
      );
    }
  }

  // ---- Rule 2 (case-level): unusual study patterns -------------------------
  const engMaster = evals.find((e) => (e.award === "master" || e.award === "doctorate") && e.engineering.decision === "yes");
  const nonEngBachelor = evals.find(
    (e) => (e.award === "bachelor" || e.award === "honours") && (e.engineering.decision === "no" || Boolean(e.business)),
  );
  if (engMaster && nonEngBachelor) {
    return finish(
      "manual_review",
      2,
      `Manual review needed: non-engineering bachelor ("${label(nonEngBachelor)}") followed by an engineering master ("${label(engMaster)}").`,
      engMaster,
    );
  }
  for (const flag of [FLAG.combined, FLAG.partTime, FLAG.bridging, FLAG.creditTransfer]) {
    const hit = proceeding.find(
      (e) =>
        e.flags.includes(flag) &&
        !(
          input.lateralEntryDecided &&
          (flag === FLAG.bridging || flag === FLAG.creditTransfer) &&
          (e.q.rawLevel ?? e.q.level) === "bachelor"
        ),
    );
    if (hit) {
      return finish("manual_review", 2, `Manual review needed: ${flag} ("${label(hit)}").`, hit);
    }
  }

  // ---- Engineering relevance first, then the highest level ----------------
  const notEngineering = (e: QualEval) => e.engineering.decision === "no" || Boolean(e.business);
  const candidates = [...proceeding].sort(
    (a, b) => Number(notEngineering(a)) - Number(notEngineering(b)) || (b.aqf ?? 0) - (a.aqf ?? 0),
  );
  for (const e of candidates) {
    const o = outcomeFor(e, evals, Boolean(input.lateralEntryConfirmed));
    outcomes.set(e, o);
    if (o.kind === "open") {
      const reason =
        o.rule === 3
          ? `Professional Engineer and Engineering Technologist tracks open: ${o.reason}`
          : o.rule === 4
            ? `Engineering Technologist track only: ${o.reason}`
            : `Engineering Associate track only: ${o.reason}`;
      return finish("open", o.rule, reason, e);
    }
    if (o.kind === "manual") {
      const uncertain =
        e.conflict && e.used == null
          ? conflictFlagOf(e, e.conflict)
          : o.durationUncertain || isDurationUncertainReason(o.reason)
            ? durationUncertainFlag({ qualification: label(e), method: e.method })
            : null;
      return finish(
        "manual_review",
        2,
        `Manual review needed: ${o.reason}`,
        e,
        null,
        uncertain,
      );
    }
  }
  const failed = candidates.find((e) => outcomes.get(e)?.kind === "fail");
  if (failed) {
    return finish("not_eligible", 1, `Not eligible: ${outcomes.get(failed)!.reason}`, failed);
  }

  return finish("manual_review", 2, "Manual review needed: no rule matched this qualification set.", null);
}

/** The business degree that sends the case to manual review (none when an engineering qualification is on file). */
function businessDegreeOf(evals: readonly QualEval[]): { e: QualEval; flag: BusinessDegreeFlag } | null {
  if (evals.some((e) => !e.business && e.engineering.decision === "yes")) return null;
  const top = evals
    .filter((e) => e.business)
    .sort((a, b) => (b.aqf ?? 0) - (a.aqf ?? 0))[0];
  return top ? { e: top, flag: top.business! } : null;
}

function outcomeText(e: QualEval, o: Outcome | undefined): string {
  if (e.engineering.decision === "no") return "not engineering";
  if (!o) return e.engineering.decision === "unclear" ? "engineering unclear" : "not used";
  switch (o.kind) {
    case "open":
      return `passes (rule ${o.rule})`;
    case "manual":
      return "manual review";
    case "fail":
      return "below minimum";
    case "skip":
      return "not used (the bachelor decides)";
  }
}

/** True when Gate 1 lets scoring run. */
export function gateIsOpen(g: Gate1Decision | null | undefined): boolean {
  return g?.result === "open";
}

export function openTracks(g: Gate1Decision): Array<{ track: Gate1TrackId; priority: number }> {
  return g.tracks
    .filter((t) => t.open && t.priority != null)
    .map((t) => ({ track: t.track, priority: t.priority! }))
    .sort((a, b) => a.priority - b.priority);
}
